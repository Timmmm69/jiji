import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { buyer, call, job, line, makeFile, ok, openShop, owner, put } from './fixture.mjs'

const start = Date.parse('2027-01-08T16:00:00Z') // Friday
const agreedAt = '2027-01-08T17:00:00.000Z'
const client = buyer('tg:10001', 'mini')
const other = buyer('tg:10002', 'mini')
const contact = 'Контакт для проверки'
const request = { termsVersion: 1, contact, lines: [line('a', 3)] }
const reason = 'Согласовано по заявке'
const change = (order, action, data = {}) => ({ id: order.id, version: order.version, action, ...data })
const stock = (shop, id = 'a') => shop.context(owner).s.trade.stock(shop.context(owner), id)
const events = shop => shop.db.prepare('SELECT payload FROM fixture_outbox ORDER BY rowid').all()
  .map(row => JSON.parse(row.payload))
const current = (shop, event) => {
  const c = shop.context(client)
  return c.s.trade.eventCurrent(c, event)
}

function setup(t, qty = 5, now = () => start) {
  const shop = openShop(':memory:', now)
  t.after(() => shop.close())
  put(shop, 'a', qty)
  return shop
}

function reject(reply, code) {
  assert.equal(reply.ok, false)
  assert.equal(reply.error.code, code, JSON.stringify(reply.error))
  return reply.error.details
}

test('С4 · десять повторов, перезапуск, приватность, отзыв сотрудника, повтор выдачи', t => {
  const file = makeFile(t)
  const password = randomUUID()
  const key = randomUUID()
  const body = { ...request, lines: [line('a', 3), line('b')] }
  let shop = openShop(file, () => start, password)
  try {
    put(shop, 'a', 12)
    put(shop, 'b', 10)
    // Simulate a lost reply after commit.
    call(shop, client, 'order.create', body, key)
    shop.close()
    shop = openShop(file, () => start)
    const [first] = ok(shop, client, 'order.mine').orders
    assert.ok(first)
    for (let i = 0; i < 10; i++)
      assert.deepEqual(ok(shop, client, 'order.create', body, key).order, first)
    assert.equal(first.number, '0001')
    assert.equal(first.total, 4000)
    assert.equal(first.contact, undefined)
    assert.equal(ok(shop, owner, 'order.queue', { q: contact }).orders[0].contact, contact)
    assert.equal(ok(shop, owner, 'order.queue', { status: 'new' }).orders.length, 1)
    assert.equal(ok(shop, other, 'order.mine').orders.length, 0)
    assert.deepEqual(reject(call(shop, other, 'order.get', { id: first.id }, key), 'NOT_FOUND'), {})
    reject(call(shop, other, 'order.change', change(first, 'cancel', { reason })), 'NOT_FOUND')
    reject(call(shop, client, 'order.change', change(first, 'agree', { agreedAt })), 'FORBIDDEN')
    reject(call(shop, client, 'order.create', { ...body, lines: [line('a')] }, key), 'KEY_REUSED')
    assert.equal(events(shop).length, 1)
    for (const variantId of ['a','b']) {
      const history = ok(shop, owner, 'stock.history', { variantId }).items
      assert.equal(history.filter(x => x.type === 'reserve').length, 1)
    }
    const login = 'operator-trade'
    const { token } = ok(shop, owner, 'team.invite', { login, role: 'seller', rights: [], password })
    ok(shop, { id: 'guest', role: 'guest', channel: 'desk' }, 'auth.accept', { login, token, password: randomUUID() })
    const { id } = ok(shop, owner, 'team.list').users.find(u => u.login === login)
    const seller = { id, role: 'seller', channel: 'desk' }
    const agreed = ok(shop, seller, 'order.change', change(first, 'agree', { agreedAt })).order
    const command = change(agreed, 'complete', { consent: true })
    const completionKey = randomUUID()
    const sold = ok(shop, seller, 'order.change', command, completionKey).order
    assert.equal(sold.total, 4000)
    const copy = ok(shop, seller, 'order.change', command, completionKey).order
    assert.equal(copy.saleId, sold.saleId)
    assert.equal(copy.contact, undefined)
    reject(call(shop, seller, 'order.change', command), 'CONFLICT')
    ok(shop, owner, 'team.update', { id, active: false, rights: [], password })
    reject(call(shop, seller, 'order.change', command, completionKey), 'UNAUTHORIZED')
    assert.equal(stock(shop).physical, 9)
    assert.equal(stock(shop, 'b').physical, 9)
    assert.deepEqual(events(shop).map(e => e.type), ['order.created', 'order.agreed', 'order.sold'])
    assert.equal(ok(shop, owner, 'stock.sales').sales.length, 1)
    for (const table of ['trade_orders','trade_revisions','trade_movements','fixture_outbox','core_results','core_log']) {
      const rows = shop.db.prepare('SELECT * FROM ' + table).all()
      assert.equal(JSON.stringify(rows).includes(contact), false, table)
    }
  } finally { shop.close() }
})

