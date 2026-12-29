import { kv } from 'sdk'
import { cloudHeaders } from './cloud-sign.js'

const day = 86400000
const secret = s => typeof s === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(s)

export function valid(cfg) {
  return cfg.cloud === true && secret(cfg.secret) && secret(cfg.taskSecret) && cfg.secret !== cfg.taskSecret &&
    (cfg.dailyLimit === undefined ||
      (Number.isSafeInteger(cfg.dailyLimit) && cfg.dailyLimit >= 0 && cfg.dailyLimit <= 50000))
}

// One atomic allocation supplies both the daily budget and unique nonces.
// Allocate next + finish + one lost-ack retry BEFORE taking a delivery lease.
// Unused slots expire. No race at the cap can consume a sender's receipt.
export async function reserve(cfg, size = 1) {
  const date = Math.floor(Date.now() / day)
  const n = await kv.incr('shop.day.' + date, size, { ttl: 172800 })
  if (!Number.isSafeInteger(n) || n < size) throw new Error('NONCE')
  if (n > (cfg.dailyLimit ?? 10000)) {
    throw Object.assign(new Error('DAILY_LIMIT'), { type: 'RATE_LIMITED',
      parameters: { retry_after: Math.max(1, Math.ceil(((date + 1) * day - Date.now()) / 1000)) } })
  }
  let used = n - size
  return () => {
    if (used >= n) throw new Error('NONCE')
    return 'tgcloud-' + date + '-' + ++used
  }
}

export { cloudHeaders as authorize }
