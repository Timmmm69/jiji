import { enqueue } from './events.mjs'
import { update, botActions } from './bot.mjs'
import { deliveryActions, inbox, pump } from './delivery.mjs'
import { job, buyer, demoId, isObject, open, validUser } from './policy.mjs'
import { randomUUID, timingSafeEqual } from 'node:crypto'

export { schema, migrations } from './schema.mjs'
export { enqueue, pump }
export const services = { enqueue }

const allowed = new Set(['session.get', 'catalog.search', 'catalog.alternatives', 'catalog.item', 'catalog.cart', 'saved.list',
  'account.status','account.settings','account.preferences','account.complements','account.share','account.invite','account.accept','account.wallet','account.redeem','account.step',
  'order.recipient','order.profile','order.saveProfile','order.clearProfile','account.phoneBegin','account.phoneRead',
  'saved.save', 'saved.favorite', 'saved.update', 'saved.delete', 'order.mine', 'order.get', 'order.change', 'order.create', 'order.recover'])
const failure = code => ({ ok: false, error: { code, details: {} } })
function reply(body) {
  const codes = { VALIDATION: 400, UNAUTHORIZED: 401, FORBIDDEN: 403, CHANNEL_CLOSED: 403, NOT_FOUND: 404,
    INTERNAL: 500, UNAVAILABLE: 503, RATE_LIMIT: 429 }
  return { status: body.ok ? 200 : codes[body.error.code] ?? 409, body }
}

function reserveNonce(c, { nonce, ts, installId, botId }) {
  if (installId !== c.installId || !Number.isSafeInteger(ts) || Math.abs(c.now - ts) > 60000
      || typeof nonce !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(nonce)) c.fail('UNAUTHORIZED')
  const binding = c.db.prepare('SELECT bot_id FROM telegram_delivery WHERE singleton=1').get()
  if (binding.bot_id && binding.bot_id !== botId) c.fail('UNAUTHORIZED')
  if (!binding.bot_id) c.db.prepare('UPDATE telegram_delivery SET bot_id=? WHERE singleton=1').run(botId)
  if (!c.cloud) c.db.prepare('DELETE FROM telegram_nonce WHERE expires < ?').run(c.now)
  if (!c.db.prepare('INSERT OR IGNORE INTO telegram_nonce VALUES(?,?)').run(nonce, ts + 60000).changes)
    c.fail('UNAUTHORIZED')
  return { ok: true }
}

function authenticated(c, headers, body, env) {
  if (c.mode !== 'pilot' || env.SHOP_TG_BRIDGE !== '1' || !/^[1-9]\d{0,15}$/.test(env.SHOP_TG_BOT_ID)
      || body.botId !== env.SHOP_TG_BOT_ID || typeof env.SHOP_TG_SECRET !== 'string'
      || !/^[a-zA-Z0-9_-]{32,128}$/.test(env.SHOP_TG_SECRET)
      || typeof headers.authorization !== 'string') return false
  const expected = Buffer.from('Bearer ' + env.SHOP_TG_SECRET)
  const header = Buffer.from(headers.authorization)
  return expected.length === header.length && timingSafeEqual(header, expected)
}

export function mini(shop, id, request) {
  if (!validUser(id)) return failure('UNAUTHORIZED')
  if (!isObject(request) || !allowed.has(request.action)
      || (request.action === 'order.change' && !['cancel','acceptOffer','declineOffer','reduce','recipient','returnRequest'].includes(request.input?.action))) return failure('FORBIDDEN')
  const { action, input = {}, key } = request
  const result = shop.invoke(buyer(id, 'mini'), { action, input, key })
  if (action !== 'session.get' || !result.ok) return result
  const { actor, config, mode, installId } = result.data
  return { ok: true, data: { actor, config, mode, installId } }
}

export const actions = {
  ...botActions, ...deliveryActions,
  'telegram.nonce': { access: 'internal', write: true, cache: false, run: reserveNonce }
}

export async function handle({ shop, path, headers = {}, body }, env = process.env) {
  if (!isObject(body)) return reply(failure('VALIDATION'))
  const c = shop.context(job)
  const local = path === '/local/telegram'
  if (local) {
    if (c.mode !== 'demo') return reply(failure('CHANNEL_CLOSED'))
  } else {
    if (path !== '/bridge' || !authenticated(c, headers, body, env)) return reply(failure('UNAUTHORIZED'))
    const { nonce, ts, installId, botId } = body
    const check = shop.invoke(job, { action: 'telegram.nonce', input: { nonce, ts, installId, botId }, key: randomUUID() })
    if (!check.ok) return reply(check)
    if (body.type === 'replyFailure') {
      const { updateId, userId, generation, code, retryAfter } = body
      return reply(shop.invoke(job, { action: 'telegram.replyFailure',
        input: { botId, updateId, userId, generation, code, retryAfter }, key: randomUUID() }))
    }
  }
  // An approved source may provide the first draft. Keep the buyer surface neutral
  // until the owner publishes at least one permitted offer.
  const post = body.type === 'update' && (body.update?.channel_post || body.update?.edited_channel_post)
  const available = post ? open(c) : c.channelOpen()
  if (body.type === 'update') return reply(update(shop, local, body, available))
  if (!available) return reply(failure('CHANNEL_CLOSED'))
  if (body.type === 'mini') return reply(mini(shop, local ? demoId : body.userId, body.request))
  if (local && body.type === 'inbox') {
    await pump(shop)
    return reply(inbox(shop))
  }
  return reply(failure('VALIDATION'))
}