test('С5 · цена, версия условий, скрытый вариант, дефицит и переполнение проверяются до брони', t => {
  const shop = setup(t)
  put(shop, 'b', 1)
  const create = lines => call(shop, client, 'order.create', { ...request, lines })
  reject(call(shop, client, 'order.create', { ...request, termsVersion: 2 }), 'CONFLICT')
  for (const qty of [0, -1, 0.5, 100001, '2', null]) reject(create([line('a', qty)]), 'VALIDATION')
  for (const lines of [null, [], [null], [line('a'), line('a')], Array(51).fill(line('a'))])
    reject(create(lines), 'VALIDATION')
  for (const field of ['price', 'version']) reject(create([{ ...line('a'), [field]: 1.1 }]), 'VALIDATION')
  reject(create([line('a'), line('b', 2)]), 'OUT_OF_STOCK')
  shop.db.exec("UPDATE fixture_goods SET price=1300,version=2 WHERE id='a'")
  assert.deepEqual(reject(create([line('a')]), 'OFFER_CHANGED').lines,
    [{ variantId: 'a', price: 1300, free: 5, version: 2 }])
  const fresh = { ...line('a'), price: 1300, version: 2 }
  shop.db.exec("UPDATE fixture_goods SET published=0 WHERE id='b'")
  assert.deepEqual(reject(create([fresh, line('b')]), 'NOT_FOUND'), {})
  shop.db.exec("UPDATE fixture_goods SET price=9007199254740991,version=3 WHERE id='a'")
  const max = { ...fresh, price: Number.MAX_SAFE_INTEGER, version: 3 }
  reject(create([{ ...max, qty: 2 }]), 'VALIDATION')
  shop.db.exec("UPDATE fixture_goods SET published=1 WHERE id='b'")
  reject(create([max, line('b')]), 'VALIDATION')
  assert.equal(ok(shop, owner, 'order.queue').orders.length, 0)
  assert.equal(stock(shop).reserved, 0)
  assert.deepEqual(events(shop), [])
  shop.db.exec("UPDATE fixture_goods SET price=1300,version=2 WHERE id='a'")
  const order = ok(shop, client, 'order.create', { ...request, lines: [fresh] }).order
  shop.db.exec("UPDATE fixture_goods SET price=1900,version=3 WHERE id='a'")
  const agreed = ok(shop, owner, 'order.change', change(order, 'agree', { agreedAt })).order
  reject(call(shop, owner, 'order.change', change(agreed, 'complete')), 'VALIDATION')
  const sold = ok(shop, owner, 'order.change', change(agreed, 'complete', { consent: true })).order
  assert.equal(sold.total, 1300)
  assert.equal(ok(shop, owner, 'stock.sales').sales[0].lines[0].price, 1300)
})

