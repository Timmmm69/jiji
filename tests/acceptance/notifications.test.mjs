import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createShop } from '../../server/core/index.mjs'
import * as goods from '../../server/goods/index.mjs'
import * as store from '../../server/store/index.mjs'
import * as trade from '../../server/trade/index.mjs'
import * as telegram from '../../server/telegram/index.mjs'
import { line, reservation } from '../integration/client.mjs'

async function subscribedShop(t) {
  let now = Date.parse('2026-12-28T10:00:00Z')
  const shop = createShop({ file: ':memory:', mode: 'demo', now: () => now,
    modules: { goods, store, trade, telegram } })
  t.after(() => shop.close())
  shop.seed()
  const data = result => {
    assert.equal(result.ok, true, JSON.stringify(result.error))
    return result.data
  }
  const owner = { id: 'owner', channel: 'desk', role: 'owner' }
  const desk = (action, input = {}) => data(shop.invoke(owner, { action, input, key: randomUUID() }))
  const local = async body => data((await telegram.handle({ shop, path: '/local/telegram', body })).body)
  const mini = (action, input = {}) => local({ type: 'mini', request: { action, input, key: randomUUID() } })
  const chat = { id: 700000001, type: 'private' }, from = { id: chat.id, is_bot: false }
  const { reply } = await local({ type: 'update', update: {
    update_id: 1, message: { chat, from, text: '/notify' }
  } })
  await local({ type: 'update', update: { update_id: 2, callback_query: {
    id: randomUUID(), from, message: { chat }, data: reply.buttons[0][0].data
  } } })
  return { shop, desk, mini, advance(ms) { now += ms } }
}

test('После 429 и восстановления текстов бот сохраняет редакцию каждой заявки и пропускает отменённую бронь', async t => {
  const { shop, desk, mini, advance } = await subscribedShop(t)
  const { published, revision } = desk('settings.get')
  const config = structuredClone(published)
  config.texts.bot['telegram.order.created'] = 'Тираж А № {number} до {expiresAt}.'
  const draft = desk('settings.save', { config, revision })
  const live = desk('settings.publish', { revision: draft.revision, reason: 'Новый текст' })
  const { items } = await mini('catalog.search', { inStock: true })
  const offer = items.find(row => row.variant.free >= 3).variant
  const buy = async () => (await mini('order.create', reservation(await mini('session.get'), line(offer, 1)))).order
  const first = await buy()
  const cancelled = await buy()
  await telegram.pump(shop, { send: async () => ({ ok: false, error_code: 429, parameters: { retry_after: 60 } }) })
  desk('settings.restore', { version: published.version, revision: live.revision, reason: 'Вернуть исходный текст' })
  desk('order.change', { id: cancelled.id, version: cancelled.version, action: 'cancel', reason: 'По просьбе покупателя' })
  const last = await buy()

  const delivered = []
  const send = async message => { delivered.push(message); return { ok: true } }
  advance(59999)
  await telegram.pump(shop, { send })
  assert.equal(delivered.length, 0)
  advance(1)
  await telegram.pump(shop, { send })
  await telegram.pump(shop, { send })
  assert.equal(delivered.length, 3)
  const text = order => delivered.find(msg => msg.route === '#/order/' + order.id)?.text
  assert.ok(text(first)?.includes('Тираж А № ' + first.number))
  assert.ok(text(cancelled)?.includes(cancelled.number + ' отменена'))
  assert.ok(text(last)?.includes(last.number + ' принята'))
  assert.equal(desk('telegram.status').pending, 0)
})

test('Повышение цены после пересчёта остатка не создаёт ложное поступление в Mini App и боте', async t => {
  const { shop, desk, mini, advance } = await subscribedShop(t)
  const product = { title: 'Тетрадь Созвездие', categoryId: 'paper', attrs: { format: 'A5' } }
  const { id, version } = desk('goods.save', { product }).product
  const priced = desk('goods.price', { id, version, price: 1200 }).product
  desk('goods.publish', { id, version: priced.version, published: true })
  desk('stock.adjust', { variantId: id, action: 'count', qty: 2, reason: 'Пересчёт' })

  const query = { q: 'созвездие', inStock: true }
  const [item] = (await mini('catalog.search', query)).items
  assert.equal(item.variant.id, id)
  assert.equal(item.variant.free, 2)
  await mini('saved.save', { query, notify: true })
  assert.equal((await mini('saved.list')).arrivals.length, 0)
  advance(3600000)
  desk('goods.price', { id, version: item.variant.version, price: 1400 })
  const [updated] = (await mini('catalog.search', query)).items
  assert.equal(updated.variant.price, 1400)
  assert.equal(updated.variant.free, 2)
  assert.equal((await mini('saved.list')).arrivals.length, 0)
  assert.equal(desk('telegram.status').pending, 0)
  assert.equal(await telegram.pump(shop), 0)
})

test('Вторая страница доставки позволяет сверить неопределённую попытку и повторить только её', async t => {
  const { shop, desk, mini, advance } = await subscribedShop(t)
  const offer = (await mini('catalog.search', { inStock: true })).items[0].variant
  desk('stock.adjust', { variantId: offer.id, action: 'count', qty: 110, reason: 'Пересчёт перед приёмкой' })
  const input = reservation(await mini('session.get'), line(offer, 1))
  const { order } = await mini('order.create', input)
  await telegram.pump(shop, { send: async () => { throw Error('Нет ответа') } })
  const reject = { send: async () => ({ ok: false, error_code: 400 }) }
  for (let i = 0; i < 100; i++) {
    advance(1000)
    await mini('order.create', input)
    await telegram.pump(shop, reject)
  }
  const summary = () => desk('telegram.status', { summaryOnly: true })
  assert.equal(summary().retryable, 101)
  const first = desk('telegram.status').items
  const second = desk('telegram.status', { offset: 100 }).items
  assert.equal(first.length, 100)
  assert.equal(second.length, 1)
  const [item] = second
  assert.ok(first.every(row => row.id !== item.id && row.state === 'failed'))
  assert.equal(item.state, 'unknown')
  assert.equal(item.retryable, true)
  const decision = { id: item.id, expectedState: item.state, expectedAttempts: item.attempts, reason: 'Сверено' }
  desk('telegram.retry', decision)
  const routes = []
  const send = async msg => { routes.push(msg.route); return { ok: true } }
  await telegram.pump(shop, { send })
  await telegram.pump(shop, { send })
  assert.deepEqual(routes, ['#/order/' + order.id])
  assert.equal(summary().retryable, 100)
  assert.equal(desk('telegram.status', { offset: 100 }).items[0].state, 'sent')
})
