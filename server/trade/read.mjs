import { decorate, delivery } from './delivery.mjs'
import { instant, invalid, iso, query, string } from './common.mjs'

const statuses = ['new', 'agreed', 'transit', 'returning', 'cancelled', 'expired', 'sold']

function visibleLines(c, lines) {
  return lines.every(line => {
    const product = c.s.goods.get(c, line.variantId)
    return product && c.visible(product)
  })
}

function visibleOrder(c,row) {
  if (!visibleLines(c,JSON.parse(row.lines))) return false
  // After a partial sale the stock ledger follows only the part still in
  // transit. Both parts remain visible in the receipt and need the same gate.
  const split=delivery(c,row.id)?.data.split
  return !split || visibleLines(c,[...split.taken,...split.back])
}

const selectOrder = `SELECT o.*,s.id AS saleId FROM trade_orders o
  LEFT JOIN trade_sales s ON s.orderId=o.id`

export function load(c, id) {
  const row = c.db.prepare(selectOrder + ' WHERE o.id=?').get(string(c, id, 'id'))
  if (!row || (c.actor.role === 'buyer' && (row.userId !== c.actor.id || !visibleOrder(c,row))))
    c.fail('NOT_FOUND')
  return row
}

export function orderView(c, row, desk = false) {
  const lines = JSON.parse(row.lines).map(({ variantId, title, qty, price }) => ({ variantId, title, qty, price }))
  const { id, status, version, total, termsVersion, saleId, agreedAt, createdAt, expiresAt } = row
  const due = status === 'new' ? expiresAt : ['agreed','transit'].includes(status) ? agreedAt : null
  const order = {
    id, number: String(row.seq).padStart(4, '0'), status, version, lines, total,
    createdAt: iso(createdAt), expiresAt: status === 'new' ? iso(expiresAt) : null,
    agreedAt: iso(agreedAt), termsVersion, overdue: due != null && due <= c.now, saleId: saleId ?? null
  }
  if (desk) order.contact = row.contact ?? c.db.prepare('SELECT contact FROM trade_contacts WHERE orderId=?').get(id).contact
  decorate(c,row,order,desk)
  const bonus=c.s.store?.redeemInvite?.(c,row)
  if (bonus?.discount) order.bonus=bonus
  return order
}

export function own(c, userId) {
  if (c.actor.role === 'buyer' && c.actor.id !== userId) return []
  if (['mini','bot'].includes(c.actor.channel) && !c.s.goods.channelSafe(c)) return []
  return c.db.prepare(selectOrder + ' WHERE o.userId=? ORDER BY o.seq DESC').all(userId)
    .filter(row => visibleOrder(c,row)).map(row => orderView(c, row))
}

function queue(c, input) {
  const q = query(c, input)
  const status = input.status ?? null
  if (status !== null && !statuses.includes(status)) invalid(c, 'status')
  const rows = c.db.prepare(`SELECT o.*,s.id AS saleId,t.contact FROM trade_orders o
    LEFT JOIN trade_sales s ON s.orderId=o.id JOIN trade_contacts t ON t.orderId=o.id
    WHERE (? IS NULL OR o.status=?) ORDER BY o.seq DESC`).all(status, status)
  return { orders: rows.map(row => orderView(c, row, true)).filter(order => {
    if (!q) return true
    const split=order.delivery?.split, lines=split?[...split.taken,...split.back]:order.lines
    return [order.number,order.contact,order.delivery?.tracking,...lines.flatMap(l=>[l.title,l.variantId])]
      .some(value => value?.toLowerCase().includes(q))
  }) }
}

// Revalidate recipient, exact revision, channel and deadline just before delivery.
export function eventCurrent(c, event) {
  if (!event || typeof event.entityId !== 'string' || !Number.isSafeInteger(event.version) ||
    !c.s.goods.channelSafe(c)) return false
  // The physical intake after a cancelled dispatch is an internal revision.
  // The same cancellation remains the last customer event, never enqueue it twice.
  const row = c.db.prepare(`SELECT o.*,r.type,r.version AS eventVersion
    FROM trade_orders o JOIN trade_revisions r ON r.orderId=o.id
    WHERE o.id=? AND r.type NOT IN ('order.receiveBack','order.internal') ORDER BY r.version DESC LIMIT 1`).get(event.entityId)
  if (!row || row.userId !== event.userId
    || (c.actor.role === 'buyer' && c.actor.id !== row.userId)
    || (row.status === 'new' && c.now >= row.expiresAt)) return false
  if (event.type === 'order.reminder') {
    const timer=delivery(c,row.id)?.data.timer
    if (event.version<row.eventVersion || event.version>row.version) return false
    if (timer) {
      if (timer.remindedAt==null || c.now<timer.remindedAt || c.now>=timer.until ||
        event.data?.expiresAt!==iso(timer.until)) return false
    } else if (row.status !== 'new' || row.remindedAt == null || c.now < row.remindAt) return false
  } else if (row.eventVersion!==event.version || row.type!==event.type ||
    (row.remindedAt!=null && event.type==='order.created')) return false
  return visibleOrder(c,row)
}

function boundary(c, value, field) {
  if (Number.isSafeInteger(value)) return value
  return instant(c, value, field)
}

// A return affects the date of physical receipt, even if disposal is decided later.
export function sales(c, from, to) {
  const start = boundary(c, from, 'from')
  const end = boundary(c, to, 'to')
  if (end < start) invalid(c, 'to')
  const items = new Map()
  const rows = c.db.prepare(`SELECT l.variantId, l.qty sold, 0 returned, l.price
    FROM trade_sales s JOIN trade_sale_lines l ON l.saleId=s.id WHERE s.at>=? AND s.at<?
    UNION ALL
    SELECT r.variantId, 0, r.qty, l.price FROM trade_returns r
    JOIN trade_sale_lines l ON l.saleId=r.saleId AND l.variantId=r.variantId WHERE r.at>=? AND r.at<?`)
  for (const { variantId, sold, returned, price } of rows.iterate(start, end, start, end)) {
    const item = items.get(variantId) ?? { variantId, sold: 0, returned: 0, net: 0, amount: 0 }
    item.sold += sold
    item.returned += returned
    item.net += sold - returned
    item.amount += (sold - returned) * price
    if (![item.sold, item.returned, item.net, item.amount].every(Number.isSafeInteger)) invalid(c, 'amount', 'overflow')
    items.set(variantId, item)
  }
  return [...items.values()]
}

export const readActions = {
  'order.recipient':{access:['buyer','orders'],run:(c,p)=>{
    if (c.actor.channel==='bot') c.fail('FORBIDDEN')
    const row=load(c,p.id), d=delivery(c,row.id)
    if (!d) c.fail('NOT_FOUND')
    return {version:row.version,recipient:d.secret.recipient,pending:d.secret.pending,claimReason:d.secret.claimReason,
      cancelReason:d.secret.cancelReason}
  }},
  'order.mine': { access: 'buyer', run: c => ({ orders: own(c, c.actor.id) }) },
  'order.queue': { access: 'orders', run: queue },
  'order.get': { access: ['buyer','orders'], run: (c, p) =>
    ({ order: orderView(c, load(c, p.id), c.actor.role !== 'buyer') }) }
}
