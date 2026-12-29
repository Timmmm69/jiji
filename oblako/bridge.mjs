import { createHmac, timingSafeEqual } from 'node:crypto'
import { fail } from '../server/core/access.mjs'
import { actions, mini } from '../server/telegram/index.mjs'
import { update } from '../server/telegram/bot.mjs'
import { job, buyer, open } from '../server/telegram/policy.mjs'
import { render } from '../server/telegram/events.mjs'
import { claim, start, finish } from '../server/telegram/delivery.mjs'
import { tick } from '../server/trade/orders.mjs'
import { botStaff } from './staff.mjs'

export const keyOK = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(value)
export function checkMac(request, raw, key) {
  const signature = request.headers.get('X-Shop-Signature')
  if (!keyOK(key) || !/^[0-9a-f]{64}$/.test(signature)) fail('UNAUTHORIZED')
  const expected = createHmac('sha256',key).update('shop-v1\nPOST\n'+request.url+'\n'+raw).digest()
  if (!timingSafeEqual(expected,Buffer.from(signature,'hex'))) fail('UNAUTHORIZED')
}

export function verifyBridge(env, body, request, raw) {
  if ((body.type==='task' ? env.SHOP_TASKS : env.SHOP_TG_BRIDGE) !== '1' || !/^[1-9]\d{0,15}$/.test(env.SHOP_TG_BOT_ID) ||
      body.botId !== env.SHOP_TG_BOT_ID || body.installId !== env.SHOP_INSTALL_ID ||
      env.SHOP_TG_SECRET === env.SHOP_TASK_SECRET || request.headers.has('authorization')) fail('UNAUTHORIZED')
  checkMac(request,raw,body.type === 'task' ? env.SHOP_TASK_SECRET : env.SHOP_TG_SECRET)
}

// Stop new grants before spending the reserve for receipts and withdrawals.
export function priority(body) {
  if (body.type==='task') return body.action==='finish'?'critical':body.action==='tick'?'tick':'regular'
  const u=body.update
  if (body.type==='replyFailure' || (body.type==='update' && (u?.my_chat_member ||
      u?.callback_query?.data==='stop' || /^\/stop(?:@\w+)?(?:\s|$)/i.test(u?.message?.text)))) return 'critical'
  return 'regular'
}

export const bridgeSchema = `
  CREATE TABLE IF NOT EXISTS cloud_steps (
    id TEXT PRIMARY KEY, expires INTEGER NOT NULL, result TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS step_expiry ON cloud_steps(expires);
  CREATE INDEX IF NOT EXISTS cloud_attempts ON telegram_attempts(outcome,at);
  CREATE INDEX IF NOT EXISTS cloud_sending ON telegram_outbox(state,at);
  CREATE INDEX IF NOT EXISTS cloud_recovery ON core_recovery(expires);
  CREATE INDEX IF NOT EXISTS cloud_challenge ON telegram_consent(until);
  CREATE INDEX IF NOT EXISTS cloud_phone_expiry ON telegram_phone(expires);
  CREATE INDEX IF NOT EXISTS cloud_invites ON core_users(expires);
  CREATE INDEX IF NOT EXISTS cloud_unknown_series ON goods_series(kind,categoryId)
    WHERE kind!='safe' OR categoryId NOT IN ('paper','tools');
  CREATE INDEX IF NOT EXISTS cloud_series ON goods_series(categoryId,kind);
  CREATE INDEX IF NOT EXISTS cloud_visible ON goods_variants(seriesId) WHERE published=1 AND price>0;
  CREATE INDEX IF NOT EXISTS cloud_unsafe_draft ON goods_drafts(safe) WHERE safe=0 AND state='draft';
  CREATE INDEX IF NOT EXISTS cloud_reminders ON trade_orders(remindAt) WHERE status='new' AND remindedAt IS NULL;
`

function pending(c) {
  return c.cloud.delivery && !!c.db.prepare(`SELECT 1 FROM telegram_outbox
    WHERE state='pending' AND due<=? AND (SELECT resume_at FROM telegram_delivery WHERE singleton=1)<=? LIMIT 1`)
    .get(c.now,c.now)
}

