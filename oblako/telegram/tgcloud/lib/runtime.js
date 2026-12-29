import { api, kv } from 'sdk'
import { configuration, post } from './bridge.js'
import { message } from './buttons.js'

const positive = id => Number.isSafeInteger(id) && id > 0
const failure = code => ({ ok: false, error: { code } })
const buyerActions = new Set([
  'session.get', 'catalog.search', 'catalog.item', 'catalog.cart', 'catalog.alternatives',
  'saved.list', 'saved.favorite', 'saved.save', 'saved.update', 'saved.delete',
  'account.status','account.settings','account.preferences','account.complements','account.share','account.invite','account.accept','account.wallet','account.redeem','account.step',
  'account.phoneBegin','account.phoneRead','order.recipient','order.profile','order.saveProfile','order.clearProfile',
  'order.create', 'order.get', 'order.mine', 'order.change', 'order.recover'
])

export async function mini(input, initData) {
  const userId = initData?.user?.id
  const raw = initData?.auth_date
  const auth = typeof raw === 'string' && /^[1-9][0-9]{9}$/.test(raw) ? Number(raw) : raw
  const now = Math.floor(Date.now() / 1000)
  if (!positive(userId) || userId >= 2 ** 52 || initData.user.is_bot || !positive(auth) || auth > now + 60 || now - auth > 3600) {
    return failure('UNAUTHORIZED')
  }
  const { action, input: args = {}, key } = input ?? {}
  if (!buyerActions.has(action) || (action === 'order.change' &&
      !['cancel','acceptOffer','declineOffer','reduce','recipient','returnRequest'].includes(args?.action))) {
    return failure('FORBIDDEN')
  }
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
      (key !== undefined && typeof key !== 'string')) return failure('VALIDATION')
  try {
    const cfg = await configuration()
    if (!cfg) return failure('CHANNEL_CLOSED')
    return await post(cfg, { type: 'mini', userId, request: { action, input: args, key } })
  } catch (error) {
    if (error?.type === 'RATE_LIMITED') {
      const seconds = error.parameters?.retry_after
      const result = failure('RATE_LIMIT')
      if (positive(seconds)) result.error.details = { retryAfter: seconds }
      return result
    }
    return failure('UNAVAILABLE')
  }
}

function project(kind, payload) {
  const source = kind === 'callback_query' ? payload?.message : payload
  const chatId = source?.chat?.id
  if (!Number.isSafeInteger(chatId) || !chatId) return null
  if (kind === 'channel_post' || kind === 'edited_channel_post') {
    if (chatId > 0 || source.chat.type !== 'channel' || !positive(source.message_id)) return null
    const { message_id, date, edit_date, text, caption, media_group_id, photo } = source
    if (kind === 'channel_post' && !photo?.length && !(text ?? caption ?? '').trim()) return null
    return {
      chat: { id: chatId, type: 'channel' }, message_id, date, edit_date, text, caption, media_group_id,
      photo: photo?.length ? [{ id: 'photo-' + message_id }] : undefined
    }
  }
  if (chatId < 0 || source.chat.type !== 'private') return null
  const chat = { id: chatId, type: 'private' }
  if (kind === 'my_chat_member') {
    const member = payload.new_chat_member
    if (!['kicked', 'left'].includes(member?.status) || (payload.from && payload.from.id !== chatId)
        || (member.user && member.user.is_bot !== true)) return null
    return { chat, new_chat_member: { status: member.status } }
  }
  if (payload.from?.id !== chatId || payload.from.is_bot !== false || !positive(source.message_id)) return null
  const from = { id: chatId, is_bot: false }
  if (kind === 'callback_query') {
    const { id, data } = payload
    if (!id || typeof id !== 'string' || typeof data !== 'string') return null
    return { id, from, data, message: { chat, message_id: source.message_id } }
  }
  if(kind==='message'&&source.contact?.user_id===chatId&&/^\+?[0-9]{9,15}$/.test(source.contact.phone_number)){
    return {chat,from,date:source.date,message_id:source.message_id,
      contact:{user_id:chatId,phone_number:source.contact.phone_number}}
  }
  if (kind === 'message' && typeof source.text === 'string') {
    // Personal messages and /start parameters are not part of the command protocol.
    const text = /^\/[a-z]{1,32}(?=(?:@[a-z0-9_]+)?(?:\s|$))/i.exec(source.text)?.[0] ?? '/unknown'
    return { chat, from, message_id: source.message_id, date: source.date, text }
  }
  return null
}

