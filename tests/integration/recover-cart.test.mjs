import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createShop } from '../../server/core/index.mjs'
import { createHttp } from '../../server/core/http.mjs'
import { handle } from '../../server/telegram/index.mjs'
import { createUI } from '../../public/shared/ui.mjs'
import { basket } from '../../public/store/model.mjs'
import { components } from '../../public/store/components.mjs'
import { cart, order as showOrder } from '../../public/store/checkout.mjs'
import { client, line, reservation } from './client.mjs'

function setup(t) {
  const shop = createShop({ file: ':memory:', mode: 'demo' })
  t.after(() => shop.close())
  shop.seed()
  return shop
}

test('Web · lost receipt identifies one exact order after cancellation, scoped by buyer and CSRF', async t => {
  const shop = setup(t)
  const http = createHttp(shop)
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => http.close(resolve)))
  const origin = 'http://127.0.0.1:' + http.address().port
  const web = client(origin), other = client(origin)
  const session = await web.call('session.get')
  await other.call('session.get')
  const offer = (await web.call('catalog.search', { inStock: true })).items[0].variant
  const input = reservation(session, line(offer, 1)), key = randomUUID()
  const { order } = await web.call('order.create', input, key)
  const { id, number, status, version } = order
  const lookup = abandon => web.call('order.recover', { abandon }, key)
  assert.deepEqual(await lookup(false), { order: { id, number, status } })
  assert.deepEqual(await other.call('order.recover', {}, key), { order: null, closed: false })
  assert.equal((await web.request('order.recover', {}, key, { 'X-CSRF-Token': 'wrong' })).error.code, 'FORBIDDEN')
  const cancelKey = randomUUID()
  await web.call('order.change', { id, version, action: 'cancel', reason: 'Передумал' }, cancelKey)
  assert.equal((await web.request('order.recover', {}, cancelKey)).error.code, 'KEY_REUSED')
  await web.call('order.create', input)
  assert.deepEqual(await lookup(true), { order: { id, number, status: 'cancelled' } })
  assert.equal((await web.call('order.mine')).orders.length, 2)
  assert.equal((await web.call('catalog.cart', { ids: [offer.id] })).items[0].free, offer.free - 1)
  assert.ok(!JSON.stringify(shop.db.prepare('SELECT * FROM core_results').all()).includes(input.contact))
})

test('Mini App · channel isolation, both race outcomes, repeatable closure and policy change', async t => {
  const shop = setup(t)
  const mini = async (action, input = {}, key = randomUUID()) => (await handle({
    shop, path: '/local/telegram', body: { type: 'mini', request: { action, input, key } }
  })).body
  const session = (await mini('session.get')).data
  const offer = (await mini('catalog.search', { inStock: true })).data.items[0].variant
  const input = reservation(session, line(offer, 1))
  const late = randomUUID(), first = randomUUID()
  const check = (key, abandon = false) => mini('order.recover', { abandon }, key)
  for (const key of [late, first]) assert.deepEqual((await check(key)).data, { order: null, closed: false })
  for (const close of [true, true, false]) assert.deepEqual((await check(late, close)).data, { order: null, closed: true })
  assert.equal((await mini('order.create', input, late)).error.code, 'KEY_REUSED')
  const { id, number, status } = (await mini('order.create', input, first)).data.order
  const web = { ...session.actor, channel: 'web' }
  const request = { action: 'order.recover', input: { abandon: true }, key: first }
  assert.deepEqual(shop.invoke(web, request).data, { order: null, closed: true })
  assert.deepEqual((await check(first, true)).data, { order: { id, number, status } })
  assert.equal((await mini('order.mine')).data.orders.length, 1)
  const owner = { id: 'owner', channel: 'desk', role: 'owner' }
  const desk = (action, input) => shop.invoke(owner, { action, input, key: randomUUID() }).data
  const { published: config, revision } = desk('settings.get')
  config.categories.push({ id: 'unverified', title: 'Проверка', kind: 'unknown', active: true, fields: [] })
  const saved = desk('settings.save', { config, revision })
  desk('settings.publish', { revision: saved.revision, reason: 'Тест' })
  desk('goods.save', { product: { title: 'Закрытый образец', categoryId: 'unverified' } })
  assert.equal((await check(first)).error.code, 'CHANNEL_CLOSED')
})

