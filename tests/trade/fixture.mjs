import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createShop } from '../../server/core/index.mjs'
import * as trade from '../../server/trade/index.mjs'

export const owner = { id: 'owner', role: 'owner', channel: 'desk' }
export const job = { id: 'scheduler', role: 'system', channel: 'job' }
export const buyer = (id, channel = 'web') => ({ id, role: 'buyer', channel })
export const line = (variantId, qty = 1) => ({ variantId, qty, price: 1000, version: 1 })

export function makeFile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shop-trade-'))
  const file = join(dir, 'test.sqlite')
  t.after(() => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(file + suffix, { force: true })
    rmdirSync(dir)
  })
  return file
}

export function call(shop, actor, action, input = {}, key = randomUUID()) {
  return shop.invoke(actor, { action, input, key })
}

export function ok(...args) {
  const response = call(...args)
  assert.equal(response.ok, true, JSON.stringify(response.error))
  return response.data
}

// Only the neighbouring modules are substituted. All participants use the real
// dispatcher, migrations, time, access, transaction and idempotency logic.
const goods = {
  schema: 'CREATE TABLE fixture_goods(id TEXT PRIMARY KEY,price INTEGER,version INTEGER,published INTEGER,kind TEXT)',
  services: {
    get(c, id) {
      const row = c.db.prepare('SELECT * FROM fixture_goods WHERE id=?').get(id)
      return row && { ...row, title: 'Блокнот', label: id, seriesId: 'paper-series',
        categoryId: 'paper', attrs: { format: 'A5' }, published: !!row.published }
    },
    channelSafe(c) {
      return !c.db.prepare("SELECT 1 FROM fixture_goods WHERE kind!='safe'").get()
    }
  },
  actions: {
    'fixture.put': { access: 'receive', write: true, run(c, { id, qty, receiptId, row, amount }) {
      c.db.prepare("INSERT OR IGNORE INTO fixture_goods VALUES (?,1000,1,1,'safe')").run(id)
      return { stock: qty === 0 ? c.s.trade.stock(c, id) :
        c.s.trade.receive(c, { receiptId, row, variantId: id, qty, amount }) }
    } }
  }
}
const store = {
  schema: 'CREATE TABLE fixture_arrivals(variantId TEXT, kind TEXT, eventId TEXT UNIQUE)',
  actions: {},
  services: { arrive(c, id, kind, eventId) {
    c.db.prepare('INSERT INTO fixture_arrivals VALUES(?,?,?)').run(id, kind, eventId)
  } }
}
const telegram = {
  schema: 'CREATE TABLE fixture_outbox(payload TEXT)',
  actions: {},
  services: { enqueue(c, event) {
    c.db.prepare('INSERT INTO fixture_outbox VALUES(?)').run(JSON.stringify(event))
  } }
}

export function openShop(file = ':memory:', now = Date.now, ownerPassword) {
  return createShop({ file, mode: 'demo', now, ownerPassword, modules: { goods, trade, store, telegram } })
}

export function put(shop, id, qty) {
  return ok(shop, owner, 'fixture.put', { id, qty, receiptId: randomUUID(), row: 1, amount: 500 * qty })
}
