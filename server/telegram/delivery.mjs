import { randomUUID } from 'node:crypto'
import { current, render, sameConsent } from './events.mjs'
import { buyer, consent, demoId, iso, job, stop, validUser } from './policy.mjs'
import { dailyBatch,markDelivered,searchDue } from './search.mjs'

const lease = 60000
const maxTries = 4
const busy = new WeakSet()
const byId = (c, id) => c.db.prepare('SELECT * FROM telegram_outbox WHERE id=?').get(id)
const internal = run => ({ access: 'internal', write: true, cache: false, run })

function enabled(c, env) {
  if (!c.channelOpen()) return false
  if (c.mode === 'demo') return true
  if (c.cloud) return c.cloud.delivery && c.db.prepare('SELECT bot_id FROM telegram_delivery WHERE singleton=1').get().bot_id === c.cloud.botId
  if (typeof SHOP_REQUEST_ONLY !== 'undefined' && SHOP_REQUEST_ONLY) return false
  env ??= process.env
  return env.SHOP_TG_BRIDGE === '1' && env.SHOP_TG_DELIVERY === '1'
    && c.db.prepare('SELECT bot_id FROM telegram_delivery WHERE singleton=1').get().bot_id === env.SHOP_TG_BOT_ID
    && /^[A-Za-z0-9_-]{32,128}$/.test(env.SHOP_TG_SECRET ?? '')
    && /^[1-9]\d{0,15}:[\w-]{20,}$/.test(env.SHOP_TG_TOKEN ?? '')
    && env.SHOP_TG_TOKEN.split(':')[0] === env.SHOP_TG_BOT_ID
    && /^[a-z][a-z\d_]{1,28}bot$/i.test(env.SHOP_TG_USERNAME ?? '')
}

function status(c, { offset = 0, summaryOnly = false }) {
  if (c.actor.role !== 'owner') c.fail('FORBIDDEN')
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % 100 || typeof summaryOnly !== 'boolean')
    c.fail('VALIDATION', { field: 'offset' })
  const counts = c.db.prepare(`SELECT
    count(*) AS total,
    count(*) FILTER (WHERE state IN ('pending','claimed','sending')) AS pending,
    count(*) FILTER (WHERE state IN ('failed','blocked')) AS failed,
    count(*) FILTER (WHERE state='unknown') AS unknown FROM telegram_outbox`).get()
  const active = enabled(c)
  const result = { enabled: active, mode: c.mode, ...counts, retryable: 0, items: [] }
  if (c.cloud?.usage && !summaryOnly) {
    const { lastTick,late,requests,reads,writes,limits,level }=c.cloud.usage(c.now)
    result.cloud={lastTick,late,requests,reads,writes,limits,level,tasks:c.cloud.tasks}
  }
  if (!counts.total || (summaryOnly && !active)) return result
  // Keep current manual decisions ahead of expired failures, even if the
  // expired ones are more recent. Read ordinary history only for this page.
  const project = ({id,type,state,attempts,at,payload}, retryable) => {
    const item = {id,type,state,attempts,at:iso(at),retryable}
    if (type.startsWith('order.')) {
      const { number } = JSON.parse(payload)
      if (typeof number === 'string' && /^\d+$/.test(number)) item.orderNumber = number
    }
    return item
  }
  const stale = []
  const expired = summaryOnly ? 'AND expires>?' : ''
  const failures = c.db.prepare(`SELECT * FROM telegram_outbox
    WHERE state IN ('unknown','failed') ${expired} ORDER BY at DESC,rowid DESC`)
  for (const row of failures.iterate(...(summaryOnly ? [c.now] : []))) {
    if (active && current(c, row)) {
      if (++result.retryable > offset && !summaryOnly && result.items.length < 100)
        result.items.push(project(row,true))
    } else if (!summaryOnly && stale.length < offset + 100) stale.push(project(row,false))
  }
  if (summaryOnly || offset >= counts.total) return result
  const skip = Math.max(0,offset-result.retryable)
  result.items.push(...stale.slice(skip, skip + 100 - result.items.length))
  if (result.items.length < 100) {
    const history = c.db.prepare(`SELECT id,type,state,attempts,at,payload FROM telegram_outbox
      WHERE state NOT IN ('unknown','failed') ORDER BY at DESC,rowid DESC LIMIT ? OFFSET ?`)
    for (const row of history.iterate(100-result.items.length,Math.max(0,skip-stale.length)))
      result.items.push(project(row,false))
  }
  return result
}

