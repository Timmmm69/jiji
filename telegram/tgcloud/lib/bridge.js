import { kv, fetch } from 'sdk'
import { authorize, reserve, valid } from './access.js'

// Only server-side code can read this key. Never recover settings from input,
// initData, start parameters or a cached response after a failed consistent read.
export async function configuration() {
  const cfg = await kv.get('shop.bridge', { consistent: true })
  if (!cfg || typeof cfg.url !== 'string' ||
      !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\/bridge$/.test(cfg.url) ||
      !valid(cfg) ||
      typeof cfg.installId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(cfg.installId) ||
      typeof cfg.botId !== 'string' || !/^[1-9]\d{0,15}$/.test(cfg.botId) ||
      typeof cfg.botUsername !== 'string' || !/^[a-z][a-z0-9_]{1,28}bot$/i.test(cfg.botUsername)) {
    return null
  }
  return cfg
}

function within(value, limit) {
  if (value.length > limit) return false
  if (value.length * 3 <= limit) return true
  return encodeURIComponent(value).replace(/%[\da-f]{2}/gi, '.').length <= limit
}

export async function post(cfg, payload, allocation) {
  const nonce = allocation ?? await reserve(cfg)
  const { installId, botId } = cfg
  const body = JSON.stringify({ ...payload, installId, botId, ts: Date.now(), nonce: nonce() })
  if (!within(body, 131072)) return { ok: false, error: { code: 'VALIDATION' } }
  const response = await fetch(cfg.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...await authorize(cfg, body) },
    redirect: 'error',
    body
  })
  const limit = payload.type === 'task' ? 32768 : 2097152
  if (response.url !== cfg.url || !Number.isInteger(response.status) || response.status < 200 ||
      (response.status >= 300 && response.status < 400) ||
      Number(response.headers?.get?.('content-length')) > limit) {
    throw Object.assign(new Error('BRIDGE'), { type: 'INVALID_BRIDGE' })
  }
  if (response.status >= 500) throw new Error('BRIDGE')
  const result = await response.json()
  if (!within(JSON.stringify(result), limit)) throw new Error('BRIDGE')
  if (response.ok && result?.ok === true && Object.hasOwn(result, 'data')) return { ok: true, data: result.data }
  if (result?.ok === false && typeof result.error?.code === 'string') {
    const { code, details } = result.error
    return { ok: false, error: { code, details } }
  }
  throw new Error('BRIDGE')
}
