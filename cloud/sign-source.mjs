// Source of telegram/tgcloud/lib/cloud-sign.js. No DOM, SDK or Node globals required.
import { hmac } from '@noble/hashes/hmac'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'

function utf8(value) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value)
  const escaped = encodeURIComponent(value)
  const bytes = []
  for (let i = 0; i < escaped.length; i++) {
    if (escaped[i] === '%') {
      bytes.push(Number.parseInt(escaped.slice(i + 1, i + 3), 16))
      i += 2
    } else bytes.push(escaped.charCodeAt(i))
  }
  return new Uint8Array(bytes)
}

export function cloudHeaders(config, raw) {
  const key = JSON.parse(raw).type === 'task' ? config.taskSecret : config.secret
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(key)) throw Error('KEY')
  const message = 'shop-v1\nPOST\n' + config.url + '\n' + raw
  return { 'X-Shop-Signature': bytesToHex(hmac(sha256, utf8(key), utf8(message))) }
}
