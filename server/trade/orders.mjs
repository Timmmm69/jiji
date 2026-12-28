import { instant, invalid, iso, positive, reason } from './common.mjs'
import { move } from './ledger.mjs'
import { isolate, sell } from './counter.mjs'
import { quote } from './pricing.mjs'
import { delivery, startDelivery, profileActions } from './delivery.mjs'
import { dispatch } from './dispatch.mjs'
import { dueRows, expireDelivery, missed, schedule } from './deadlines.mjs'
import { load, orderView } from './read.mjs'

function emit(c, row, type, deadline) {
  const { number, total, expiresAt, agreedAt } = orderView(c, row)
  c.emit({ type, userId: row.userId, entityId: row.id, version: row.version,
    data: { number, total, expiresAt: deadline??expiresAt, agreedAt } })
}

// Revisions preserve the original and each explicitly agreed composition. Never copy contact here.
function record(c, row, type, note = '') {
  c.db.prepare(`INSERT INTO trade_revisions(orderId,version,at,actorId,type,reason,lines,total,agreedAt)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(row.id, row.version, c.now, c.actor.id, type, note,
      row.lines, row.total, row.agreedAt)
  c.audit(type, row.id, { version: row.version, status: row.status, total: row.total })
  if (type !== 'order.receiveBack' && type !== 'order.internal') emit(c, row, type)
}

function reserve(c, id, before, after, type, note = '') {
  const deltas = new Map(before.map(line => [line.variantId, -line.qty]))
  for (const { variantId, qty } of after) deltas.set(variantId, (deltas.get(variantId) ?? 0) + qty)
  for (const [variantId, reserved] of deltas) {
    if (reserved) move(c, variantId, type, id, { reserved }, note)
  }
}

function create(c, input) {
  const termsVersion = positive(c, input.termsVersion, 'termsVersion')
  if (termsVersion !== c.config.version) c.fail('CONFLICT', { version: c.config.version })
  const { lines, total } = quote(c, input.lines)
  const { remindHours, expireHours } = c.config.schedule
  const remindAt = instant(c, c.workAfter(c.now, remindHours), 'remindAt')
  const expiresAt = instant(c, c.workAfter(c.now, expireHours), 'expiresAt')
  const id = c.id()
  c.db.prepare(`INSERT INTO trade_orders
    (id,userId,status,version,termsVersion,createdAt,remindAt,expiresAt,lines,total)
    VALUES(?,?,'new',1,?,?,?,?,?,?)`).run(id, c.actor.id, termsVersion, c.now, remindAt, expiresAt,
      JSON.stringify(lines), total)
  const contact=startDelivery(c,id,input,lines,total)
  c.db.prepare('INSERT INTO trade_contacts(orderId,contact) VALUES(?,?)').run(id, contact)
  reserve(c, id, [], lines, 'reserve')
  const row = load(c, id)
  record(c, row, 'order.created')
  return { order: orderView(c, row) }
}

function recover(c, input) {
  if (input.abandon !== undefined && typeof input.abandon !== 'boolean') invalid(c, 'abandon')
  const result = c.recoverResult(input.abandon === true)
  if (!result) return { order: null, closed: result === null }
  // Only creation receipts have version 1. Never replay a change or a stale status.
  if (result.order?.version !== 1 || result.order.status !== 'new') c.fail('KEY_REUSED')
  try {
    const { id, number, status } = orderView(c, load(c, result.order.id))
    return { order: { id, number, status } }
  } catch (err) {
    // An unpublished line hides the order, but its creation key is still spent.
    if (err.code === 'NOT_FOUND') c.fail('NOT_FOUND', { closed: true })
    throw err
  }
}

function update(c, row, type, status, note = '', patch = {}) {
  const next = { ...row, ...patch, status, version: row.version + 1 }
  const result = c.db.prepare(`UPDATE trade_orders SET status=?, version=?, lines=?, total=?, agreedAt=?
    WHERE id=? AND version=? AND status=?`).run(status, next.version, next.lines, next.total, next.agreedAt,
      row.id, row.version, row.status)
  if (!result.changes) c.fail('CONFLICT', { version: load(c, row.id).version })
  if (status==='sold'&&row.status!=='sold') c.s.store?.completeInvite?.(c,next)
  record(c, next, type, note)
  return next
}

const allowed = {
  new: ['agree', 'amend', 'cancel'],
  agreed: ['amend', 'dispatch', 'complete', 'cancel'],
  transit: ['complete', 'cancel'],
  returning: ['receiveBack']
}

function transition(c, row, input) {
  const { id, status } = row
  const lines = JSON.parse(row.lines)
  switch (input.action) {
    case 'agree': {
      const agreedAt = instant(c, input.agreedAt, 'agreedAt')
      if (agreedAt <= c.now) invalid(c, 'agreedAt', 'past')
      return update(c, row, 'order.agreed', 'agreed', '', { agreedAt })
    }
    case 'amend': {
      const note = reason(c, input)
      const replacement = quote(c, input.lines, { previous: lines })
      if (lines.length === replacement.lines.length && lines.every(original =>
        replacement.lines.some(item => item.variantId === original.variantId && item.qty === original.qty)))
        invalid(c, 'lines', 'unchanged')
      reserve(c, id, lines, replacement.lines, 'amend', note)
      return update(c, row, 'order.changed', status, note,
        { lines: JSON.stringify(replacement.lines), total: replacement.total })
    }
    case 'dispatch':
      for (const { variantId, qty } of lines)
        move(c, variantId, 'dispatch', id, { physical: -qty, reserved: -qty, transit: qty })
      return update(c, row, 'order.dispatched', 'transit')
    case 'complete': {
      const { saleId } = sell(c, { lines, total: row.total }, row)
      return update(c, row, 'order.sold', 'sold', '', { saleId })
    }
    case 'cancel': {
      const note = reason(c, input)
      if (status !== 'transit') reserve(c, id, lines, [], 'cancel', note)
      return update(c, row, 'order.cancelled', status === 'transit' ? 'returning' : 'cancelled', note)
    }
    case 'receiveBack': {
      const note = input.reason == null ? '' : reason(c, input)
      for (const line of lines) isolate(c, { ...line, orderId: id }, note)
      return update(c, row, 'order.receiveBack', 'cancelled', note)
    }
    default: invalid(c, 'action')
  }
}

function change(c, input) {
  const row = load(c, input.id)
  if (positive(c, input.version, 'version') !== row.version) c.fail('CONFLICT', { version: row.version })
  const buyer = c.actor.role === 'buyer'
  if (row.status==='new'&&row.expiresAt<=c.now) c.fail('INVALID_STATE')
  const d=delivery(c,row.id)
  if (d) {
    if (d.data.rescheduleUntil&&Date.parse(d.data.rescheduleUntil)<=c.now) c.fail('INVALID_STATE')
    if (d.data.stage==='ready'&&Date.parse(d.data.holdUntil)<=c.now &&
      !['event','cancel','reviewCancel','assign','note'].includes(input.action)) c.fail('INVALID_STATE')
    if (['amend','complete'].includes(input.action)&&input.consent!==true) invalid(c,'consent','required')
    const next=dispatch(c,row,input,d,{reserve,update,transition})
    return {order:orderView(c,next,!buyer)}
  }
  if (buyer && (input.action !== 'cancel' || row.status !== 'new')) c.fail('FORBIDDEN')
  if (!allowed[row.status]?.includes(input.action)) c.fail('INVALID_STATE')
  if (['amend','complete'].includes(input.action) && input.consent !== true) invalid(c, 'consent', 'required')
  const next = transition(c, row, input)
  return { order: orderView(c, next, !buyer) }
}

export function tick(c, {limit=-1}={}) {
  const rows=dueRows(c,limit)
  let expired = 0
  let reminded = 0
  for (const row of rows) {
    const d=delivery(c,row.id), timer=d?.data.timer
    if (d?.data.stage==='ready'&&Date.parse(d.data.holdUntil)<=c.now)
      missed(c,row,d,Date.parse(d.data.holdUntil))
    if ((row.status==='new'&&row.expiresAt<=c.now) || Date.parse(d?.data.rescheduleUntil)<=c.now) {
      if (d) expireDelivery(c,d)
      reserve(c, row.id, JSON.parse(row.lines), [], 'expire')
      update(c, row, 'order.expired', 'expired')
      expired++
    } else if (timer) {
      if (timer.until>c.now) {
        timer.remindedAt=c.now
        timer.at=timer.until
        d.save()
        emit(c,row,'order.reminder',iso(timer.until))
        reminded++
      } else {
        if (d.data.offer) d.data.offer.expired=true
        schedule(c,row,d.data)
        d.save()
        update(c,row,'order.changed',row.status)
        expired++
      }
    } else {
      const result = c.db.prepare(`UPDATE trade_orders SET remindedAt=?
        WHERE id=? AND version=? AND status='new' AND remindedAt IS NULL`).run(c.now, row.id, row.version)
      if (result.changes) {
        emit(c, row, 'order.reminder')
        reminded++
      }
    }
  }
  return { reminded, expired }
}

export const orderActions = {
  ...profileActions,
  'order.create': { access: 'buyer', write: true, run: create },
  'order.recover': { access: 'buyer', write: true, cache: false, run: recover },
  'order.change': { access: ['buyer','orders'], write: true, run: change },
  'trade.tick': { access: 'internal', write: true, run: tick }
}