function retry(c, { id, reason, expectedState, expectedAttempts }) {
  if (c.actor.role !== 'owner') c.fail('FORBIDDEN')
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 240 || typeof id !== 'string') {
    c.fail('VALIDATION', { field: 'reason', reason: 'required' })
  }
  const row = byId(c, id)
  if (!row) c.fail('NOT_FOUND')
  if (!['failed', 'unknown'].includes(row.state) || !enabled(c) || !current(c, row)) c.fail('INVALID_STATE')
  // A stale confirmation can predate an ambiguous attempt. Require a fresh
  // decision even when two successive attempts ended in the same state.
  if (row.state !== expectedState || row.attempts !== expectedAttempts) c.fail('CONFLICT')
  c.db.prepare("UPDATE telegram_outbox SET state='pending',retries=0,at=?,due=max(due,?) WHERE id=?")
    .run(c.now, c.now, id)
  c.audit('telegram.retry', id, { reason: reason.trim(), status: row.state })
  return { ok: true }
}

// The claim has no external effect. A lost claim can be recovered. Once sending was
// committed the network may have accepted the message and recovery must stop.
export function claim(c, { recoverOnly = false }) {
  if(!c.cloud)c.db.prepare('DELETE FROM telegram_phone WHERE expires<=?').run(c.now)
  const cap=c.cloud ? 128 : -1
  c.db.prepare(`UPDATE telegram_attempts SET outcome='unknown',finished=? WHERE rowid IN
    (SELECT rowid FROM telegram_attempts WHERE outcome='sending' AND at<=? LIMIT ?)`).run(c.now, c.now - lease, cap)
  c.db.prepare(`UPDATE telegram_outbox SET state='unknown',ticket=NULL,at=?
    WHERE rowid IN (SELECT rowid FROM telegram_outbox WHERE state='sending' AND at<=? LIMIT ?)`).run(c.now, c.now - lease, cap)
  c.db.prepare(`UPDATE telegram_outbox SET state='pending',ticket=NULL,at=?
    WHERE rowid IN (SELECT rowid FROM telegram_outbox WHERE state='claimed' AND at<=? LIMIT ?)`).run(c.now, c.now - lease, cap)
  if (recoverOnly || c.db.prepare('SELECT resume_at FROM telegram_delivery WHERE singleton=1').get().resume_at > c.now) return {}
  const row = c.db.prepare(`SELECT id FROM telegram_outbox o
    WHERE state='pending' AND due<=? AND (? OR NOT EXISTS (
      SELECT 1 FROM telegram_outbox recent WHERE recent.user_id=o.user_id
        AND (recent.state IN ('claimed','sending') OR (recent.at>? AND recent.state IN ('sent','unknown')))
    )) ORDER BY due,rowid LIMIT 1`).get(c.now, Number(c.mode === 'demo'), c.now - 1000)
  if (!row) return {}
  const ticket = c.id()
  c.db.prepare("UPDATE telegram_outbox SET state='claimed',at=?,ticket=? WHERE id=?")
    .run(c.now, ticket, row.id)
  return { id: row.id, ticket }
}

export function start(c, { id, ticket, permitted }) {
  const row = byId(c, id)
  if (row?.state !== 'claimed' || row.ticket !== ticket || row.at + lease <= c.now) return { ready: false }
  const { resume_at } = c.db.prepare('SELECT resume_at FROM telegram_delivery WHERE singleton=1').get()
  if (resume_at > c.now) {
    c.db.prepare("UPDATE telegram_outbox SET state='pending',at=?,ticket=NULL WHERE id=?").run(c.now, id)
    return { ready: false }
  }
  if (!permitted || !current(c, row)) {
    c.db.prepare("UPDATE telegram_outbox SET state='skipped',at=?,ticket=NULL WHERE id=?").run(c.now, id)
    return { ready: false }
  }
  if(row.type==='saved.match'&&JSON.parse(row.payload).cadence!=='instant'&&JSON.parse(row.payload).cadence){
    const due=searchDue(c.now,'daytime',c.config.timezone)
    if(due>c.now){
      c.db.prepare("UPDATE telegram_outbox SET state='pending',ticket=NULL,due=?,at=? WHERE id=?").run(due,c.now,id)
      return {ready:false}
    }
  }
  dailyBatch(c,row,current)
  c.db.prepare("UPDATE telegram_outbox SET state='sending',attempts=attempts+1,retries=retries+1,at=? WHERE id=?")
    .run(c.now, id)
  c.db.prepare("INSERT INTO telegram_attempts(ticket,notification,at,outcome) VALUES(?,?,?,'sending')")
    .run(ticket, id, c.now)
  return { ready: true }
}

