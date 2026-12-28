import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { createShop } from '../../server/core/index.mjs'
import * as goods from '../../server/goods/index.mjs'
import * as trade from '../../server/trade/index.mjs'
import * as store from '../../server/store/index.mjs'
import * as telegram from '../../server/telegram/index.mjs'
import { buyer, call, job, line, makeFile, ok, openShop, owner, put } from './fixture.mjs'

const now = () => Date.parse('2027-02-15T11:00:00Z')
const user = buyer('tg:10201', 'mini')
const input = { termsVersion: 1, contact: 'Тестовый контакт', lines: [line('a'), line('b', 2)] }
const snapshot = shop => Object.fromEntries([
  'trade_orders', 'trade_contacts', 'trade_revisions', 'trade_movements', 'trade_returns',
  'trade_sales', 'trade_sale_lines', 'core_results', 'core_log', 'fixture_outbox'
].map(name => [name, shop.db.prepare('SELECT count(*) n FROM ' + name).get().n]))

test('С10 · отказ после последней записи и занятый файл, повтор после перезапуска', t => {
  const file = makeFile(t)
  let shop = openShop(file, now)
  const observer = openShop(file, now)
  try {
    put(shop, 'a', 1)
    put(shop, 'b', 2)
    const before = snapshot(observer)
    const key = randomUUID()
    const attempt = () => call(shop, user, 'order.create', input, key)
    shop.db.exec(`CREATE TEMP TRIGGER fail_last AFTER INSERT ON fixture_outbox
      BEGIN SELECT RAISE(ABORT,'simulated storage error'); END`)
    assert.equal(attempt().error.code, 'INTERNAL')
    assert.deepEqual(snapshot(observer), before)
    assert.equal(shop.db.isTransaction, false)
    shop.db.exec('DROP TRIGGER fail_last; PRAGMA busy_timeout=20')
    observer.db.exec('BEGIN IMMEDIATE')
    try { assert.equal(attempt().error.code, 'UNAVAILABLE') }
    finally { observer.db.exec('ROLLBACK') }
    assert.deepEqual(snapshot(observer), before)
    shop.close()
    shop = openShop(file, now)
    const result = attempt()
    assert.equal(result.ok, true)
    assert.deepEqual(attempt(), result)
    assert.deepEqual(snapshot(observer), { ...before, trade_orders: 1, trade_contacts: 1,
      trade_revisions: 1, trade_movements: before.trade_movements + 2, fixture_outbox: 1,
      core_results: before.core_results + 1, core_log: before.core_log + 1 })
    const c = observer.context(owner)
    assert.equal(c.s.trade.stock(c, 'a').reserved, 1)
    assert.equal(c.s.trade.stock(c, 'b').reserved, 2)
    assert.deepEqual(shop.db.prepare('PRAGMA foreign_key_check').all(), [])
    assert.equal(shop.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  } finally {
    observer.close()
    shop.close()
  }
})

test('С10 · ошибка на второй строке кассы и выдачи не оставляет продажу или движение', t => {
  const shop = openShop(':memory:', now)
  t.after(() => shop.close())
  put(shop, 'a', 1)
  put(shop, 'b', 2)
  shop.db.exec(`CREATE TEMP TRIGGER fail_line AFTER INSERT ON trade_sale_lines WHEN NEW.variantId='b'
    BEGIN SELECT RAISE(ABORT,'simulated failure on second line'); END`)
  const before = snapshot(shop)
  assert.equal(call(shop, owner, 'stock.sell', { lines: input.lines }).error.code, 'INTERNAL')
  assert.deepEqual(snapshot(shop), before)
  const { id, version } = ok(shop, user, 'order.create', input).order
  const { order } = ok(shop, owner, 'order.change', {
    id, version, action: 'agree', agreedAt: '2027-02-15T12:00:00Z'
  })
  const complete = { id, version: order.version, action: 'complete', consent: true }
  const pending = snapshot(shop)
  const key = randomUUID()
  assert.equal(call(shop, owner, 'order.change', complete, key).error.code, 'INTERNAL')
  assert.deepEqual(snapshot(shop), pending)
  assert.deepEqual(ok(shop, owner, 'order.get', { id }).order, order)
  shop.db.exec('DROP TRIGGER fail_line')
  assert.equal(ok(shop, owner, 'order.change', complete, key).order.status, 'sold')
  assert.equal(snapshot(shop).trade_sales, 1)
  assert.equal(snapshot(shop).trade_sale_lines, 2)
})

test('С8 · отмена двух строк в пути, сбой второй строки возврата, отдельные решения и чужой резерв', t => {
  const shop = openShop(':memory:', now)
  t.after(() => shop.close())
  put(shop, 'a', 2)
  put(shop, 'b', 2)
  const c = shop.context(owner)
  const stock = id => c.s.trade.stock(c, id)
  const change = (order, action, fields = {}) => ok(shop, owner, 'order.change',
    { id: order.id, version: order.version, action, ...fields }).order
  const { order } = ok(shop, user, 'order.create', input)
  const other = ok(shop, buyer('other'), 'order.create', { ...input, lines: [line('a')] }).order
  const agreed = change(order, 'agree', { agreedAt: '2027-02-15T12:00:00Z' })
  const returning = change(change(agreed, 'dispatch'), 'cancel', { reason: 'Отказ в пути' })
  const back = { id: order.id, version: returning.version, action: 'receiveBack' }
  const key = randomUUID()
  const before = snapshot(shop)
  shop.db.exec(`CREATE TEMP TRIGGER fail_return AFTER INSERT ON trade_returns WHEN NEW.variantId='b'
    BEGIN SELECT RAISE(ABORT,'simulated intake failure'); END`)
  assert.equal(call(shop, owner, 'order.change', back, key).error.code, 'INTERNAL')
  assert.deepEqual(snapshot(shop), before)
  assert.deepEqual(stock('a'), { physical: 1, reserved: 1, isolated: 0, transit: 1, free: 0 })
  assert.deepEqual(stock('b'), { physical: 0, reserved: 0, isolated: 0, transit: 2, free: 0 })
  shop.db.exec('DROP TRIGGER fail_return')
  const saved = ok(shop, owner, 'order.change', back, key)
  assert.equal(saved.order.status, 'cancelled')
  const { contact, ...snapshotOrder } = saved.order
  assert.equal(contact, input.contact)
  assert.deepEqual(ok(shop, owner, 'order.change', back, key).order, snapshotOrder)
  assert.equal(call(shop, owner, 'order.change', back).error.code, 'CONFLICT')
  const { items } = ok(shop, owner, 'stock.pending')
  assert.equal(items.length, 2)
  for (const { returnId, variantId } of items) {
    assert.equal(stock(variantId).free, 0)
    ok(shop, owner, 'stock.inspect', { returnId, action: variantId === 'a' ? 'discard' : 'release', reason: 'Осмотр' })
  }
  assert.deepEqual(stock('a'), { physical: 1, reserved: 1, isolated: 0, transit: 0, free: 0 })
  assert.deepEqual(stock('b'), { physical: 2, reserved: 0, isolated: 0, transit: 0, free: 2 })
  assert.equal(ok(shop, owner, 'order.get', { id: other.id }).order.status, 'new')
  assert.deepEqual(c.s.trade.sales(c, now(), now()+1), [])
})

test('С10 · закрытый канал и скрытая строка запрещают прямой запрос, повтор и отложенную выдачу', t => {
  const shop = openShop(':memory:', now)
  t.after(() => shop.close())
  put(shop, 'a', 2)
  put(shop, 'b', 4)
  const key = randomUUID()
  const { order } = ok(shop, user, 'order.create', input, key)
  const event = JSON.parse(shop.db.prepare('SELECT payload FROM fixture_outbox').get().payload)
  const c = shop.context(user)
  const service = c.s.trade
  assert.equal(service.eventCurrent(c, event), true)
  shop.db.exec("UPDATE fixture_goods SET published=0 WHERE id='b'")
  assert.deepEqual(ok(shop, user, 'order.mine').orders, [])
  assert.equal(call(shop, user, 'order.get', { id: order.id }).error.code, 'NOT_FOUND')
  assert.equal(call(shop, user, 'order.create', input, key).error.code, 'NOT_FOUND')
  assert.equal(service.eventCurrent(c, event), false)
  shop.db.exec("UPDATE fixture_goods SET published=1; INSERT INTO fixture_goods VALUES('other',1000,1,0,'unknown')")
  for (const attemptKey of [key, randomUUID()]) {
    assert.equal(call(shop, user, 'order.create', input, attemptKey).error.code, 'CHANNEL_CLOSED')
  }
  assert.equal(service.eventCurrent(c, event), false)
  assert.deepEqual(service.own(c, user.id), [])
  assert.equal(ok(shop, owner, 'order.queue').orders.length, 1)
  assert.equal(service.stock(c, 'a').free, 1)
})

test('С10 · офлайн-адаптер, ошибка доставки после COMMIT и единый остаток каталога и отчёта', async t => {
  const shop = createShop({ file: ':memory:', mode: 'demo', now, modules: { goods, trade, store, telegram } })
  t.after(() => shop.close())
  shop.seed()
  const clientId = 700000001
  const actor = buyer('tg:' + clientId, 'mini')
  const local = async update => {
    const { body } = await shop.adapter.handle({ shop, path: '/local/telegram', body: { type: 'update', update } }, {})
    assert.equal(body.ok, true)
    return body.data.reply
  }
  const chat = { id: clientId, type: 'private' }
  const from = { id: clientId, is_bot: false }
  const ask = await local({ update_id: 1, message: { chat, from, text: '/notify' } })
  await local({ update_id: 2, callback_query: {
    id: 'consent-test', message: { chat }, from, data: ask.buttons[0][0].data
  } })
  const p = ok(shop, owner, 'goods.list', { limit: 50 }).items.find(item => item.stock.free >= 3)
  const offer = { variantId: p.id, qty: 2, price: p.price, version: p.version }
  const { order } = ok(shop, actor, 'order.create', { ...input, lines: [offer] })
  const visible = () => ok(shop, actor, 'catalog.item', { seriesId: p.seriesId, variantId: p.id })
    .variants.find(x => x.id === p.id).free
  assert.equal(visible(), p.stock.free - 2)
  let attempts = 0
  const offline = { env: {}, send: async () => { attempts++; throw new Error('offline') } }
  await shop.adapter.pump(shop, offline)
  await shop.adapter.pump(shop, offline)
  assert.equal(attempts, 1)
  assert.equal(ok(shop, owner, 'telegram.status').unknown, 1)
  assert.equal(ok(shop, actor, 'order.get', { id: order.id }).order.status, 'new')
  ok(shop, owner, 'stock.sell', { lines: [{ ...offer, qty: 1 }] })
  assert.equal(visible(), p.stock.free - 3)
  const report = ok(shop, owner, 'report.demand', {
    from: '2027-02-15T00:00:00Z', to: '2027-02-16T00:00:00Z'
  }).items.find(x => x.variantId === p.id)
  assert.equal(report.sold, 1)
  assert.equal(report.amount, p.price)
  assert.equal(report.free, visible())
  ok(shop, actor, 'order.change', { id: order.id, version: order.version, action: 'cancel', reason: 'Отказ' })
  assert.equal(visible(), p.stock.free - 1)
})

test('Приёмка · документ и строка уникальны, уведомляется только выход из нуля', t => {
  const shop = openShop(':memory:', now)
  t.after(() => shop.close())
  const args = { id: 'a', qty: 4, receiptId: 'delivery', row: 8, amount: 75000 }
  ok(shop, owner, 'fixture.put', args)
  assert.equal(call(shop, owner, 'fixture.put', args).error.code, 'DUPLICATE')
  assert.equal(call(shop, owner, 'fixture.put', { ...args, id: 'b' }).error.code, 'DUPLICATE')
  const movements = () => shop.db.prepare('SELECT physical,cost FROM trade_movements ORDER BY seq').all()
  assert.equal(movements().length, 1)
  assert.equal(movements()[0].cost / movements()[0].physical, 18750)
  ok(shop, owner, 'fixture.put', { ...args, row: 9 })
  const arrivals = () => shop.db.prepare("SELECT count(*) n FROM fixture_arrivals WHERE kind='restock'").get().n
  assert.equal(arrivals(), 1)
  ok(shop, owner, 'stock.sell', { lines: [line('a', 8)] })
  put(shop, 'a', 2)
  assert.equal(arrivals(), 2)
  assert.throws(() => shop.db.exec('UPDATE trade_movements SET physical=0'))
  assert.throws(() => shop.db.exec('DELETE FROM trade_movements'))
  const c = shop.context(job)
  assert.equal(c.s.trade.stock(c, 'a').free, 2)
})
