import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createShop } from '../../server/core/index.mjs'
import * as trade from '../../server/trade/index.mjs'
import * as store from '../../server/store/index.mjs'

const first = { role: 'buyer', channel: 'mini', id: 'tg:111' }
const second = { role: 'buyer', channel: 'web', id: 'other' }
const owner = { role: 'owner', channel: 'desk', id: 'owner' }
const period = { from: '2026-01-01T00:00:00Z', to: '2027-01-01T00:00:00Z' }

function setup(t, mode = 'demo') {
  const events = []
  const products = ['A', 'B', 'C'].map(id => ({
    id, seriesId: 'notes', title: 'Орбита', label: id, brand: 'Лист', kind: 'safe',
    attrs: { color: id }, categoryId: 'paper', description: '', price: 300, version: 1,
    published: true, variantCover: null, seriesCover: null
  }))
  const goods = {
    schema: '', services: {
      all: () => products,
      get: (c, id) => products.find(product => product.id === id) ?? null,
      channelSafe: () => products.every(product => product.kind === 'safe')
    },
    actions: {
      'fixture.receive': { access: 'receive', write: true, run(c, { variantId, qty }) {
        return c.s.trade.receive(c, { variantId, qty, amount: 100 * qty, row: 1, receiptId: c.id() })
      } }
    }
  }
  const telegram = { schema: '', actions: {}, services: { enqueue: (c, event) => events.push(event) } }
  const shop = createShop({ file: ':memory:', mode, now: () => Date.parse('2026-03-03T11:00:00Z'),
    modules: { trade, store, goods, telegram } })
  t.after(() => shop.close())
  function invoke(actor, action, input = {}, key = randomUUID()) {
    return shop.invoke(actor, { action, input, key })
  }
  function run(...args) {
    const result = invoke(...args)
    assert.equal(result.ok, true, args[1] + ' ' + JSON.stringify(result.error))
    return result.data
  }
  return {
    shop, invoke, run, events, products,
    save: (actor, query, options) => run(actor, 'saved.save', { query, ...options }).search,
    list: (actor = first) => run(actor, 'saved.list'),
    receive: (variantId = 'A', qty = 1) => run(owner, 'fixture.receive', { variantId, qty }),
    report: () => run(owner, 'report.demand', period),
    current: event => store.eventCurrent(shop.context(owner), event)
  }
}

test('equivalent searches reuse the original opt-in and remain independent of favorites', t => {
  const { save, run, invoke, list, products } = setup(t)
  run(first, 'saved.favorite', { variantId: 'A', active: true })
  run(first, 'saved.favorite', { variantId: 'A', active: true })
  const original = save(first, { attrs: { color: ['A', 'B'] }, limit: 20, inStock: false })
  const repeat = run(first, 'saved.save', {
    query: { attrs: { color: ['b', 'A', 'b'] }, offset: 40, sort: 'desc' }, notify: true
  })
  assert.deepEqual(repeat, { existing: true, search: original })
  assert.deepEqual(Object.keys(original), ['id'])
  assert.equal(list().searches[0].notify, false)
  assert.equal(list().searches[0].count, 0)
  assert.equal(list().favorites.length, 1)
  assert.equal(list().searches.length, 1)
  assert.deepEqual(list(second), { searches: [], arrivals: [], favorites: [] })
  const id = original.id
  for (const action of ['saved.delete', 'saved.update', 'saved.save']) {
    assert.equal(invoke(second, action, { id, ...({
      'saved.update': { paused: true }, 'saved.save': { query: { q: 'test' } }
    }[action]) }).error.code, 'NOT_FOUND')
  }
  const edited = save(first, { variantId: 'B' }, { id })
  assert.equal(edited.id, id)
  assert.equal(list().searches[0].variant.label, 'B')
  products[1].published = false
  assert.equal(list().searches.length, 0)
  assert.equal(invoke(first, 'saved.favorite', { variantId: 'B', active: true }).error.code, 'NOT_FOUND')
  assert.equal(invoke(second, 'saved.save', { query: { variantId: 'B' } }).error.code, 'NOT_FOUND')
  products[1].published = true
  run(first, 'saved.delete', { id })
  assert.equal(list().favorites.length, 1)
  run(first, 'saved.favorite', { variantId: 'A', active: false })
  assert.equal(list().favorites.length, 0)
})

test('explicit and implicit units share a subscription and keep its original consent', t => {
  const { shop } = setup(t)
  const c = shop.context(first)
  const field = c.config.categories.find(cat => cat.id === 'tools').fields.find(f => f.id === 'size')
  field.unit = 'мм'
  const save = (size, notify) => store.actions['saved.save'].run(c, {
    query: { categoryId: 'tools', attrs: { size: [size] } }, notify
  })
  const original = save('0,40', false)
  assert.deepEqual(save('0.4 mm', true), { existing: true, search: original.search })
  assert.equal(save('0.41 мм', false).existing, false)
  // The owner can change the unit without rewriting existing criteria.
  field.unit = 'см'
  assert.deepEqual(save('0.4 см', true), { existing: true, search: original.search })
  assert.equal(save('0.4 мм', false).existing, false)
  const list = store.actions['saved.list'].run(c)
  assert.equal(list.searches.length, 3)
  assert.ok(list.searches.every(s => !s.notify))
})

