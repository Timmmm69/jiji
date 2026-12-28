import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { client, line, reservation } from './client.mjs'
import { demo } from './server.mjs'
import { reviewLines } from '../../public/desk/orders.mjs'
import { ticket } from '../../public/desk/stock.mjs'

test('Админка сверяет цену при увеличении брони и печатает подтверждённый состав продажи', async t => {
  const { origin, desk } = await demo(t)
  const web = client(origin)
  const session = await web.call('session.get')
  const p = (await web.call('catalog.search')).items.map(row=>row.variant).find(v=>v.free>=6)
  const { order } = await web.call('order.create', reservation(session, line(p, 3)))
  const { product } = await desk.call('goods.price', { id:p.id, price:p.price+700, version:p.version })
  const { items } = await desk.call('goods.list', { ids:[p.id, 'missing'] })
  assert.deepEqual(items.map(i=>i.id), [p.id])
  for (const ids of [[], [null], Array(51).fill(p.id)]) {
    assert.equal((await desk.request('goods.list',{ids})).error?.code, 'VALIDATION')
  }
  const review = reviewLines(order, [line(items[0], 4)])
  assert.equal(review.total, 4*product.price)
  const { order: amended } = await desk.call('order.change', {
    id:order.id, version:order.version, action:'amend', lines:review.payload,
    reason:'Покупатель согласовал увеличение', consent:true
  })
  assert.equal(amended.total, review.total)
  const cart = [{ ...items[0], qty:1 }]
  const confirmed = ticket(cart)
  const sale = desk.call('stock.sell', {lines:confirmed.lines})
  cart[0].qty=3
  cart.length=0
  const {saleId,total} = await sale
  const record = (await desk.call('stock.sales',{q:saleId})).sales[0]
  assert.deepEqual(confirmed.receiptLines,record.lines.map(({title,qty,price})=>({title,qty,price})))
  assert.equal(confirmed.receiptLines[0].qty,1)
  assert.equal(total,confirmed.total)
})

test('Потерянный чек, повторная сверка и следующий покупатель с тем же составом', async t => {
  const { desk, origin, password } = await demo(t)
  const p = (await desk.call('goods.list')).items.find(row=>row.stock.free>=3 && row.price)
  const input = {lines:[line(p,1)]}
  const key = randomUUID()
  const first = await desk.call('stock.sell',input,key)
  const fresh = client(origin,true)
  await fresh.login(password)
  for(let i=0;i<2;i++) {
    const {sale} = await fresh.call('stock.recover',{},key)
    assert.equal(sale.saleId,first.saleId)
    assert.equal(sale.number,'0001')
    assert.equal(sale.lines[0].qty,1)
  }
  const stopped = randomUUID()
  assert.equal((await fresh.call('stock.recover',{},stopped)).sale,null)
  assert.equal((await desk.request('stock.sell',input,stopped)).error.code,'KEY_REUSED')
  const second = await fresh.call('stock.sell',input,randomUUID())
  assert.notEqual(second.saleId,first.saleId)
  assert.equal((await fresh.call('stock.sales')).sales.length,2)
  assert.equal((await fresh.call('goods.list',{id:p.id})).items[0].stock.free,p.stock.free-2)
})