async function screen(t) {
  const shop = setup(t)
  for (const name of ['localStorage','sessionStorage']) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name), values = new Map()
    const value = { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v),
      removeItem: k => values.delete(k), values }
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => { if (old) Object.defineProperty(globalThis, name, old)
      else delete globalThis[name] })
  }
  const actor = { id: 'buyer', role: 'buyer', channel: 'web' }
  const requests = []
  const ui = await createUI({ surface: 'web', transport: async req => {
    requests.push(req)
    return shop.invoke(actor, req)
  } })
  const offer = (await ui.call('catalog.search', { inStock: true })).items[0].variant
  const input = reservation(ui, line(offer, 1))
  const open = () => {
    const storage = basket('recover')
    const s = { ui, storage, ...storage.load(), draft: { contact: '' }, record: {}, area: {}, abort: new AbortController(),
      forms: {}, actions: { retry: () => { s.retried = true } }, on: () => {}, save: () => {}, live: () => !s.abort.signal.aborted,
      run: fn => fn(), one: sel => sel === '.st-footer' ? {} : null, show: html => { s.html = html },
      error: () => {}, errorText: err => err.code, go: path => { s.path = path },
      commit(lines, pending = null, key) {
        if (storage.commit(lines, pending, key)) return false
        Object.assign(s, { lines, pending })
        return true
      } }
    return Object.assign(s, components(s))
  }
  return { open, input, ui, requests, shop }
}

test('Checkout · a lost response and tab closure need no contact and never resubmit', async t => {
  const { open, input, ui, requests } = await screen(t)
  const first = open()
  first.commit(input.lines)
  await cart(first)
  const call = ui.call
  ui.call = async (...args) => {
    await call(...args)
    throw Object.assign(new Error('lost'), { code: 'UNAVAILABLE' })
  }
  await first.forms.checkout({ elements: { contact: { value: input.contact }, accept: { checked: true } },
    querySelector: () => ({}) })
  assert.ok(first.pending)
  assert.doesNotMatch(first.html, /name="contact"/)
  assert.equal(sessionStorage.values.size, 0)
  assert.ok(!localStorage.getItem(first.storage.name).includes(input.contact))
  first.abort.abort()
  ui.call = call
  const { orders: [receipt] } = await call('order.mine')
  const second = open()
  await cart(second)
  assert.equal(second.path, '#/order/' + receipt.id)
  assert.deepEqual(open().lines, [])
  assert.equal(open().pending, null)
  assert.equal(requests.filter(r => r.action === 'order.create').length, 1)
  assert.deepEqual(requests.at(-1), { action: 'order.recover', input: { abandon: false }, key: first.pending.key })
})

test('Checkout · a late lookup cannot erase a newer cart. The order screen also settles a cancelled receipt', async t => {
  const { open, ui, input } = await screen(t)
  const pending = { key: randomUUID(), termsVersion: input.termsVersion }
  open().commit(input.lines, pending)
  const { order } = await ui.call('order.create', input, pending.key)
  await ui.call('order.change', { id: order.id, version: order.version, action: 'cancel', reason: 'Отмена' })
  const delayed = open(), details = open()
  details.id = order.id
  await showOrder(details)
  assert.equal(open().pending, null)
  assert.match(details.html, /Отменена/)
  const next = [{ ...input.lines[0], qty: 2 }]
  open().commit(next)
  await cart(delayed)
  assert.deepEqual(open().lines, next)
  assert.equal(delayed.path, undefined)
})

test('Checkout · no receipt leaves the attempt locked until an explicit return, retaining the lines', async t => {
  const { open, input, requests } = await screen(t)
  const s = open()
  s.commit(input.lines, { key: randomUUID(), termsVersion: input.termsVersion })
  await cart(s)
  assert.match(s.html, /Вернуться в корзину/)
  assert.ok(open().pending)
  await s.actions.backToCart()
  assert.equal(s.retried, true)
  assert.equal(open().pending, null)
  assert.deepEqual(open().lines, input.lines)
  assert.equal(requests.some(r => r.action === 'order.create'), false)
})

test('Checkout · withdrawing the product denies the receipt without locking the basket', async t => {
  const { open, input, ui, shop } = await screen(t)
  const key = randomUUID(), s = open()
  s.commit(input.lines, { key, termsVersion: input.termsVersion })
  await ui.call('order.create', input, key)
  const { variantId: id, version } = input.lines[0]
  const owner = { id: 'owner', channel: 'desk', role: 'owner' }
  assert.ok(shop.invoke(owner, { action: 'goods.publish', input: { id, version, published: false }, key: randomUUID() }).ok)
  await assert.rejects(ui.call('order.recover', {}, key), { code: 'NOT_FOUND', details: { closed: true } })
  await cart(s)
  assert.equal(open().pending, null)
  assert.deepEqual(open().lines, [])
  assert.equal(s.path, undefined)
})
