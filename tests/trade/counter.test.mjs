import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { buyer, call, line, ok, openShop, owner, put } from './fixture.mjs'

const variantId = 'paper-blue'
const customer = buyer('customer-counter')
const reason = 'Повреждение упаковки'
const start = '2027-01-11T10:00:00.000Z'
const agreedAt = '2027-01-12T10:00:00.000Z'

function setup(t, qty, now = () => Date.parse(start)) {
  const shop = openShop(':memory:', now)
  t.after(() => shop.close())
  put(shop, variantId, qty)
  return shop
}

function change(shop, { id, version }, action, extra = {}) {
  return ok(shop, owner, 'order.change', { id, version, action, ...extra }).order
}

function reserve(shop, qty = 2) {
  const { order } = ok(shop, customer, 'order.create', {
    lines: [line(variantId, qty)], contact: 'Тестовый контакт', termsVersion: 1,
  })
  return change(shop, order, 'agree', { agreedAt })
}

function checkStock(shop, physical, reserved = 0, isolated = 0, transit = 0) {
  const c = shop.context(owner)
  const expected = { physical, reserved, isolated, transit, free: physical - reserved - isolated }
  assert.deepEqual(c.s.trade.stock(c, variantId), expected)
  const { items } = ok(shop, owner, 'stock.history', { variantId })
  for (const field of ['physical', 'reserved', 'isolated', 'transit']) {
    const balance = items.reduce((sum, { delta }) => sum + delta[field], 0)
    assert.equal(balance, expected[field], 'Журнал движений: ' + field)
  }
}

function rejected(response, ...codes) {
  assert.equal(response.ok, false)
  assert.ok(codes.includes(response.error.code), JSON.stringify(response.error))
}

for (const action of ['complete', 'cancel']) {
  test('С1 · два прихода, бронь и касса · ' + action, t => {
    const shop = setup(t, 4)
    put(shop, variantId, 8)
    const order = reserve(shop)
    assert.equal(order.total, 2000)
    const walkIn = ok(shop, owner, 'stock.sell', { lines: [line(variantId)] })
    assert.equal(walkIn.total, 1000)
    checkStock(shop, 11, 2)
    if (action === 'complete') {
      const input = { id: order.id, version: order.version, action, consent: true }
      const key = randomUUID()
      const { order: sold } = ok(shop, owner, 'order.change', input, key)
      assert.equal(sold.status, 'sold')
      assert.ok(sold.saleId && sold.saleId !== walkIn.saleId)
      assert.equal(ok(shop, owner, 'order.change', input, key).order.saleId, sold.saleId)
      rejected(call(shop, owner, 'order.change', input), 'CONFLICT')
      const { sales } = ok(shop, owner, 'stock.sales')
      assert.deepEqual(sales.map(s => s.total).sort(), [1000, 2000])
      checkStock(shop, 9)
    } else {
      const cancelled = change(shop, order, action, { reason })
      assert.equal(cancelled.status, 'cancelled')
      assert.equal(cancelled.saleId, null)
      assert.deepEqual(ok(shop, owner, 'stock.sales').sales.map(s => s.id), [walkIn.saleId])
      checkStock(shop, 11)
    }
  })
}

test('С8 · продажа после выезда закрывает только остаток в пути', t => {
  const shop = setup(t, 3)
  const dispatched = change(shop, reserve(shop), 'dispatch')
  assert.equal(dispatched.status, 'transit')
  checkStock(shop, 1, 0, 0, 2)
  const sold = change(shop, dispatched, 'complete', { consent: true })
  assert.equal(sold.status, 'sold')
  assert.deepEqual(ok(shop, owner, 'stock.sales').sales.map(s => s.id), [sold.saleId])
  checkStock(shop, 1)
})

for (const action of ['release', 'discard']) {
  test('С8 · отмена в пути, физический возврат и осмотр · ' + action, t => {
    const shop = setup(t, 2)
    const dispatched = change(shop, reserve(shop), 'dispatch')
    const returning = change(shop, dispatched, 'cancel', { reason })
    assert.equal(returning.status, 'returning')
    checkStock(shop, 0, 0, 0, 2)
    assert.deepEqual(ok(shop, owner, 'stock.pending').items, [])
    const cancelled = change(shop, returning, 'receiveBack', { reason })
    assert.equal(cancelled.status, 'cancelled')
    checkStock(shop, 2, 0, 2)
    rejected(call(shop, owner, 'stock.sell', { lines: [line(variantId)] }), 'OUT_OF_STOCK')
    const { items } = ok(shop, owner, 'stock.pending')
    assert.equal(items.length, 1)
    assert.equal(items[0].variantId, variantId)
    assert.equal(items[0].qty, 2)
    ok(shop, owner, 'stock.inspect', { returnId: items[0].returnId, action, reason })
    assert.deepEqual(ok(shop, owner, 'stock.pending').items, [])
    assert.deepEqual(ok(shop, owner, 'stock.sales').sales, [])
    checkStock(shop, action === 'release' ? 2 : 0)
  })
}

