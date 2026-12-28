import { consent, open, stop, buyer, demoId, job, isObject, validUser, iso } from './policy.mjs'
import { randomUUID } from 'node:crypto'

const commands = new Set(['start', 'orders', 'help', 'contact', 'notify', 'stop', 'search', 'saved'])
const silent = { duplicate: false, reply: null }
const invalid = code => ({ ok: false, error: { code, details: {} } })
const allowedStatus = new Set(['new','agreed','transit','returning','cancelled','expired','sold'])

function channelInput(post, edited, generation) {
  if (post?.chat?.type !== 'channel' || !Number.isSafeInteger(post.chat.id) || post.chat.id >= 0
      || !Number.isSafeInteger(post.message_id) || post.message_id <= 0
      || !Number.isSafeInteger(generation) || generation <= 0) return null
  const time = edited ? post.edit_date : post.date
  if (!Number.isSafeInteger(time) || time <= 0 || time > 253402300799) return null
  const groupId = post.media_group_id ?? null
  if (groupId !== null && (typeof groupId !== 'string' || !/^[\w-]{1,128}$/.test(groupId))) return null
  const text = post.text ?? post.caption ?? ''
  if (typeof text !== 'string' || text.length > 4096) return null
  // Keep one synthetic reference per post, never the file or Telegram's download handle.
  const attachments = post.photo?.length ? ['media-' + post.message_id] : []
  if (!edited && !text.trim() && !attachments.length) return { ignored: true }
  return { sourceId: String(post.chat.id), generation, messageId: String(post.message_id),
    groupId, editedAt: iso(time * 1000), text, attachments }
}

function readUpdate(local, body) {
  const update = body.update
  if (!isObject(update) || !Number.isSafeInteger(update.update_id) || update.update_id < 0) return null
  const types = ['message','callback_query','my_chat_member','channel_post','edited_channel_post']
    .filter(type => Object.hasOwn(update, type))
  if (types.length !== 1 || !isObject(update[types[0]])) return null
  const type = types[0]
  const entry = update[type]
  const input = { bot: local ? 'demo' : body.botId, updateId: update.update_id, callback: null }
  if (type === 'channel_post' || type === 'edited_channel_post') {
    const post = channelInput(entry, type === 'edited_channel_post', body.generation ?? (local ? 1 : null))
    return post ? { ...input, post } : null
  }
  const chat = type === 'callback_query' ? entry.message?.chat : entry.chat
  if (chat?.type !== 'private' || !validUser(chat.id) || (local && chat.id !== demoId)) return null
  input.userId = 'tg:' + chat.id
  if (type === 'my_chat_member') {
    if (!['kicked','left'].includes(entry.new_chat_member?.status)
        || (entry.from && entry.from.id !== chat.id)
        || (entry.new_chat_member.user && entry.new_chat_member.user.is_bot !== true)) return null
    return { ...input, command: 'blocked' }
  }
  if (!validUser(entry.from?.id) || entry.from.id !== chat.id || entry.from.is_bot) return null
  if(type==='message'&&entry.contact){
    if(entry.contact.user_id!==chat.id||typeof entry.contact.phone_number!=='string'||
       !/^\+?[0-9]{9,15}$/.test(entry.contact.phone_number)||!Number.isSafeInteger(entry.date))return null
    return {...input,command:'phone',phone:entry.contact.phone_number,date:entry.date}
  }
  if (type === 'callback_query') {
    if (typeof entry.id !== 'string' || !entry.id || entry.id.length > 128) return null
    input.callback = entry.id
    const value = entry.data
    if (typeof value !== 'string' || Buffer.byteLength(value) > 64) return null
    if (value.startsWith('allow:')) return { ...input, command: 'allow', challenge: value.slice(6) }
    const action=/^hunt:([pd]):([a-f0-9-]{36}):(\d{1,10})$/.exec(value)
    if(action)return {...input,command:'hunt',choice:action[1],searchId:action[2],revision:Number(action[3])}
    return { ...input, command: commands.has(value) ? value : 'stale' }
  }
  const command = typeof entry.text === 'string' && /^\/([a-z]+)(?:@[a-z0-9_]+)?(?:\s|$)/i.exec(entry.text)?.[1]?.toLowerCase()
  return { ...input, command: commands.has(command) ? command : 'unknown' }
}

// This write only returns non-sensitive receipt metadata. The reply is rendered in a
// fresh authorized read and cannot be replayed from a stored idempotency result.
function withdrawing(input) {
  return input?.command === 'blocked' || input?.command === 'stop'
}

