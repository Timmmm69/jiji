// Source-tree compatibility for the local 1.1 pilot. The cloud build replaces
// this module with cloud-access.js, including its strict cloud-only validator.
import { kv } from 'sdk'
import * as cloud from './cloud-access.js'

export function valid(cfg) {
  if (cfg.cloud === true) return cloud.valid(cfg)
  return cfg.cloud === undefined && cfg.taskSecret === undefined &&
    typeof cfg.secret === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(cfg.secret)
}

export async function reserve(cfg, size) {
  if (cfg.cloud === true) return cloud.reserve(cfg, size)
  const sequence = await kv.incr('shop.nonce')
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('NONCE')
  return () => 'tgcloud-' + sequence
}

export function authorize(cfg, raw) {
  if (cfg.cloud === true) return cloud.authorize(cfg, raw)
  return { Authorization: 'Bearer ' + cfg.secret }
}