test('a single delivery per arrival, strict consent and live visibility at delivery', t => {
  const { save, run, list, receive, events, current, products, shop } = setup(t)
  const interest = save(first, { categoryId: 'paper' })
  const exact = save(first, { variantId: 'A' }, { notify: true })
  receive()
  receive()
  assert.equal(events.length, 1)
  const [event] = events
  assert.equal(current(event), true)
  assert.equal(current({ ...event, userId: second.id }), false)
  assert.equal(current({ ...event, entityId: 'B' }), false)
  assert.equal(store.eventCurrent(shop.context(second), event), false)
  const { arrivals } = list()
  assert.equal(arrivals.length, 1)
  assert.equal(arrivals[0].kind, 'restock')
  assert.equal(arrivals[0].variant.free, 2)
  assert.deepEqual(arrivals[0].searches.sort(), [interest.id, exact.id].sort())
  assert.deepEqual(list(second).arrivals, [])
  products[0].published = false
  assert.equal(current(event), false)
  assert.deepEqual(list().arrivals, [])
  products[0].published = true
  products[1].kind = 'unknown'
  assert.equal(current(event), false)
  products[1].kind = 'safe'
  run(first, 'saved.update', { id: exact.id, notify: false })
  run(first, 'saved.update', { id: exact.id, notify: true })
  assert.equal(current(event), false)
  run(first, 'saved.update', { id: exact.id, paused: true })
  assert.deepEqual(list().arrivals[0].searches, [interest.id])
  run(first, 'saved.update', { id: exact.id, paused: false })
  run(owner, 'stock.adjust', { variantId: 'A', action: 'count', qty: 0, reason: 'Пересчёт' })
  assert.deepEqual(list().arrivals, [])
  receive()
  assert.equal(events.length, 2)
  assert.equal(current(events[1]), true)
  run(owner, 'stock.adjust', { variantId: 'A', action: 'count', qty: 0, reason: 'Пересчёт' })
  assert.equal(current(events[1]), false)
  receive()
  assert.equal(current(events[1]), false)
  assert.equal(current(events[2]), true)
  run(first, 'saved.delete', { id: exact.id })
  assert.equal(current(events[2]), false)
  assert.deepEqual(list().arrivals[0].searches, [interest.id])
  run(first, 'saved.delete', { id: interest.id })
  assert.equal(shop.db.prepare('SELECT COUNT(*) AS n FROM store_matches').get().n, 0)
})

test('publication is idempotent, ignores paused searches and honors a changed budget', t => {
  const { save, run, list, receive, events, current, products, shop } = setup(t)
  const search = save(first, { max: 300 }, { notify: true })
  const other = save(first, { categoryId: 'paper' }, { notify: true })
  run(first, 'saved.update', { id: other.id, paused: true })
  products[0].published = false
  receive()
  products[0].published = true
  for (let i = 0; i < 2; i++) store.arrive(shop.context(owner), 'A', 'new', 'first-publication')
  assert.equal(events.length, 1)
  assert.equal(list().arrivals[0].kind, 'new')
  assert.deepEqual(list().arrivals[0].searches, [search.id])
  assert.equal(current(events[0]), true)
  products[0].price++
  assert.equal(current(events[0]), false)
  assert.deepEqual(list().arrivals, [])
  products[0].price--
  save(first, { max: 500 }, { id: search.id })
  assert.equal(current(events[0]), false)
})

test('demand allocates free stock before grouping, without reservations or duplicate people', t => {
  const { save, run, receive, report } = setup(t)
  for (let i = 0; i < 10; i++) save(first, { attrs: { color: ['A', 'B'] } })
  save(first, { q: 'Орбита', attrs: { color: ['B', 'A'] } })
  const exact = save(second, { variantId: 'A' })
  receive()
  const result = report()
  assert.equal(result.people, 2)
  assert.equal(result.unmet, 1)
  assert.equal(result.items.find(item => item.variantId === 'A').waiting, 1)
  receive('B')
  assert.equal(report().unmet, 0)
  assert.deepEqual(report().items.map(item => item.free), [1, 1, 0])
  run(first, 'saved.favorite', { variantId: 'C', active: true })
  run(second, 'saved.update', { id: exact.id, paused: true })
  assert.equal(report().people, 1)
  assert.equal(report().items.reduce((sum, item) => sum + item.sold, 0), 0)
})

