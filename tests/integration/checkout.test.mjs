import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { client, line, reservation } from './client.mjs'
import { demo } from './server.mjs'
import { headers, row, workbook } from '../goods/workbook.mjs'

async function receive(desk, qty, cost, date) {
  const data = row(7, headers) +
    row(8, ['ignore', 'Блокнот Лист Трилистник [A5] (Зелёный)', qty, 'шт', cost, qty * cost])
  const input = {
    sourceId: 'Мастерская', number: 'D-' + date, date,
    fileBase64: workbook(data).toString('base64')
  }
  const { draftId, version, rows, totals } = await desk.call('receipt.preview', input)
  assert.equal(totals.amount, qty * cost * 100)
  const key = randomUUID()
  const accept = { draftId, version, rows: rows.map(r => ({ ...r, confirmed: true })) }
  const receipt = await desk.call('receipt.accept', accept, key)
  assert.equal((await desk.call('receipt.accept', accept, key)).receiptId, receipt.receiptId)
  return receipt.variantIds[0]
}

async function selectStock(desk, id) {
  const { items } = await desk.call('goods.list', { limit: 1000 })
  return items.find(row => row.id === id).stock
}

test('Две сессии, переоценка, касса, резерв, выдача и возврат', async t => {
  const { origin, desk } = await demo(t)
  const web = client(origin)
  const stranger = client(origin)
  const session = await web.call('session.get')
  await stranger.call('session.get')
  const id = await receive(desk, 4, 100, '2026-11-10')
  const item = async () => (await desk.call('goods.list', { q: 'Трилистник' })).items.find(x => x.id === id)
  const first = await item()
  assert.equal(first.stock.free, 4)
  assert.equal(first.price, null)
  const edited = await desk.call('goods.save', { product: { id, version: first.version, seriesCover: 'clover' } })
  const priced = await desk.call('goods.price', { id, version: edited.product.version, price: 24900 })
  await desk.call('goods.publish', { id, version: priced.product.version, published: true })
  assert.equal(await receive(desk, 8, 120, '2026-11-15'), id)
  const again = await item()
  assert.deepEqual([again.stock.free, again.price, again.seriesCover], [12, 24900, 'clover'])
  const catalog = await web.call('catalog.search', { inStock: true, q: 'Трилистник', attrs: { format: ['A5'] } })
  const offer = catalog.items.find(r => r.variant.id === id).variant
  assert.equal(offer.free, 12)
  assert.equal(offer.unitCost, undefined)
  assert.equal((await web.request('goods.list')).ok, false)

  const { product } = await desk.call('goods.price', { id, price: offer.price + 100, version: offer.version })
  const stale = await web.request('order.create', reservation(session, line(offer, 2)))
  assert.equal(stale.error?.code, 'OFFER_CHANGED')
  const input = reservation(session, line(product, 2))
  const key = randomUUID()
  assert.equal((await web.request('order.create', input, key, { 'X-CSRF-Token': 'invalid' })).ok, false)
  const { order } = await web.call('order.create', input, key)
  assert.equal(order.total, 2 * product.price)
  assert.equal((await web.call('order.create', input, key)).order.id, order.id)
  assert.equal((await web.request('order.create', reservation(session, line(product, 1)), key)).error?.code, 'KEY_REUSED')
  assert.equal((await stranger.request('order.get', { id: order.id })).ok, false)
  assert.equal((await stranger.call('order.mine')).orders.length, 0)
  const { saleId } = await desk.call('stock.sell', { lines: [line(product, 1)] })
  const check = async (physical, reserved, free) => {
    const stock = await selectStock(desk, id)
    assert.deepEqual([stock.physical, stock.reserved, stock.free], [physical, reserved, free])
    const item = await web.call('catalog.item', { seriesId: product.seriesId, variantId: id })
    assert.equal(item.variants.find(v => v.id === id).free, free)
  }
  await check(11, 2, 9)
  assert.equal((await desk.request('stock.sell', { lines: [line(product, 10)] })).ok, false)
  const { order: agreed } = await desk.call('order.change', {
    id: order.id, version: order.version, action: 'agree', agreedAt: new Date(Date.now() + 86400000).toISOString()
  })
  assert.equal(agreed.status, 'agreed')
  const finish = { id: order.id, version: agreed.version, action: 'complete', consent: true }
  const finishKey = randomUUID()
  for (let i = 0; i < 2; i++) assert.equal((await desk.call('order.change', finish, finishKey)).order.status, 'sold')
  assert.equal((await desk.request('order.change', finish)).ok, false)
  await check(9, 0, 9)
  assert.equal((await web.call('order.mine')).orders[0].status, 'sold')
  const back = { saleId, variantId: id, qty: 1, reason: 'Контрольный возврат' }
  const { returnId } = await desk.call('stock.return', back)
  assert.equal((await desk.request('stock.return', back)).ok, false)
  await check(10, 0, 9)
  await desk.call('stock.inspect', { returnId, action: 'release', reason: 'Без повреждений' })
  await check(10, 0, 10)
})

test('Сто покупателей одновременно запрашивают последнюю единицу', async t => {
  const { origin, desk } = await demo(t)
  const buyers = Array.from({ length: 100 }, () => client(origin))
  const sessions = await Promise.all(buyers.map(b => b.call('session.get')))
  const { items } = await buyers[0].call('catalog.search', { inStock: true })
  const p = items[0].variant
  await desk.call('stock.adjust', { action: 'count', variantId: p.id, qty: 1, reason: 'Последняя единица' })
  const results = await Promise.all(buyers.map((buyer, i) =>
    buyer.request('order.create', reservation(sessions[i], line(p, 1)))))
  const winners = results.filter(r => r.ok)
  assert.equal(winners.length, 1)
  assert.equal(results.filter(r => ['OUT_OF_STOCK', 'OFFER_CHANGED'].includes(r.error?.code)).length, 99)
  const after = await selectStock(desk, p.id)
  assert.deepEqual([after.physical, after.free, after.reserved], [1, 0, 1])
  const { order } = winners[0].data
  await buyers[results.indexOf(winners[0])].call('order.change', {
    id: order.id, version: order.version, action: 'cancel', reason: 'Передумал'
  })
  assert.equal((await selectStock(desk, p.id)).free, 1)
})
