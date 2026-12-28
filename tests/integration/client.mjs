import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// Deliberately use the HTTP boundary. The test client never constructs an actor.
export function client(origin, desk = false) {
  const endpoint = origin + (desk ? '/admin/api' : '/api')
  const cookies = new Map()
  let csrf
  async function request(action, input = {}, key = randomUUID(), override = {}) {
    const headers = {
      'Content-Type': 'application/json', Origin: origin,
      Cookie: [...cookies.values()].join('; '),
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...override
    }
    const response = await fetch(endpoint, {
      method: 'POST', headers, body: JSON.stringify({ action, input, key }),
      redirect: 'error', signal: AbortSignal.timeout(20_000)
    })
    for (const value of response.headers.getSetCookie()) {
      const [pair] = value.split(';')
      cookies.set(pair.split('=')[0], pair)
    }
    const json = await response.json()
    assert.equal(json.ok, response.ok, action + ' HTTP ' + response.status)
    if (action === 'session.get' && json.ok) csrf = json.data.csrf
    return json
  }
  async function call(action, input, key) {
    const { ok, data, error } = await request(action, input, key)
    assert.ok(ok, action + ' ' + JSON.stringify(error))
    return data
  }
  async function login(password, login = 'owner') {
    await call('session.get')
    await call('auth.login', { login, password })
    return call('session.get')
  }
  return { call, request, login }
}

export const line = (p, qty) => ({ variantId: p.id, price: p.price, version: p.version, qty })
export const reservation = (session, ...lines) => ({
  lines, termsVersion: session.config.version, contact: '+1 202 555 0138'
})