function pause(c, seconds) {
  const delay = Number.isSafeInteger(seconds) && seconds > 0 ? Math.min(seconds, 2147483647) : 60
  const due = c.now + delay * 1000
  c.db.prepare('UPDATE telegram_delivery SET resume_at=max(resume_at,?) WHERE singleton=1').run(due)
  return due
}

// Only the authenticated handler can report a definitive refusal of a direct SDK reply.
function replyFailure(c, { botId, updateId, userId, generation, code, retryAfter }) {
  if (!validUser(userId) || !Number.isSafeInteger(updateId) || updateId < 0
      || !Number.isSafeInteger(generation) || ![403, 429].includes(code)) c.fail('VALIDATION')
  const receipt = c.db.prepare(`UPDATE telegram_updates SET reported=? WHERE bot=? AND update_id=?
    AND reported=0 AND at>=?`).run(code, botId, updateId, c.now - lease)
  if (!receipt.changes) return { ignored: true }
  if (code === 429) pause(c, retryAfter)
  else if (consent(c, 'tg:' + userId)?.generation === generation) stop(c, 'tg:' + userId, true)
  return { ok: true }
}

export function finish(c, { id, ticket, outcome, retryAfter, retry }) {
  const row = byId(c, id)
  if (row?.state !== 'sending' || row.ticket !== ticket) return { stale: true }
  let state = outcome, due = c.now
  if (outcome === 'limited') {
    // A flood limit can apply to the entire bot. Do not immediately try another recipient.
    due = pause(c, retryAfter)
    state = !sameConsent(c, row) ? 'skipped' : row.retries >= maxTries || (c.cloud && !retry) ? 'failed' : 'pending'
  }
  c.db.prepare('UPDATE telegram_attempts SET outcome=?,finished=? WHERE ticket=?').run(outcome, c.now, ticket)
  if(state==='sent'&&row.type==='saved.match'){
    for(const delivered of c.db.prepare("SELECT * FROM telegram_outbox WHERE ticket=? AND state='sending'").all(ticket))
      markDelivered(c,delivered)
  }
  c.db.prepare("UPDATE telegram_outbox SET state=?,ticket=NULL,due=?,at=? WHERE ticket=? AND state='sending'").run(state, due, c.now, ticket)
  if (outcome === 'blocked' && sameConsent(c, row)) stop(c, row.user_id, true)
  return { state }
}

export const deliveryActions = {
  'telegram.status': { access: 'settings', run: status },
  'telegram.retry': { access: 'settings', write: true, run: retry },
  'telegram.replyFailure': internal(replyFailure),
  'telegram.claim': internal(claim), 'telegram.start': internal(start), 'telegram.finish': internal(finish)
}

function classify(result) {
  if (result?.ok === true && result.error_code === undefined) return { outcome: 'sent' }
  if (result?.ok !== false) return { outcome: 'unknown' }
  const code = result?.error_code
  if (code === 403) return { outcome: 'blocked' }
  if (code === 429) return { outcome: 'limited', retryAfter: result.parameters?.retry_after }
  if (Number.isInteger(code) && code >= 400 && code < 500 && code !== 408) return { outcome: 'failed' }
  return { outcome: 'unknown' }
}