for (const closed of [false, true]) {
  test('С6 · рабочие пороги, точное истечение и опоздавший таймер, выходной в понедельник — ' + closed, t => {
    let now = start
    const shop = setup(t, 6, () => now)
    let termsVersion = 1
    if (closed) {
      const { published, revision } = ok(shop, owner, 'settings.get')
      published.schedule.closed = ['2027-01-11']
      const saved = ok(shop, owner, 'settings.save', { config: published, revision })
      termsVersion = ok(shop, owner, 'settings.publish', { revision: saved.revision, reason }).published.version
    }
    const { order } = ok(shop, client, 'order.create', { ...request, termsVersion })
    const day = closed ? '2027-01-12' : '2027-01-11'
    assert.equal(order.expiresAt, day + 'T16:00:00.000Z')
    const [created] = events(shop)
    assert.equal(current(shop, created), true)
    assert.equal(current(shop, { ...created, userId: other.id }), false)
    const tick = () => ok(shop, job, 'trade.tick')
    now = Date.parse(day + 'T12:00:00Z') - 1
    assert.deepEqual(tick(), { expired: 0, reminded: 0 })
    now++
    assert.deepEqual(tick(), { expired: 0, reminded: 1 })
    const reminder = events(shop)[1]
    assert.equal(reminder.type, 'order.reminder')
    assert.equal(current(shop, reminder), true)
    assert.equal(current(shop, created), false)
    assert.deepEqual(tick(), { expired: 0, reminded: 0 })
    now = Date.parse(order.expiresAt)
    assert.equal(current(shop, reminder), false)
    reject(call(shop, owner, 'order.change', change(order, 'agree', {
      agreedAt: new Date(now + 3600000).toISOString() })), 'INVALID_STATE')
    assert.deepEqual(tick(), { expired: 1, reminded: 0 })
    assert.deepEqual(tick(), { expired: 0, reminded: 0 })
    assert.equal(stock(shop).free, 6)
    assert.deepEqual(events(shop).map(e => e.type), ['order.created','order.reminder','order.expired'])
    assert.equal(current(shop, events(shop).at(-1)), true)
    ok(shop, client, 'order.create', { ...request, termsVersion })
    now += 7 * 86400000
    assert.deepEqual(tick(), { expired: 1, reminded: 0 })
    assert.equal(stock(shop).free, 6)
  })
}

test('С6 · после простоя сохраняется обещанный срок в часовом поясе магазина', t => {
  const file = makeFile(t)
  let now = Date.parse('2027-01-08T13:00:00Z')
  let shop = openShop(file, () => now)
  const publish = hours => {
    const { published: config, revision } = ok(shop, owner, 'settings.get')
    config.timezone = 'Europe/Moscow'
    config.schedule.expireHours = hours
    const saved = ok(shop, owner, 'settings.save', { config, revision })
    return ok(shop, owner, 'settings.publish', { revision: saved.revision, reason }).published.version
  }
  try {
    put(shop, 'a', 3)
    const termsVersion = publish(8)
    const { order } = ok(shop, client, 'order.create', { ...request, termsVersion })
    assert.equal(order.expiresAt, '2027-01-11T13:00:00.000Z')
    publish(12)
    shop.close()
    now = Date.parse(order.expiresAt) + 1
    shop = openShop(file, () => now)
    assert.deepEqual(ok(shop, job, 'trade.tick'), { expired: 1, reminded: 0 })
    assert.equal(stock(shop).free, 3)
    assert.deepEqual(events(shop).map(e => e.type), ['order.created','order.expired'])
    assert.deepEqual(ok(shop, job, 'trade.tick'), { expired: 0, reminded: 0 })
  } finally { shop.close() }
})