for (const source of ['заявка', 'касса']) {
  test('С9 · частичный возврат, повтор приёмки и решения · ' + source, t => {
    const shop = setup(t, 2)
    const { saleId } = source === 'заявка'
      ? change(shop, reserve(shop), 'complete', { consent: true })
      : ok(shop, owner, 'stock.sell', { lines: [line(variantId, 2)] })
    const input = { saleId, variantId, qty: 1, reason }
    const receiveKey = randomUUID()
    const { returnId } = ok(shop, owner, 'stock.return', input, receiveKey)
    assert.equal(ok(shop, owner, 'stock.return', input, receiveKey).returnId, returnId)
    rejected(call(shop, owner, 'stock.return', { ...input, qty: 2 }), 'VALIDATION', 'INVALID_STATE', 'CONFLICT')
    checkStock(shop, 1, 0, 1)
    const decision = { returnId, action: 'release', reason: 'Осмотр пройден' }
    const inspectKey = randomUUID()
    ok(shop, owner, 'stock.inspect', decision, inspectKey)
    ok(shop, owner, 'stock.inspect', decision, inspectKey)
    rejected(call(shop, owner, 'stock.inspect', decision), 'INVALID_STATE')
    const { sales } = ok(shop, owner, 'stock.sales')
    assert.equal(sales.length, 1)
    assert.equal(sales[0].id, saleId)
    assert.equal(sales[0].total, 2000)
    assert.equal(sales[0].lines[0].qty, 2)
    assert.equal(sales[0].lines[0].returned, 1)
    checkStock(shop, 1)
  })
}

test('С9 · списание и пересчёт сохраняют обязательства перед покупателем', t => {
  const shop = setup(t, 5)
  const order = reserve(shop)
  const writeoff = { variantId, action: 'writeoff', qty: 1 }
  rejected(call(shop, customer, 'stock.adjust', { ...writeoff, reason }), 'FORBIDDEN')
  rejected(call(shop, owner, 'stock.adjust', writeoff), 'VALIDATION')
  const count = { variantId, action: 'count', qty: 1, reason: 'Инвентаризация' }
  rejected(call(shop, owner, 'stock.adjust', count), 'OUT_OF_STOCK')
  checkStock(shop, 5, 2)
  ok(shop, owner, 'stock.adjust', { ...writeoff, reason })
  checkStock(shop, 4, 2)
  ok(shop, owner, 'stock.adjust', { ...count, qty: 2 })
  checkStock(shop, 2, 2)
  assert.equal(ok(shop, owner, 'order.get', { id: order.id }).order.status, 'agreed')
  change(shop, order, 'cancel', { reason })
  ok(shop, owner, 'stock.adjust', { ...count, qty: 0 })
  checkStock(shop, 0)
})

test('С9 · устаревший пересчёт и списание не меняют остаток после продажи или новой брони', t => {
  const shop = setup(t, 5)
  const c = shop.context(owner)
  const expectedStock = c.s.trade.stock(c, variantId)
  const count = { variantId, action: 'count', qty: 5, reason, expectedStock }
  ok(shop, owner, 'stock.sell', { lines: [line(variantId, 2)] })
  rejected(call(shop, owner, 'stock.adjust', count), 'CONFLICT')
  checkStock(shop, 3)
  const writeoff = { ...count, action: 'writeoff', qty: 1, expectedStock: c.s.trade.stock(c, variantId) }
  reserve(shop, 1)
  rejected(call(shop, owner, 'stock.adjust', writeoff), 'CONFLICT')
  checkStock(shop, 3, 1)
  const fresh = { ...writeoff, expectedStock: c.s.trade.stock(c, variantId) }
  const key = randomUUID()
  const saved = ok(shop, owner, 'stock.adjust', fresh, key)
  assert.deepEqual(ok(shop, owner, 'stock.adjust', fresh, key), saved)
  checkStock(shop, 2, 1)
})

test('Отчёт [from,to) · выдача и касса в один день, возврат в другой', t => {
  const saleDay = '2027-01-12T00:00:00.000Z'
  const returnDay = '2027-01-13T00:00:00.000Z'
  const nextDay = '2027-01-14T00:00:00.000Z'
  let now = Date.parse(start)
  const shop = setup(t, 5, () => now)
  const order = reserve(shop)
  now = Date.parse(saleDay)
  const sold = change(shop, order, 'complete', { consent: true })
  now = Date.parse(returnDay) - 1
  const walkIn = ok(shop, owner, 'stock.sell', { lines: [line(variantId, 3)] })
  now = Date.parse(returnDay)
  for (const saleId of [sold.saleId, walkIn.saleId]) {
    ok(shop, owner, 'stock.return', { saleId, variantId, qty: 1, reason })
  }
  const c = shop.context(owner)
  assert.deepEqual(c.s.trade.sales(c, start, saleDay), [])
  assert.deepEqual(c.s.trade.sales(c, saleDay, returnDay), [
    { variantId, sold: 5, returned: 0, net: 5, amount: 5000 },
  ])
  assert.deepEqual(c.s.trade.sales(c, returnDay, nextDay), [
    { variantId, sold: 0, returned: 2, net: -2, amount: -2000 },
  ])
  assert.deepEqual(c.s.trade.sales(c, start, nextDay), [
    { variantId, sold: 5, returned: 2, net: 3, amount: 3000 },
  ])
  checkStock(shop, 2, 0, 2)
})
