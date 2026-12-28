import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contactLink, orderActions, orders, pollVisible, queueView, reviewLines } from '../../public/desk/orders.mjs'

const reserved = { variantId: 'v1', title: 'Блокнот · зелёный', qty: 2, price: 12500 }
const replacement = { variantId: 'v2', title: 'Ручка', qty: 3, price: 1500, version: 4 }
const original = { number: '0002', contact: 'hidden', lines: [reserved] }

test('queue shows new by deadline, open returns and overdue deliveries before completed orders', () => {
  const rows = [
    ['sold', '12'], ['agreed', '13'], ['transit', '10'], ['new', '17'], ['new', '14'],
    ['returning', '11'], ['expired', '09'], ['cancelled', '08']
  ].map(([status, hour], index) => {
    const at = '2031-05-01T' + hour + ':00:00Z'
    return { ...original, id: index, status, agreedAt: at, expiresAt: at, createdAt: at, overdue: status === 'transit' }
  })
  const { rows: sorted, counts } = queueView(rows, '', 'all')
  assert.deepEqual(counts, { all: 8, newGroup: 2, agreedGroup: 3, doneGroup: 3 })
  assert.deepEqual(sorted.map(o => o.id), [4, 3, 5, 2, 1, 0, 6, 7])
  assert.deepEqual(queueView(rows, '', 'doneGroup').rows.map(o => o.status), ['sold', 'expired', 'cancelled'])
  assert.equal(rows[0].id, 0)
})

test('search combines number, normalized titles and groups without revealing a contact', () => {
  const order = { ...original, status: 'agreed' }
  assert.deepEqual(queueView([order], ' № 0002 ЗЕЛЕН', 'agreedGroup').rows, [order])
  assert.equal(queueView([order], 'hidden', 'all').counts.all, 0)
  assert.equal(queueView([order], 'блокнот', 'newGroup').counts.agreedGroup, 1)
})

test('a user without orders cannot open a queue or fetch a contact from a direct link', async () => {
  for (const path of [['orders'], ['orders', 'o1']]) {
    await assert.rejects(orders({ path, ui: { can: () => false }, call: () => assert.fail() }), { code: 'FORBIDDEN' })
  }
})

test('new and agreed reservations expose different actions, dispatch requires agreement', () => {
  assert.deepEqual(orderActions({ status: 'new', overdue: false }), ['agree', 'amend', 'cancel'])
  assert.deepEqual(orderActions({ status: 'new', overdue: true }), [])
  assert.deepEqual(orderActions({ status: 'agreed', overdue: true }), ['complete', 'dispatch', 'amend', 'cancel'])
  assert.deepEqual(orderActions({ status: 'transit' }), ['complete', 'cancel'])
  assert.deepEqual(orderActions({ status: 'returning' }), ['receiveBack'])
  for (const status of ['expired', 'sold', 'cancelled']) assert.deepEqual(orderActions({ status }), [])
})

test('amending reserves the complete set, preserving existing prices and new offer versions', () => {
  const review = reviewLines(original, [{ ...reserved, qty: 1, price: 18000 }, replacement])
  assert.deepEqual(review, { total: 17000, unchanged: false, payload: [
    { variantId: 'v1', qty: 1, price: 12500 }, { variantId: 'v2', qty: 3, price: 1500, version: 4 }
  ] })
  assert.equal(reviewLines(original, [replacement]).total, 4500)
  assert.ok(reviewLines(original, [{ ...reserved, price: 17850 }]).unchanged)
  assert.equal(original.lines[0].qty, 2)
})

test('increasing a repriced line uses the new offer for the whole line, reducing it keeps the reserve', () => {
  const before = { variantId: 'book', price: 1000, qty: 3 }
  const order = { lines: [before] }
  const live = { ...before, price: 1700, qty: 4, version: 2 }
  assert.deepEqual(reviewLines(order, [live]), { total: 6800, unchanged: false, payload: [live] })
  assert.equal(reviewLines(order, [{ ...live, qty: 2 }]).total, 2000)
  assert.equal(reviewLines(order, [{ ...live, qty: 3 }]).total, 3000)
})

test('an amendment refuses invalid, duplicate, empty and overflowing quantities or totals', () => {
  for (const qty of [0, -1, 1.3, 100001, NaN, Infinity, '2']) {
    assert.equal(reviewLines(original, [{ ...reserved, qty }]).error, 'invalidQty')
  }
  assert.equal(reviewLines(original, []).error, 'emptyLines')
  assert.equal(reviewLines(original, [reserved, reserved]).error, 'invalidQty')
  assert.equal(reviewLines(original, [{ ...replacement, price: Number.MAX_SAFE_INTEGER }]).error, 'invalidQty')
  const many = Array.from({ length: 51 }, (_, i) => ({ ...replacement, variantId: String(i) }))
  assert.equal(reviewLines(original, many).error, 'invalidQty')
})

test('contact links accept plain phone numbers and email, never arbitrary schemes or parameters', () => {
  assert.equal(contactLink('+1 (202) 555-0101'), 'tel:+12025550101')
  assert.equal(contactLink('demo+order@example.test'), 'mailto:demo+order@example.test')
  for (const value of ['javascript:alert(1)', 'a@b.test?cc=demo@example.test', 'https://example.test/', '@name', '123']) {
    assert.equal(contactLink(value), null)
  }
})

test('polling pauses when hidden, coalesces return events and stops after disposal', async () => {
  const page = new EventTarget()
  const host = new EventTarget()
  const tasks = new Map()
  let id = 0, calls = 0
  host.setTimeout = (fn, delay) => { tasks.set(++id, { fn, delay }); return id }
  host.clearTimeout = key => tasks.delete(key)
  const stop = pollVisible(() => { calls++ }, page, host)
  assert.equal(tasks.get(id).delay, 30000)
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  assert.equal(tasks.size, 0)
  host.dispatchEvent(new Event('focus'))
  assert.equal(tasks.size, 0)
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  host.dispatchEvent(new Event('focus'))
  assert.equal(tasks.size, 1)
  assert.equal(tasks.get(id).delay, 150)
  await tasks.get(id).fn()
  assert.equal(calls, 1)
  assert.equal(tasks.get(id).delay, 30000)
  stop()
  host.dispatchEvent(new Event('focus'))
  assert.equal(tasks.size, 0)
})

test('every status, action and confirmation resolves to an editable staff label', async () => {
  const { texts } = await import('../../server/desk/texts.mjs')
  const { confirmationKeys } = await import('../../public/desk/orders.mjs')
  for (const status of ['new', 'agreed', 'transit', 'returning', 'expired', 'cancelled', 'sold']) {
    const actions = orderActions({ status, overdue: false })
    for (const key of ['status.' + status, ...actions, ...actions.map(action => confirmationKeys[action])]) {
      const definition = texts['desk.order.' + key]
      assert.ok(definition?.text.trim(), key)
      assert.deepEqual(definition.surfaces, ['desk'])
    }
  }
})
