import * as sdk from 'sdk'
import { configuration, post } from './bridge.js'
import { reserve } from './access.js'
import { message } from './buttons.js'

const { api, kv, tasks } = sdk

const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)
const validTime = n => Number.isSafeInteger(n) && n > 0
const failed = () => { throw new Error('TASK_UNAVAILABLE') }

// The hosted JS runtime may not expose atob or Node's Buffer. Accept only
// the shop's bounded JPEG thumbnail, never a URL, a file ID or remote options.
function preview(job) {
  const {thumb,route,text}=job
  if (route!=='#/saved' || text.length>1024 || typeof thumb!=='string' || thumb.length>4500 ||
      typeof sdk.InputFile!=='function' || typeof api.sendPhoto!=='function') return
  const match=/^data:image\/jpeg;base64,(\/9j\/[A-Za-z0-9+/]+)(={0,2})$/.exec(thumb)
  if (!match || (match[1].length+match[2].length)%4) return
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const bytes=new Uint8Array(Math.floor(match[1].length*6/8))
  let bits=0,value=0,offset=0
  for (const char of match[1]) {
    value=(value<<6)|alphabet.indexOf(char)
    bits+=6
    if (bits>=8) {
      bits-=8
      bytes[offset++]=(value>>>bits)&255
    }
  }
  if (bytes.length<60 || bytes[bytes.length-2]!==255 || bytes[bytes.length-1]!==217 ||
      (value&((1<<bits)-1))!==0) return
  try { return new sdk.InputFile(bytes,'preview.jpg',{type:'image/jpeg'}) }
  catch { return }
}

// The SDK resolves to the Message itself, and throws BotApiError for a refusal.
// Neither a missing receipt nor an ambiguous server error permits a resubmit.
async function send(job, cfg, deadline) {
  const { chatId, text, label, route, validUntil } = job
  if (!Number.isSafeInteger(chatId) || chatId <= 0 || chatId >= 2 ** 52 ||
      !validTime(validUntil) || typeof route !== 'string' ||
      !/^#\/(?:saved|order\/[\w-]{1,128})$/.test(route)) return { outcome: 'failed' }
  try {
    const hold = await kv.get('shop.hold.' + chatId, { consistent: true })
    if (hold !== null && hold !== false) return { outcome: 'blocked' }
  } catch { return { outcome: 'failed' } }
  const controls=Array.isArray(job.buttons)?job.buttons.filter(Array.isArray).map(row=>row.filter(b=>/^hunt:[pd]:[a-f0-9-]{36}:\d+$/.test(b?.data))):[]
  const msg = message(chatId, { text, buttons: [[{ text: label, route }],...controls] }, cfg.botUsername)
  if (!msg?.reply_markup) return { outcome: 'failed' }
  const photo=preview(job)
  if (Date.now() >= Math.min(validUntil, deadline)) return { outcome: 'failed' }
  try {
    // Decide the method before sending. Never retry an ambiguous photo as text.
    const result = photo
      ? await api.sendPhoto({chat_id:chatId,caption:text,photo,reply_markup:msg.reply_markup})
      : await api.sendMessage(msg)
    return { outcome: validTime(result?.message_id) && result.chat?.id === chatId ? 'sent' : 'unknown' }
  } catch (error) {
    const code = error?.code
    if (code === 403) return { outcome: 'blocked' }
    if (code === 429) {
      const seconds = error.parameters?.retry_after
      return { outcome: 'limited', retryAfter: validTime(seconds) ? Math.min(seconds, 2147483647) : 60 }
    }
    if (Number.isInteger(code) && code >= 400 && code < 500 && code !== 408) return { outcome: 'failed' }
    return { outcome: 'unknown' }
  }
}

async function command(cfg, body, allocation) {
  const result = await post(cfg, body, allocation)
  if (result.ok && result.data && typeof result.data === 'object') return result.data
  if (result.error?.code === 'RATE_LIMIT') throw Object.assign(new Error(), { type: 'RATE_LIMITED' })
  failed()
}

async function receipt(cfg, body, allocation, deadline) {
  try {
    return await command(cfg, body, allocation)
  } catch (error) {
    if (error?.type || Date.now() >= deadline) throw error
    // Same logical finish (including ticket and step), fresh transport nonce.
    return command(cfg, body, allocation)
  }
}

// All decisions about scheduling live here. At most four slices per UTC
// minute. A slice starts with bounded overdue work and leases one recipient
// at a time. The queue and current consent stay in the shop, never in input.
export async function run(time, part) {
  const startedAt = time * 1000
  const now = Date.now()
  if (!validTime(time) || time % 60 || startedAt > now || now - startedAt >= 105000) return
  const deadline = Math.min(now + 12000, startedAt + 115000)
  try {
    const cfg = await configuration()
    if (cfg?.cloud !== true) return
    const runId = 'minute-' + time
    if (await kv.add('shop.once.' + runId + '.' + part, 1, { ttl: 180 }) !== true) return
    if (Date.now() >= deadline) return
    let step = part * 8
    const base = { type: 'task', startedAt, runId }
    const tick = await command(cfg, { ...base, action: 'tick', step: step++ })
    if (typeof tick.more !== 'boolean' || typeof tick.delivery !== 'boolean') failed()
    let pending = tick.delivery, delay = 2
    for (let index = 0; pending && index < 3 && Date.now() + 2000 < deadline; index++) {
      const allocation = await reserve(cfg, 3)
      if (Date.now() + 2000 >= deadline) break
      const job = await command(cfg, { ...base, action: 'next', step: step++ }, allocation)
      pending = job.more === true
      if (job.id === undefined && job.ticket === undefined) continue
      if (!validId(job.id) || !validId(job.ticket)) failed()
      const status = await send(job, cfg, deadline)
      if (status.outcome === 'limited') status.retry = Number.isInteger(job.attempt) && job.attempt < 4
      const result = await receipt(cfg, { ...base, action: 'finish', step: step++,
        id: job.id, ticket: job.ticket, ...status }, allocation, deadline)
      if (result.stale || typeof result.state !== 'string') break
      if (status.outcome === 'limited') {
        // The shop also records a global pause. A long delay is picked up
        // by a future minute, including after a skipped tick or redeploy.
        pending = result.state === 'pending' && status.retryAfter < 60
        if (!tick.more) delay = status.retryAfter
        break
      }
    }
    if (part < 3 && (tick.more || pending) && Date.now() + delay * 1000 < startedAt + 105000) {
      await tasks.enqueue('continueShop', { v: 1, time, part: part + 1 }, { delay })
    }
  } catch (error) {
    if (error?.type === 'RATE_LIMITED') throw new Error('TASK_RATE_LIMITED')
    if (error?.type === 'LIMIT_EXCEEDED') throw new Error('TASK_LIMIT_EXCEEDED')
    failed()
  }
}
