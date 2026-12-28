import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createUI } from '../../public/shared/ui.mjs'
import { demo } from '../integration/server.mjs'
import { client, line, reservation } from '../integration/client.mjs'

async function buyers(origin) {
  const web = client(origin)
  const session = await web.call('session.get')
  const mini = await createUI({ surface: 'mini', transport: async request => {
    const response = await fetch(origin + '/local/telegram', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'mini', request }), signal: AbortSignal.timeout(15000)
    })
    return response.json()
  } })
  const { items } = await mini.call('catalog.search', { inStock: true })
  const offer = items.find(row => row.variant.free >= 4)?.variant
  assert.ok(offer, 'Нужен вариант с запасом для нескольких покупателей')
  async function free(view) {
    const { variants } = await view.call('catalog.item', { seriesId: offer.seriesId, variantId: offer.id })
    return variants.find(v => v.id === offer.id).free
  }
  return { web, mini, offer, free, input: reservation(session, line(offer, 1)) }
}

test('Сайт и Mini App используют один ключ. Продавец и покупатель одновременно меняют одну бронь', async t => {
  const { origin, desk, password } = await demo(t)
  const { web, mini, offer, free, input } = await buyers(origin)
  const login = 'seller13', pass = randomUUID() + 'Aa1!'
  const { token } = await desk.call('team.invite', { login, role: 'seller', rights: [], password })
  const seller = client(origin, true)
  await seller.call('session.get')
  await seller.call('auth.accept', { login, token, password: pass })
  await seller.login(pass, login)

  const key = randomUUID()
  const [a, b, replay] = await Promise.all([
    mini.call('order.create', input, key), web.call('order.create', input, key),
    mini.call('order.create', input, key)
  ])
  assert.equal(replay.order.id, a.order.id)
  assert.notEqual(b.order.id, a.order.id)
  assert.equal((await seller.call('order.queue')).orders.length, 2)
  assert.equal((await web.request('order.get', { id: a.order.id })).error?.code, 'NOT_FOUND')
  await assert.rejects(mini.call('order.get', { id: b.order.id }), { code: 'NOT_FOUND' })

  const target = { id: a.order.id, version: a.order.version }
  const [cancel, agree] = await Promise.allSettled([
    mini.call('order.change', { ...target, action: 'cancel', reason: 'Планы изменились' }),
    seller.request('order.change', { ...target, action: 'agree', agreedAt: new Date(Date.now() + 86400000).toISOString() })
  ])
  assert.equal(agree.status, 'fulfilled')
  const { order } = await mini.call('order.get', { id: target.id })
  assert.equal(order.version, target.version + 1)
  if (cancel.status === 'fulfilled') {
    assert.equal(agree.value.error?.code, 'CONFLICT')
    assert.equal(order.status, 'cancelled')
  } else {
    assert.equal(cancel.reason.code, 'CONFLICT')
    assert.equal(agree.value.ok, true)
    assert.equal(order.status, 'agreed')
  }
  const stock = (await desk.call('goods.list', { id: offer.id })).items[0].stock
  assert.equal(stock.reserved, order.status === 'cancelled' ? 1 : 2)
  assert.equal(stock.free, offer.free - stock.reserved)
  assert.equal(await free(web), stock.free)
  assert.equal(await free(mini), stock.free)
})

test('Сверка отменённой брони Mini App, незавершённой корзины сайта и чека с одинаковым ключом', async t => {
  const { origin, desk } = await demo(t)
  const { web, mini, offer, free, input } = await buyers(origin)
  const key = randomUUID()
  await mini.call('order.create', input, key) // Ответ не дошёл до экрана покупателя.
  const [order] = (await desk.call('order.queue')).orders
  await desk.call('order.change', {
    id: order.id, version: order.version, action: 'cancel', reason: 'Отмена по просьбе покупателя'
  })
  const sale = { lines: input.lines }
  const first = await desk.call('stock.sell', sale, key)
  const [receipt, cart, booking] = await Promise.all([
    desk.call('stock.recover', {}, key),
    web.call('order.recover', { abandon: true }, key),
    mini.call('order.recover', {}, key)
  ])
  assert.equal(receipt.sale.saleId, first.saleId)
  assert.equal(receipt.sale.lines[0].qty, 1)
  assert.deepEqual(cart, { order: null, closed: true })
  assert.deepEqual(booking.order, { id: order.id, number: order.number, status: 'cancelled' })
  assert.equal((await web.request('order.create', input, key)).error?.code, 'KEY_REUSED')
  const next = await desk.call('stock.sell', sale, randomUUID())
  assert.notEqual(next.saleId, first.saleId)

  const replay = await mini.call('order.create', input, key)
  assert.equal(replay.order.id, order.id)
  const latest = await mini.call('order.get', { id: replay.order.id })
  assert.equal(latest.order.status, 'cancelled')
  assert.equal((await desk.call('order.queue')).orders.length, 1)
  assert.equal((await desk.call('stock.sales')).sales.length, 2)
  assert.equal(await free(web), offer.free - 2)
  assert.equal(await free(mini), offer.free - 2)
})