function receive(c, input) {
  if (!withdrawing(input) && !open(c)) c.fail('CHANNEL_CLOSED')
  const { bot, updateId, callback, userId, command, post } = input
  const inserted = c.db.prepare('INSERT OR IGNORE INTO telegram_updates(bot,update_id,callback,at) VALUES(?,?,?,?)')
    .run(bot, updateId, callback, c.now)
  if (!inserted.changes) return { duplicate: true }
  if (post) {
    if (post.ignored) return { imported: false }
    const result = c.s.goods.ingest(c, post)
    if (!open(c)) c.fail('CHANNEL_CLOSED')
    return { imported: !result.ignored }
  }
  if(command==='phone'){
    c.db.prepare(`UPDATE telegram_phone SET phone=? WHERE user_id=? AND phone IS NULL
      AND expires>? AND expires-91000<=? AND ?<=?`)
      .run(input.phone,userId,c.now,input.date*1000,input.date*1000,c.now+5000)
    return {silent:true}
  }
  if(command==='start'){
    const prior=c.db.prepare('SELECT at FROM telegram_seen WHERE user_id=?').get(userId)
    c.db.prepare('INSERT OR REPLACE INTO telegram_seen VALUES(?,?)').run(userId,c.now)
    return {returning:!!prior&&c.now-prior.at>=600000}
  }
  if(command==='hunt'){
    if(!c.config.features.saved||!c.channelOpen())return {stale:true}
    const current=c.db.prepare(`SELECT p.revision FROM store_prefs p JOIN store_searches s ON s.id=p.search_id
      WHERE s.id=? AND s.user_id=? AND s.paused=0 AND s.notify=1`).get(input.searchId,userId)
    if(current?.revision!==input.revision)return {stale:true}
    if(input.choice==='p'){
      c.db.prepare('UPDATE store_searches SET paused=1,updated=? WHERE id=?').run(c.now,input.searchId)
      c.db.prepare('UPDATE store_reasons SET subscribed=0 WHERE search_id=?').run(input.searchId)
    }
    c.db.prepare("UPDATE store_prefs SET revision=revision+1,cadence=CASE WHEN ?='d' THEN 'daily' ELSE cadence END WHERE search_id=?")
      .run(input.choice,input.searchId)
    return {changed:input.choice==='p'?'paused':'daily'}
  }
  if (withdrawing(input)) {
    stop(c, userId, command === 'blocked')
  } else if (command === 'notify' && !consent(c, userId)?.enabled) {
    c.db.prepare(`INSERT INTO telegram_consent(user_id,challenge,until,at) VALUES(?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET challenge=excluded.challenge,until=excluded.until,at=excluded.at`)
      .run(userId, c.id(), c.now + 600000, c.now)
  } else if (command === 'allow') {
    const result = c.db.prepare(`UPDATE telegram_consent SET enabled=1,blocked=0,challenge=NULL,until=NULL,at=?,generation=generation+1
      WHERE user_id=? AND challenge=? AND until>?`).run(c.now, userId, input.challenge, c.now)
    if (!result.changes) return { stale: true }
  }
  return { duplicate: false }
}

function response(c, { command }) {
  if (c.actor.channel !== 'bot' || !open(c)) c.fail('FORBIDDEN')
  const fallback = (key, vars) => c.text('telegram.' + key, vars, 'bot', { texts: { common: {} } })
  const t = (key, vars) => {
    const text = c.text('telegram.' + key, vars, 'bot')
    return text.length > 4096 ? fallback(key, vars) : text
  }
  const nav = (key, route) => ({ text: t(key), route })
  const action = (key, data) => ({ text: t(key), data })
  const menu = [[nav('open', '#/catalog')], [action('orders', 'orders'), action('notify', 'notify')],
    [action('support', 'help'), action('contact', 'contact')]]
  if (c.config.features.saved) menu.push([nav('saved', '#/saved')])
  const answer = (text, buttons = menu) => ({ text, buttons })
  switch (command) {
    case 'orders': {
      const orders = c.s.trade.own(c, c.actor.id).filter(o => allowedStatus.has(o.status)).slice(0, 5)
      if (!orders.length) return answer(t('noOrders'))
      const lines = render => orders.map(o => render('orderLine', {
        number: o.number, status: render('status.' + o.status)
      })).join('\n')
      const summary = lines(t)
      const links = orders.map(o => [{ text: '№ ' + o.number, route: '#/order/' + encodeURIComponent(o.id) }])
      return answer(summary.length > 4096 ? lines(fallback) : summary, [...links, [nav('orders', '#/orders')]])
    }
    case 'notify':
    case 'allow': {
      const pref = consent(c, c.actor.id)
      if (pref?.enabled) return answer(t('enabled'), [[action('deny', 'stop')]])
      if (pref?.challenge && pref.until > c.now) return answer(t('ask'), [[action('allow', 'allow:' + pref.challenge)]])
      return answer(t('stale'))
    }
    case 'stop': return answer(t('disabled'))
    case 'contact': return answer(c.config.contact || t('noContact'))
    case 'saved': return c.config.features.saved ? answer(t('saved'), [[nav('saved', '#/saved')]]) : answer(t('unknown'))
    case 'help': return answer(t('help'), [[nav('support', '#/help')], [action('contact', 'contact')]])
    case 'search': return answer(t('search'), [[nav('open', '#/catalog')]])
    case 'start': return answer(t('start', { name: c.config.name }))
    case 'again': return answer('С возвращением! '+t('start',{name:c.config.name}))
    case 'paused': return answer('Поиск на паузе. Возобновить его можно в разделе «Сохранённое».')
    case 'daily': return answer('Переключили поиск на ежедневную подборку в 18:00 · '+c.config.timezone)
    case 'stale': return answer(t(command))
    default: return answer(t('unknown'))
  }
}