// Keep idempotency records, consent history, orders and audit data. Only temporary
// credentials, steps and expired leases are collected, in small indexed batches.
function sweep(c) {
  let more = false
  for (const [table,field,change] of [
    ['cloud_admin_nonce','expires'], ['telegram_nonce','expires'], ['cloud_steps','expires'], ['core_sessions','expires'],
    ['telegram_phone','expires'], ['core_recovery','expires'], ['telegram_consent','until','challenge=NULL,until=NULL'],
    ['core_users','expires','ticket=NULL,expires=NULL'], ['desk_invites','expires'], ['desk_requests','expires']
  ]) {
    const operation = change ? 'UPDATE '+table+' SET '+change : 'DELETE FROM '+table
    // A signed nonce is still valid at exactly ts + 60 s.
    const op = table==='telegram_phone' ? '<=' : '<'
    const result = c.db.prepare(operation+' WHERE rowid IN (SELECT rowid FROM '+table+
      ' WHERE '+field+op+'? ORDER BY '+field+' LIMIT 128)').run(c.now)
    more ||= result.changes === 128
  }
  c.db.prepare('INSERT OR REPLACE INTO cloud_health VALUES (1,?)').run(c.now)
  claim(c,{recoverOnly:true})
  const { expired, reminded } = tick(c,{limit:8})
  return {expired,reminded,more:more || expired+reminded===8,delivery:pending(c)}
}

function reserveMessage(shop,c) {
  if (!pending(c) || !c.channelOpen()) return {more:false}
  const { id, ticket } = claim(c,{})
  if (!id) return {more:false}
  const row = c.db.prepare('SELECT * FROM telegram_outbox WHERE id=?').get(id)
  if (!start(c,{id,ticket,permitted:true}).ready) return {more:pending(c)}
  const chatId = Number(row.user_id.slice(3))
  const recipient = shop.context(buyer(chatId))
  const { text, route, buttons, thumb } = render(recipient,row)
  const label = recipient.text(row.type === 'saved.match' ? 'telegram.saved' : 'telegram.orders')
  if (!text || text.length>4096 || !label) {
    finish(c,{id,ticket,outcome:'failed'})
    return {more:pending(c)}
  }
  const result={id,ticket,chatId,text,label,route,...(buttons?{buttons}:{}),attempt:row.retries+1,validUntil:Math.min(row.expires,c.now+15000),more:pending(c)}
  if (row.type==='saved.match' && text.length<=1024 && typeof thumb==='string' && thumb.length<=4500 &&
      thumb.startsWith('data:image/jpeg;base64,/9j/')) {
    const data={...result,thumb}
    if (new TextEncoder().encode(JSON.stringify({ok:true,data})).byteLength<=32768) return data
  }
  return result
}

function task(shop,c,body) {
  const {action,runId,step,startedAt,id,ticket,outcome,retryAfter} = body
  if (!Number.isSafeInteger(startedAt) || startedAt>c.now+15000 || startedAt<c.now-120000 ||
      typeof runId!=='string' || !/^[A-Za-z0-9_-]{8,90}$/.test(runId) ||
      !Number.isInteger(step) || step<0 || step>32 || !['tick','next','finish'].includes(action)) fail('VALIDATION')
  const key = runId+':'+step+':'+action
  const previous = c.db.prepare('SELECT result FROM cloud_steps WHERE id=?').get(key)
  if (previous) return JSON.parse(previous.result)
  let result
  if (action==='tick') result = sweep(c)
  else if (action==='next') result = reserveMessage(shop,c)
  else {
    if (![id,ticket].every(v=>typeof v==='string' && /^[\w-]{1,128}$/.test(v)) ||
        !['sent','unknown','failed','limited','blocked'].includes(outcome) ||
        (retryAfter!==undefined && (!Number.isSafeInteger(retryAfter)||retryAfter<0))) fail('VALIDATION')
    result = finish(c,{id,ticket,outcome,retryAfter,retry:body.retry===true})
  }
  // Never replay an authorization to send. A lost finish can be retried without
  // changing a newer attempt, but a lost grant becomes unknown after its lease.
  c.db.prepare('INSERT INTO cloud_steps VALUES (?,?,?)').run(key,c.now+240000,
    JSON.stringify(action==='next' ? {more:false,duplicate:true} : result))
  return result
}

export function bridge(shop,body) {
  const c = shop.context(job)
  actions['telegram.nonce'].run(c,body)
  if (body.type==='staff')return {ok:true,data:botStaff(c,body)}
  if (body.type==='task') return {ok:true,data:task(shop,c,body)}
  if (body.type==='replyFailure') return {ok:true,data:actions['telegram.replyFailure'].run(c,body)}
  if (body.type==='update') {
    const post = body.update?.channel_post || body.update?.edited_channel_post
    return update(shop,false,body,post ? open(c) : c.channelOpen())
  }
  if (body.type!=='mini') fail('VALIDATION')
  if (!c.channelOpen()) fail('CHANNEL_CLOSED')
  return mini(shop,body.userId,body.request)
}