async function acknowledge(id, text) {
  const ack = { callback_query_id: id }
  if (typeof text === 'string' && text.length <= 200) ack.text = text
  try { await api.answerCallbackQuery(ack) } catch { /* expired buttons need no retry */ }
}

// Retrying an authenticated receipt is safe: Cloudflare records the original
// update_id or failure once. Never put the SDK send inside this retry.
async function record(cfg, body) {
  try {
    return await post(cfg, body)
  } catch (error) {
    if (cfg.cloud !== true || error?.type) throw error
    return post(cfg, body)
  }
}

export async function receive(kind, payload, updateId) {
  const callback = kind === 'callback_query' && typeof payload?.id === 'string' && payload.id
  let ack
  try {
    const event = project(kind, payload)
    if (!event || !Number.isSafeInteger(updateId) || updateId < 0) return
    const cfg = await configuration()
    if (!cfg) return
    if (kind === 'my_chat_member' && payload.new_chat_member.user &&
        String(payload.new_chat_member.user.id) !== cfg.botId) return
    if (kind === 'message') {
      const target = /^\/[a-z]+@([a-z0-9_]+)/i.exec(payload.text)?.[1]
      if (target && target.toLowerCase() !== cfg.botUsername.toLowerCase()) return
    }
    const update = { update_id: updateId, [kind]: event }
    const body = { type: 'update', update }
    if (event.chat?.type === 'channel') {
      const generation = cfg.sources?.[event.chat.id]
      if (!positive(generation)) return
      body.generation = generation
    }
    // A rejected /stop must also hold an earlier pending notification when
    // the daily allowance resets. Clear only the exact marker observed here.
    const withdrawing = kind === 'my_chat_member' || event.data === 'stop' || event.text?.toLowerCase() === '/stop'
    const allowing = kind === 'callback_query' && event.data.startsWith('allow:')
    const hold = 'shop.hold.' + (event.from?.id ?? event.chat?.id)
    let marker
    if (cfg.cloud === true && withdrawing) {
      marker = 'update-' + updateId
      try { await kv.set(hold, marker) } catch { marker = null } // still try the authoritative receipt
    } else if (cfg.cloud === true && allowing) {
      marker = await kv.get(hold, { consistent: true })
    }
    const result = await record(cfg, body)
    if (!result.ok) {
      if (result.error.code === 'RATE_LIMIT') throw Object.assign(new Error(), { type: 'RATE_LIMITED' })
      if (result.error.code === 'UNAVAILABLE') throw new Error()
      return
    }
    const data = result.data
    if (marker && !data?.duplicate && (withdrawing || (allowing && data?.consentGranted === true))) {
      await kv.compareAndSwap(hold, marker, false, { ttl: 3600 })
    }
    if (data?.duplicate || !event.from) return
    if (callback) ack = acknowledge(callback, data?.answer)
    const reply = message(event.from.id, data?.reply, cfg.botUsername)
    if (reply) {
      try {
        await api.sendMessage(reply)
      } catch (error) {
        if ([403, 429].includes(error?.code) && Number.isSafeInteger(data.generation)) {
          await record(cfg, { type: 'replyFailure', updateId, userId: event.from.id,
            generation: data.generation, code: error.code, retryAfter: error.parameters?.retry_after })
        }
        throw error
      }
    }
  } catch (error) {
    // Don't leak bridge headers, the update, or Telegram's error description into logs.
    if (error?.type === 'LIMIT_EXCEEDED') throw new Error('UPDATE_LIMIT_EXCEEDED')
    if (error?.type === 'RATE_LIMITED' || error?.code === 429) throw new Error('UPDATE_RATE_LIMITED')
    throw new Error('UPDATE_UNAVAILABLE')
  } finally {
    if (callback) await (ack ?? acknowledge(callback))
  }
}