test('С7 · договорённость сохраняет резерв, замена проверяется заново и требует согласия', t => {
  let now = start
  const shop = setup(t, 3, () => now)
  put(shop, 'b', 1)
  const { order } = ok(shop, client, 'order.create', request)
  const agreed = ok(shop, owner, 'order.change', change(order, 'agree', { agreedAt })).order
  now = Date.parse(order.expiresAt) + 3600000
  assert.deepEqual(ok(shop, job, 'trade.tick'), { reminded: 0, expired: 0 })
  assert.equal(ok(shop, owner, 'order.queue', { status: 'agreed' }).orders[0].overdue, true)
  assert.equal(stock(shop).reserved, 3)
  reject(call(shop, client, 'order.change', change(agreed, 'cancel', { reason })), 'FORBIDDEN')
  const reduce = change(agreed, 'amend', { reason, lines: [{ variantId: 'a', qty: 2 }] })
  reject(call(shop, owner, 'order.change', reduce), 'VALIDATION')
  shop.db.exec("UPDATE fixture_goods SET price=2000,version=2 WHERE id='a'")
  const amended = ok(shop, owner, 'order.change', { ...reduce, consent: true }).order
  assert.equal(amended.total, 2000)
  assert.equal(stock(shop).free, 1)
  reject(call(shop, owner, 'order.change', { ...reduce, consent: true }), 'CONFLICT')
  const replace = change(amended, 'amend', { reason, consent: true, lines: [line('b')] })
  ok(shop, owner, 'stock.sell', { lines: [line('b')] })
  reject(call(shop, owner, 'order.change', replace), 'OUT_OF_STOCK')
  assert.equal(stock(shop).reserved, 2)
  assert.equal(ok(shop, client, 'order.get', { id: order.id }).order.total, 2000)
  put(shop, 'b', 1)
  const updated = ok(shop, owner, 'order.change', replace).order
  assert.equal(stock(shop).reserved, 0)
  assert.equal(stock(shop, 'b').reserved, 1)
  assert.equal(updated.total, 1000)
  assert.deepEqual(shop.db.prepare('SELECT total FROM trade_revisions WHERE orderId=? ORDER BY version')
    .all(order.id).map(x => x.total), [3000, 3000, 2000, 1000])
  assert.equal(current(shop, events(shop)[1]), false)
  assert.equal(current(shop, events(shop).at(-1)), true)
})

test('С7 · увеличение строки требует актуального предложения и подтверждённого итога', t => {
  const shop = setup(t, 5)
  const { order } = ok(shop, client, 'order.create', request)
  const amend = item => change(order, 'amend', { reason, consent: true, lines: [item] })
  reject(call(shop, owner, 'order.change', amend(line('a', 3))), 'VALIDATION')
  shop.db.exec("UPDATE fixture_goods SET version=2,price=1700 WHERE id='a'")
  for (const stale of [line('a', 4), { variantId: 'a', qty: 4 }, { ...line('a', 4), price: 1700 }]) {
    const details = reject(call(shop, owner, 'order.change', amend(stale)), 'OFFER_CHANGED')
    assert.deepEqual(details.lines, [{ variantId: 'a', price: 1700, version: 2, free: 5 }])
  }
  assert.equal(stock(shop).reserved, 3)
  assert.equal(events(shop).length, 1)
  const accepted = amend({ ...line('a', 4), price: 1700, version: 2 })
  assert.equal(ok(shop, owner, 'order.change', accepted).order.total, 6800)
  assert.equal(stock(shop).reserved, 4)
})

test('С8 · при быстрой приёмке возврата сохраняется ровно одно актуальное сообщение об отмене', t => {
  const shop = setup(t)
  let { order } = ok(shop, client, 'order.create', request)
  for (const [action, data] of [['agree', { agreedAt }], ['dispatch'], ['cancel', { reason }], ['receiveBack']])
    order = ok(shop, owner, 'order.change', change(order, action, data)).order
  const outbox = events(shop)
  assert.deepEqual(outbox.map(e => e.type), ['order.created','order.agreed','order.dispatched','order.cancelled'])
  assert.equal(order.status, 'cancelled')
  assert.deepEqual(outbox.filter(e => current(shop, e)), [outbox.at(-1)])
  assert.equal(current(shop, { ...outbox.at(-1), version: order.version }), false)
})
