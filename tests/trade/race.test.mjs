import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import test from 'node:test'
import { Worker } from 'node:worker_threads'
import { buyer, line, makeFile, ok, openShop, owner, put } from './fixture.mjs'

const start = Date.parse('2027-01-12T10:00:00Z')
const agreedAt = new Date(start + 3_600_000).toISOString()
const job = { id: 'clock', role: 'system', channel: 'job' }

async function concurrent(file, at, requests) {
  const size = Math.min(requests.length, 8)
  const rounds = Math.ceil(requests.length / size)
  const barriers = new Int32Array(new SharedArrayBuffer(rounds * Int32Array.BYTES_PER_ELEMENT))
  const pool = Array.from({ length: size }, () => [])
  for (const [i, request] of requests.entries()) {
    const parties = Math.min(size, requests.length - Math.floor(i / size) * size)
    pool[i % size].push({ parties, request: [...request, randomUUID()] })
  }

  const workers = []
  try {
    const results = await Promise.all(pool.map(async jobs => {
      const worker = new Worker(new URL('./race-worker.mjs', import.meta.url), {
        workerData: { file, start, at, jobs, barriers },
      })
      workers.push(worker)
      const [replies] = await once(worker, 'message')
      return replies
    }))
    return requests.map((_, i) => results[i % size][Math.floor(i / size)])
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()))
  }
}

function winner(replies, code = 'OUT_OF_STOCK') {
  assert.equal(replies.filter(r => r.ok).length, 1, JSON.stringify(replies))
  for (const reply of replies) if (!reply.ok) assert.equal(reply.error.code, code)
  return replies.findIndex(r => r.ok)
}

function scenario(name, quantities, run) {
  test(name, async t => {
    const file = makeFile(t)
    let now = start
    const shop = openShop(file, () => now)
    try {
      for (const [id, qty] of Object.entries(quantities)) put(shop, id, qty)
      const termsVersion = shop.context(owner).config.version
      const create = (actor, ...lines) => [actor, 'order.create', {
        lines, termsVersion, contact: 'Тестовый контакт',
      }]
      const send = (...request) => ok(shop, ...request)
      const stock = (id, physical, reserved, isolated = 0, transit = 0) => {
        const c = shop.context(owner)
        const balance = c.s.trade.stock(c, id)
        assert.deepEqual(balance, {
          physical, reserved, isolated, transit, free: physical - reserved - isolated,
        }, id)
        const { items } = send(owner, 'stock.history', { variantId: id })
        for (const field of ['physical', 'reserved', 'isolated', 'transit']) {
          assert.equal(items.reduce((sum, item) => sum + item.delta[field], 0), balance[field], id)
        }
      }
      const race = (...requests) => concurrent(file, now, requests)
      await run({ create, send, stock, race, setTime: ms => { now = ms } })
    } finally {
      shop.close()
    }
  })
}

function change(order, action, extra = {}, actor = owner) {
  return [actor, 'order.change', { id: order.id, version: order.version, action, ...extra }]
}

for (const [qty, clients, perOrder, accepted] of [
  [1, 2, 1, 1], [1, 100, 1, 1], [2, 5, 1, 2], [3, 2, 2, 1],
]) {
  scenario(`С2 · запас ${qty}, ${clients} покупателей по ${perOrder}, web и mini`,
    { main: qty, sibling: 4 }, async ({ create, send, stock, race }) => {
      const requests = Array.from({ length: clients }, (_, i) =>
        create(buyer(`buyer-${i}`, i % 2 ? 'mini' : 'web'), line('main', perOrder)))
      const replies = await race(...requests)
      const booked = replies.filter(r => r.ok).map(r => r.data.order.id)
      assert.equal(booked.length, accepted)
      for (const reply of replies) if (!reply.ok) assert.equal(reply.error.code, 'OUT_OF_STOCK')
      const { orders } = send(owner, 'order.queue')
      assert.deepEqual(orders.map(o => o.id).sort(), booked.sort())
      stock('main', qty, accepted * perOrder)
      stock('sibling', 4, 0)
    })
}

scenario('С3 · обратный порядок общих строк, проигравший набор не оставляет бронь',
  { common: 2, left: 1, right: 1, last: 1 }, async ({ create, send, stock, race }) => {
    const replies = await race(
      create(buyer('left'), line('common'), line('left'), line('last')),
      create(buyer('right'), line('last'), line('right'), line('common')),
    )
    const index = winner(replies)
    const { orders } = send(owner, 'order.queue')
    assert.deepEqual(orders.map(o => o.id), [replies[index].data.order.id])
    stock('common', 2, 1)
    stock('last', 1, 1)
    stock('left', 1, 1 - index)
    stock('right', 1, index)
  })

