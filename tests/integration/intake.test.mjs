import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { demo } from './server.mjs'
import { client } from './client.mjs'
import { headers, row, workbook } from '../goods/workbook.mjs'

const source = process.env.SHOP_INVOICE_PATH

test('Закрытая установка. Фасовка, два подтверждения и запрет публичных каналов', async t => {
  const { origin, desk } = await demo(t, 'init')
  // One isolated closed installation, never a Telegram test payload.
  const bytes = source ? await readFile(source) : workbook(row(7, headers) +
    row(8, ['X', 'Картридж с испарителем Проба Грань SERIES 3ML COREX 3.0 0.4ohm [4шт в упаковке] (3 ML)', 2, 'шт', 750, 1500]))
  const input = { fileBase64: bytes.toString('base64'), sourceId: 'Сверка', number: '23-12', date: '2026-12-23' }
  const { draftId, version, rows, totals } = await desk.call('receipt.preview', input)
  const result = [totals.rowCount, totals.docQty, totals.stockQty, totals.amount]
  assert.deepEqual(result, source ? [17, 28, 37, 1020000] : [1, 2, 8, 150000])
  const packs = rows.filter(row => row.factor === 4)
  assert.deepEqual(packs.map(r => [r.docQty * r.factor, r.unitCost / r.factor]), source
    ? [[8, 18750], [4, 18750]] : [[8, 18750]])
  assert.equal((await desk.call('goods.list')).total, 0)
  const accept = confirmed => ({ draftId, version, rows: rows.map(r => ({ ...r, confirmed })) })
  assert.equal((await desk.request('receipt.accept', accept(false))).ok, false)
  const hits = await Promise.all([true, true].map(v => desk.request('receipt.accept', accept(v))))
  assert.equal(hits.filter(r => r.ok).length, 1)
  const { items } = await desk.call('goods.list')
  assert.equal(items.length, totals.rowCount)
  assert.equal(items.reduce((sum, p) => sum + p.stock.physical, 0), totals.stockQty)
  assert.ok(items.every(p => !p.published && p.price === null))
  if (source) {
    const bottles = items.filter(p => p.categoryId === 'liquid')
    assert.deepEqual([new Set(bottles.map(p => p.seriesId)).size, bottles.length,
      bottles.reduce((sum, p) => sum + p.stock.free, 0)], [7, 13, 22])
  }
  assert.equal((await client(origin).request('session.get')).ok, false)
  const local = await fetch(origin + '/local/telegram', {
    method: 'POST', headers: { 'content-type': 'application/json', Origin: origin },
    body: JSON.stringify({ type: 'mini', request: { action: 'session.get', input: {} } })
  })
  assert.equal(local.ok, false)
  assert.equal((await fetch(origin + '/mini/')).ok, false)
  assert.equal((await fetch(origin + '/mini/index.html')).ok, false)
})