test('independent interests retain their own shortage without counting a buyer twice', t => {
  const { save, report, receive, run } = setup(t)
  save(first, { attrs: { color: ['A', 'B'] } })
  save(first, { variantId: 'A' })
  const exact = save(first, { variantId: 'B' })
  save(second, { variantId: 'A' })
  receive('A', 2)
  const result = report()
  assert.equal(result.people, 2)
  assert.equal(result.unmet, 1)
  assert.deepEqual(result.items.map(i => [i.waiting, i.unmet]), [[2,0],[1,1],[0,0]])
  run(first, 'saved.update', { id: exact.id, paused: true })
  assert.equal(report().unmet, 0)
  run(first, 'saved.update', { id: exact.id, paused: false })
  receive('B')
  assert.equal(report().unmet, 0)
})

test('overlapping flexible interests retain alternatives without taking two units', t => {
  const { save, report, receive } = setup(t)
  save(first, { attrs: { color: ['A', 'B'] } })
  save(first, { attrs: { color: ['B', 'C'] } })
  save(second, { variantId: 'A' })
  save({ ...second, id: 'third' }, { variantId: 'B' })
  for (const variant of ['A', 'B', 'C']) receive(variant)
  assert.equal(report().unmet, 0)
})

test('a closed Telegram channel cannot collect new matches or compete with web demand', t => {
  const { save, report, receive, list, products } = setup(t)
  save(first, { variantId: 'A' })
  save(second, { variantId: 'A' })
  products[2].kind = 'unknown'
  receive('A')
  const result = report()
  assert.equal(result.people, 1)
  assert.equal(result.unmet, 0)
  assert.equal(list(second).arrivals.length, 1)
  products[2].kind = 'safe'
  assert.equal(list(first).arrivals.length, 0)
  assert.equal(report().people, 2)
})

test('reservation, cancellation, both sale paths and a physical return reconcile with the ledger', t => {
  const { save, run, receive, report, events, current } = setup(t)
  save(first, { variantId: 'A' }, { notify: true })
  receive()
  const lines = [{ variantId: 'A', qty: 1, price: 300, version: 1 }]
  const reserve = () => run(second, 'order.create', { lines, contact: 'Демо', termsVersion: 1 }).order
  const change = ({ id, version }, action, extra) =>
    run(owner, 'order.change', { id, version, action, ...extra }).order
  const row = () => report().items.find(item => item.variantId === 'A')
  const reserved = reserve()
  assert.equal(report().unmet, 1)
  assert.equal(current(events[0]), false)
  assert.equal(row().sold, 0)
  change(reserved, 'cancel', { reason: 'Отмена' })
  assert.equal(report().unmet, 0)
  assert.equal(row().sold, 0)
  const agreed = change(reserve(), 'agree', { agreedAt: '2026-03-03T12:00:00Z' })
  change(agreed, 'complete', { consent: true })
  receive()
  const { saleId } = run(owner, 'stock.sell', { lines })
  run(owner, 'stock.return', { saleId, variantId: 'A', qty: 1, reason: 'Возврат' })
  const { sold, returned, net, amount, free } = row()
  assert.deepEqual({ sold, returned, net, amount, free }, { sold: 2, returned: 1, net: 1, amount: 300, free: 0 })
  const before = run(owner, 'report.demand', { ...period, to: '2026-03-03T11:00:00Z' })
  assert.equal(before.items.find(item => item.variantId === 'A').sold, 0)
})

test('equal-size alternative sets require reassignment, not greedy subtraction', t => {
  const { save, receive, report } = setup(t)
  save(first, { attrs: { color: ['A', 'B'] } })
  save(second, { attrs: { color: ['A', 'C'] } })
  save({ ...second, id: 'third' }, { attrs: { color: ['A', 'C'] } })
  for (const id of ['A', 'B', 'C']) receive(id)
  assert.equal(report().unmet, 0)
})

test('zero-result groups show only trusted labels, suppress singletons and enforce access', t => {
  const { save, invoke, report } = setup(t)
  save(first, { q: 'synthetic private text' })
  save(first, { q: 'another private string' })
  assert.deepEqual(report().zero, [])
  save(second, { q: 'synthetic private text' })
  const result = report()
  assert.equal(result.zero.length, 1)
  assert.equal(result.zero[0].count, 2)
  assert.equal(result.unmet, 2)
  assert.doesNotMatch(JSON.stringify(result), /tg:111|private|synthetic|another|other/)
  assert.equal(invoke(first, 'report.demand', period).error.code, 'FORBIDDEN')
  assert.equal(invoke(owner, 'saved.list').error.code, 'FORBIDDEN')
  assert.equal(invoke(owner, 'report.demand', { from: period.to, to: period.from }).error.code, 'VALIDATION')
  assert.equal(invoke(first, 'saved.save', { query: {} }).error.code, 'VALIDATION')
  assert.equal(invoke(first, 'saved.save', { query: { q: 'A' }, notify: 1 }).error.code, 'VALIDATION')
  assert.equal(invoke(first, 'saved.favorite', { variantId: 'A' }).error.code, 'VALIDATION')
  assert.equal(setup(t, 'closed').invoke(second, 'saved.list').error.code, 'CHANNEL_CLOSED')
})