const phoneAction=run=>({access:'buyer',write:true,cache:false,run(c,p){
  if(c.actor.channel!=='mini'||!c.channelOpen())c.fail('FORBIDDEN')
  c.db.prepare('DELETE FROM telegram_phone WHERE user_id=? AND expires<=?').run(c.actor.id,c.now)
  return run(c,p)
}})
export const botActions = {
  'account.phoneBegin':phoneAction(c=>{
    const challenge=c.id()
    c.db.prepare('INSERT OR REPLACE INTO telegram_phone VALUES(?,?,?,NULL)').run(c.actor.id,challenge,c.now+90000)
    return {challenge}
  }),
  'account.phoneRead':phoneAction((c,{challenge,discard})=>{
    if(typeof challenge!=='string')c.fail('VALIDATION')
    const row=c.db.prepare('SELECT phone FROM telegram_phone WHERE user_id=? AND challenge=?').get(c.actor.id,challenge)
    if(!row)return {closed:true}
    if(discard||row.phone)c.db.prepare('DELETE FROM telegram_phone WHERE user_id=?').run(c.actor.id)
    return discard?{closed:true}:{phone:row.phone}
  }),
  'telegram.receive': { access: 'internal', write: true, cache: false, run: receive },
  'telegram.response': { access: 'buyer', run: response }
}

export function update(shop, local, body, available) {
  const input = readUpdate(local, body)
  // An authenticated opt-out must survive a temporarily suspended pilot.
  // Neither the reply nor the old catalog can be exposed while it is suspended.
  if (!available && !withdrawing(input)) return invalid('CHANNEL_CLOSED')
  if (!input) return invalid('VALIDATION')
  // An approved source can supply the first draft without a public catalogue.
  // receive() still checks policy and goods.ingest verifies the source in its transaction.
  if (input.post) {
    const receipt = shop.invoke(job, { action: 'telegram.receive', input, key: randomUUID() })
    return receipt.ok ? { ok: true, data: { ...silent, ...receipt.data } } : receipt
  }
  const actor = buyer(Number(input.userId.slice(3)))
  const check = available ? shop.invoke(actor, { action: 'session.get' }) : invalid('CHANNEL_CLOSED')
  if (!check.ok && !withdrawing(input)) return check
  const result = shop.invoke(job, { action: 'telegram.receive', input, key: randomUUID() })
  if (!result.ok) return result
  if (!check.ok) return check
  if (result.data.duplicate || result.data.silent || input.command === 'blocked')
    return { ok: true, data: { ...silent, ...result.data } }
  const command = result.data.stale ? 'stale' : result.data.returning?'again':result.data.changed||input.command
  const metadata = {}
  if (!local) {
    const c = shop.context(job)
    if (c.db.prepare('SELECT resume_at FROM telegram_delivery WHERE singleton=1').get().resume_at > c.now)
      return { ok: true, data: { ...silent, limited: true } }
    if (c.cloud && command === 'allow') metadata.consentGranted = !!consent(c, input.userId)?.enabled
    metadata.generation = consent(c, input.userId)?.generation ?? -1
  }
  const message = shop.invoke(actor, { action: 'telegram.response', input: { command } })
  if (!message.ok) return message
  return { ok: true, data: { duplicate: false, reply: message.data, ...metadata } }
}