scenario('С3 · касса, списание и заявка делят последнюю свободную единицу',
  { main: 2 }, async ({ create, send, stock, race }) => {
    const { order } = send(...create(buyer('earlier'), line('main')))
    const index = winner(await race(
      [owner, 'stock.sell', { lines: [line('main')] }],
      [owner, 'stock.adjust', { action: 'writeoff', variantId: 'main', qty: 1, reason: 'Брак' }],
      create(buyer('later'), line('main')),
    ))
    const count = index === 2 ? 2 : 1
    stock('main', count, count)
    const { orders } = send(owner, 'order.queue')
    assert.equal(orders.length, count)
    assert.ok(orders.some(o => o.id === order.id && o.status === 'new' && o.version === order.version))
    assert.equal(send(owner, 'stock.sales').sales.length, index === 0 ? 1 : 0)
  })

scenario('С9 · два кассира принимают один частичный возврат, затем возвращают оставшуюся штуку',
  { main: 2 }, async ({ send, race, stock }) => {
    const { saleId } = send(owner, 'stock.sell', { lines: [line('main', 2)] })
    const input = { saleId, variantId: 'main', qty: 1, reason: 'Осмотр', expectedReturned: 0 }
    const request = [owner, 'stock.return', input]
    winner(await race(request, request), 'CONFLICT')
    stock('main', 1, 0, 1)
    const { lines } = send(owner, 'stock.sales').sales[0]
    assert.equal(lines[0].returned, 1)
    send(owner, 'stock.return', { ...input, expectedReturned: lines[0].returned })
    stock('main', 2, 0, 2)
    assert.equal(send(owner, 'stock.pending').items.length, 2)
  })

scenario('С7 · согласование и отмена покупателем по одной версии',
  { main: 3 }, async ({ create, send, stock, race }) => {
    const actor = buyer('client')
    const { order } = send(...create(actor, line('main', 3)))
    const index = winner(await race(
      change(order, 'agree', { agreedAt }),
      change(order, 'cancel', { reason: 'Отказ покупателя' }, actor),
    ), 'CONFLICT')
    const current = send(owner, 'order.get', { id: order.id }).order
    assert.equal(current.version, order.version + 1)
    assert.equal(current.status, index === 0 ? 'agreed' : 'cancelled')
    stock('main', 3, index === 0 ? 3 : 0)
  })

scenario('С7 · по истечении срока согласование не опережает обработку таймера',
  { main: 1 }, async ({ create, send, stock, race, setTime }) => {
    const { order } = send(...create(buyer('client'), line('main')))
    const deadline = Date.parse(order.expiresAt)
    assert.ok(deadline > start)
    setTime(deadline + 1)
    const [agree, tick] = await race(
      change(order, 'agree', { agreedAt: new Date(deadline + 3_600_000).toISOString() }),
      [job, 'trade.tick', {}],
    )
    assert.equal(agree.ok, false)
    assert.ok(['CONFLICT', 'INVALID_STATE'].includes(agree.error.code), JSON.stringify(agree))
    assert.equal(tick.ok, true, JSON.stringify(tick.error))
    assert.equal(tick.data.expired, 1)
    const current = send(owner, 'order.get', { id: order.id }).order
    assert.equal(current.status, 'expired')
    assert.equal(current.version, order.version + 1)
    stock('main', 1, 0)
  })

scenario('С8 · отмена и выезд по одной версии, встречные решения при осмотре',
  { main: 2 }, async ({ create, send, stock, race }) => {
    function agreedOrder(id) {
      const { order } = send(...create(buyer(id), line('main', 2)))
      return send(...change(order, 'agree', { agreedAt })).order
    }
    const order = agreedOrder('client')
    const index = winner(await race(
      change(order, 'dispatch'),
      change(order, 'cancel', { reason: 'Отмена до выезда' }),
    ), 'CONFLICT')
    let current = send(owner, 'order.get', { id: order.id }).order
    assert.equal(current.version, order.version + 1)
    assert.equal(current.status, index === 0 ? 'transit' : 'cancelled')
    if (index === 1) {
      stock('main', 2, 0)
      // Проверка возврата должна выполняться при любом порядке захвата блокировки.
      current = send(...change(agreedOrder('next'), 'dispatch')).order
    }
    stock('main', 0, 0, 0, 2)
    const returning = send(...change(current, 'cancel', { reason: 'Отказ в пути' })).order
    assert.equal(returning.status, 'returning')
    stock('main', 0, 0, 0, 2)
    assert.equal(send(...change(returning, 'receiveBack')).order.status, 'cancelled')
    stock('main', 2, 0, 2)
    const { items } = send(owner, 'stock.pending')
    assert.equal(items.length, 1)
    assert.equal(items[0].qty, 2)
    const inspect = action => [owner, 'stock.inspect', {
      returnId: items[0].returnId, action, reason: 'Результат проверки',
    }]
    const decision = winner(await race(inspect('release'), inspect('discard')), 'INVALID_STATE')
    stock('main', decision === 0 ? 2 : 0, 0)
    assert.deepEqual(send(owner, 'stock.pending').items, [])
    assert.deepEqual(send(owner, 'stock.sales').sales, [])
  })