async function deliver({ chatId, text, route, label, buttons=[], thumb }, env) {
  const startapp = Buffer.from(route).toString('base64url')
  const url = 'https://t.me/' + env.SHOP_TG_USERNAME + '?startapp=' + startapp
  const reply_markup={inline_keyboard:[[{text:label,url}],...buttons.map(row=>row.map(b=>({text:b.text,callback_data:b.data})))]}
  const photo=text.length<=1024&&thumb?.startsWith('data:image/jpeg;base64,')
  const payload={method:'POST',redirect:'error',signal:AbortSignal.timeout(8000)}
  if(photo){
    const data=new FormData()
    data.set('chat_id',String(chatId))
    data.set('caption',text)
    data.set('reply_markup',JSON.stringify(reply_markup))
    data.set('photo',new Blob([Buffer.from(thumb.slice(23),'base64')],{type:'image/jpeg'}),'preview.jpg')
    payload.body=data
  }else{
    payload.headers={'content-type':'application/json'}
    payload.body=JSON.stringify({chat_id:chatId,text,link_preview_options:{is_disabled:true},reply_markup})
  }
  const res=await fetch('https://api.telegram.org/bot'+env.SHOP_TG_TOKEN+(photo?'/sendPhoto':'/sendMessage'),payload)
  const body = await res.json()
  if (res.ok) {
    if (body?.ok !== true || !Number.isSafeInteger(body.result?.message_id)
        || (body.result.chat && body.result.chat.id !== chatId)) return null
  } else if (body?.ok !== false || body.error_code !== res.status) return null
  return body
}

const invoke = (shop, action, input = {}) =>
  shop.invoke(job, { action: 'telegram.' + action, input, key: randomUUID() })

export async function pump(shop, { send, env = process.env } = {}) {
  if (busy.has(shop)) return 0
  busy.add(shop)
  let sent = 0
  try {
    const c = shop.context(job)
    if (!c.db.prepare(`SELECT 1 FROM telegram_outbox WHERE (state='pending' AND due<=?)
        OR (state IN ('sending','claimed') AND at<=?) LIMIT 1`).get(c.now, c.now - lease)) return 0
    if (c.mode === 'pilot' && c.channelOpen() && !enabled(c, env)) {
      // Disabling network delivery must not leave abandoned attempts stuck in "sending".
      invoke(shop, 'claim', { recoverOnly: true })
      return 0
    }
    for (let i = 0; i < 20; i++) {
      const next = invoke(shop, 'claim')
      if (!next.ok || !next.data.id) break
      const { id, ticket } = next.data
      const row = byId(c, id)
      const chatId = Number(row.user_id.slice(3))
      const actor = buyer(chatId)
      const gate = shop.invoke(actor, { action: 'session.get' })
      const permitted = gate.ok && enabled(shop.context(job), env)
      const result = invoke(shop, 'start', { id, ticket, permitted })
      if (!result.ok) break
      if (!result.data.ready) continue
      if (row.attempts > 0) shop.metrics?.retry()
      let outcome
      try {
        const recipient = shop.context(actor)
        const msg = { ...render(recipient, row), chatId,
          label: recipient.text(row.type === 'saved.match' ? 'telegram.saved' : 'telegram.orders') }
        if (!msg.text || msg.text.length > 4096 || !msg.label) outcome = { outcome: 'failed' }
        else if (send) outcome = classify(await send(msg))
        else if (c.mode === 'demo') outcome = { outcome: 'sent' }
        else outcome = classify(await deliver(msg, env))
      } catch {
        outcome = { outcome: 'unknown' }
      }
      const done = invoke(shop, 'finish', { id, ticket, ...outcome })
      if (!done.ok || outcome.outcome === 'limited') break
      if (done.data.state === 'sent') sent++
    }
    return sent
  } finally {
    busy.delete(shop)
  }
}

export function inbox(shop) {
  const actor = buyer(demoId)
  const gate = shop.invoke(actor, { action: 'session.get' })
  if (!gate.ok) return gate
  const c = shop.context(actor)
  const rows = c.db.prepare(`SELECT * FROM telegram_outbox WHERE user_id=? AND state='sent'
    ORDER BY at DESC,rowid DESC LIMIT 20`).all(actor.id)
  const items = rows.filter(row => current(c, row)).map(row =>
    ({ id: row.id, at: iso(row.at), ...render(c, row) })).reverse()
  return { ok: true, data: { items } }
}
