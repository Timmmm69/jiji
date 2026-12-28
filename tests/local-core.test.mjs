import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { openLocal } from '../server/local.mjs'
import { createHttp } from '../server/core/http.mjs'
import { createShop } from '../server/core/index.mjs'
import { client, line } from './integration/client.mjs'
import { headers, row, workbook } from './goods/workbook.mjs'

const source = fileURLToPath(new URL('../.data/source/',import.meta.url))

function installation(t) {
  const dir = mkdtempSync(join(tmpdir(),'shop-local-'))
  let shop, server
  const options = { dir, invoice:join(source,'invoice.xlsx'), covers:join(source,'covers'), ownerPassword:randomUUID() }
  async function close() {
    if (server?.listening) {
      server.close()
      await once(server,'close')
    }
    shop?.close()
    shop = undefined
  }
  t.after(async()=>{
    await close()
    rmSync(dir,{recursive:true,force:true,maxRetries:5})
  })
  async function start(changes={}) {
    shop = openLocal({...options,...changes})
    server = createHttp(shop)
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const origin = 'http://127.0.0.1:'+server.address().port
    return {shop,origin,web:client(origin),desk:client(origin,true)}
  }
  return {options,start,close}
}

test('Локальная поставка целиком откатывается после сбоя и проводится ровно один раз', async t=>{
  const {options,start,close} = installation(t)
  assert.throws(()=>openLocal({...options,ownerPassword:''}))
  const other = join(options.dir,'other.xlsx')
  writeFileSync(other,workbook(row(7,headers)+row(8,['','Жидкость Тест [30ML 20MG] (Вкус)',1,'шт',20,20])))
  assert.throws(()=>openLocal({...options,invoice:other}),/состав начальной поставки/i)
  const file = join(options.dir,'shop.sqlite')
  const db = new DatabaseSync(file)
  try {
    db.exec("CREATE TRIGGER abort_price BEFORE UPDATE OF price ON goods_variants WHEN (SELECT count(*) FROM goods_variants WHERE published=1)>2 BEGIN SELECT RAISE(ABORT,'test failure'); END")
    assert.throws(()=>openLocal(options),/test failure/)
    assert.equal(db.prepare('SELECT seeded FROM core_install').get().seeded,0)
    for (const table of ['goods_receipts','goods_drafts','goods_variants','goods_aliases','trade_movements','core_log'])
      assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,0,table)
    db.exec('DROP TRIGGER abort_price')
  } finally { db.close() }
  const {desk,web,shop} = await start()
  await desk.login(options.ownerPassword)
  await web.call('session.get')
  const [summary] = (await desk.call('receipt.list')).items
  assert.deepEqual(summary.totals,{rowCount:17,docQty:28,stockQty:37,amount:10200_00})
  const {rows} = await desk.call('receipt.get',{draftId:summary.draftId})
  assert.ok(rows.every(r=>r.docQty*r.unitCost===r.lineTotal && r.stockQty===r.factor*r.docQty))
  const packs = rows.filter(r=>r.categoryId==='cartridge')
  assert.deepEqual(packs.map(r=>[r.factor,r.stockQty,r.stockCost]),[[4,8,187_50],[4,4,187_50]])
  const {items} = await web.call('catalog.search')
  assert.equal(items.length,10)
  const variants = items.flatMap(i=>i.variants)
  assert.equal(variants.length,17)
  assert.equal(variants.reduce((n,v)=>n+v.free,0),37)
  assert.ok(variants.every(v=>v.kind==='regulated' && v.price>0))
  assert.ok(variants.filter(v=>v.categoryId!=='cartridge').every(v=>!/^\s*(?:№|No|\d)/.test(v.label)))
  const liquids = variants.filter(v=>v.categoryId==='liquid')
  assert.equal(liquids.length,13)
  assert.equal(liquids.reduce((n,v)=>n+v.free,0),22)
  assert.ok(liquids.every(v=>v.attrs.flavor===v.label && v.attrs.volume==='30ML' && v.attrs.strength==='20MG'))
  assert.deepEqual([...new Set(liquids.map(v=>v.seriesCover))],['6','7','4','5','3','1','2'])
  const [a,b] = variants.filter(v=>v.categoryId==='cartridge')
  assert.deepEqual([a.attrs.resistance,a.free,b.attrs.resistance,b.free],['0,4',8,'0,6',4])
  assert.equal((await web.call('catalog.search',{q:'0.6 Ом'})).items[0].variant.id,b.id)
  const price = a.price+123
  await desk.call('goods.price',{id:a.id,version:a.version,price})
  await desk.call('stock.adjust',{variantId:a.id,action:'count',qty:7,reason:'Пересчёт'})
  const id = shop.installId
  await close()
  const next = await start({invoice:join(options.dir,'not-needed.xlsx')})
  assert.equal(next.shop.installId,id)
  await next.web.call('session.get')
  await next.desk.login(options.ownerPassword)
  assert.equal((await next.desk.call('receipt.list')).items.length,1)
  const current = (await next.web.call('catalog.item',{seriesId:a.seriesId})).variants
  assert.deepEqual(current.map(v=>[v.free,v.price]),[[7,price],[4,b.price]])
  const {sourceId,number,date} = summary
  const copy = await next.desk.call('receipt.preview',{sourceId,number,date,fileBase64:readFileSync(options.invoice,'base64')})
  assert.ok(copy.duplicates.some(d=>d.exact && d.same))
  assert.deepEqual(copy.rows.map(r=>r.variantId),rows.map(r=>r.variantId))
  assert.equal((await next.desk.request('receipt.accept',{draftId:copy.draftId,version:copy.version})).error.code,'DUPLICATE')
  await next.desk.call('goods.publish',{id:b.id,version:b.version,published:false})
  const visible = await next.web.call('catalog.search',{categoryId:'cartridge'})
  assert.deepEqual(visible.items[0].variants.map(v=>v.id),[a.id])
  assert.throws(()=>createShop({file,mode:'demo'}),/Другой режим/)
})

test('Локальная витрина не открывает закупки, внешние каналы и редактор гостю', async t=>{
  const {options,start} = installation(t)
  const {shop,origin,web,desk} = await start()
  assert.equal(shop.adapter,undefined)
  assert.throws(()=>createHttp(shop,{bridge:true}))
  for (const path of ['/','/admin']) assert.equal((await fetch(origin+path,{method:'HEAD'})).status,200)
  for (const path of ['/mini','/mini/','/mini/bot.html','/mini/index.html'])
    assert.equal((await fetch(origin+path)).status,403)
  for (const path of ['/.data/source/invoice.xlsx','/server/local.mjs','/owner.txt','/shop.sqlite',
    '/local-covers/8.png','/local-covers/%2e%2e%2finvoice.xlsx'])
    assert.equal((await fetch(origin+path)).status,404)
  for (let id=1;id<=7;id++) {
    const image = await fetch(origin+'/local-covers/'+id+'.png',{method:'HEAD'})
    assert.equal(image.headers.get('content-type'),'image/png')
    assert.equal(Number(image.headers.get('content-length')),readFileSync(join(options.covers,id+'.png')).length)
  }
  for (const path of ['/local/telegram','/bridge'])
    assert.equal((await fetch(origin+path,{method:'POST',headers:{origin}})).status,403)
  for (const channel of ['mini','bot']) {
    const actor = {id:'tg:42',role:'buyer',channel}
    assert.equal(shop.invoke(actor,{action:'session.get'}).error.code,'CHANNEL_CLOSED')
    assert.equal(shop.invoke(actor,{action:'catalog.search'}).error.code,'CHANNEL_CLOSED')
  }
  const session = await web.call('session.get')
  assert.equal(session.mode,'local')
  assert.equal(session.config.currency,null)
  assert.deepEqual(session.config.categories.map(c=>c.id),['liquid','plate','cartridge','device'])
  assert.doesNotMatch(JSON.stringify(session.config),/Блокнот|«Лист»|Telegram|Оплата при передаче/i)
  assert.doesNotMatch(JSON.stringify(await web.call('catalog.search')),/unitCost|stockCost|lineTotal|docQty|receiptId|sourceId|fileBase64/)
  assert.equal((await web.request('session.get',{},undefined,{Origin:'http://localhost:1'})).error.code,'FORBIDDEN')
  assert.equal((await web.request('order.create',{},undefined,{'X-CSRF-Token':'wrong'})).error.code,'FORBIDDEN')
  for (const action of ['receipt.list','receipt.get','goods.list','audit.list','order.queue','settings.get'])
    assert.equal((await web.request(action)).error.code,'FORBIDDEN')
  assert.equal((await desk.call('session.get')).actor.role,'guest')
  assert.equal((await desk.request('receipt.list')).error.code,'UNAUTHORIZED')
  assert.equal((await desk.request('auth.login',{login:'owner',password:randomUUID()})).error.code,'UNAUTHORIZED')
  const owner = await desk.login(options.ownerPassword)
  assert.equal(owner.actor.role,'owner')
  assert.notEqual(owner.csrf,session.csrf)
  for (const action of ['telegram.status','channel.list','channel.source','channel.apply'])
    assert.equal((await desk.request(action)).error.code,'CHANNEL_CLOSED')
  const {published} = await desk.call('settings.get')
  const preview = await desk.call('settings.preview',{config:published})
  assert.doesNotMatch(JSON.stringify(preview),/Блокнот|«Лист»|Telegram|desk\.retryWarning/i)
  assert.equal((await desk.request('settings.preview',{config:{...published,currency:'USD'}})).error.code,'VALIDATION')
  published.categories[0].kind = 'safe'
  assert.equal((await desk.request('settings.preview',{config:published})).error.code,'VALIDATION')
  assert.equal((await web.request('saved.save',{query:{categoryId:'liquid'},notify:true})).error.code,'CHANNEL_CLOSED')
  assert.equal((await web.request('payment.create')).error.code,'NOT_FOUND')
})

test('Резерв, отмена, выдача и корректировка используют общий склад без отправки сообщений',async t=>{
  const {options,start} = installation(t)
  const {shop,origin,desk,web} = await start()
  const session = await web.call('session.get')
  const second = client(origin)
  await second.call('session.get')
  await desk.login(options.ownerPassword)
  const {variant:p} = (await web.call('catalog.search',{categoryId:'liquid'})).items[0]
  const item = async()=> (await web.call('catalog.item',{seriesId:p.seriesId})).variants.find(v=>v.id===p.id)
  await web.call('saved.favorite',{variantId:p.id,active:true})
  await web.call('saved.save',{query:{variantId:p.id}})
  assert.equal((await web.call('saved.list')).favorites.length,1)
  assert.equal((await second.call('saved.list')).favorites.length,0)
  const input = {contact:'Тестовый покупатель',termsVersion:session.config.version,lines:[line(p,p.free)]}
  const key = randomUUID()
  const {order:first} = await web.call('order.create',input,key)
  assert.equal((await web.call('order.create',input,key)).order.id,first.id)
  assert.equal(first.lines[0].title,p.title+' · '+p.label)
  assert.equal((await item()).free,0)
  assert.equal((await second.request('order.get',{id:first.id})).error.code,'NOT_FOUND')
  assert.equal((await second.request('order.create',input)).error.code,'OUT_OF_STOCK')
  assert.equal((await desk.request('stock.sell',{lines:input.lines})).error.code,'OUT_OF_STOCK')
  await web.call('order.change',{id:first.id,version:first.version,action:'cancel',reason:'Отмена'})
  assert.equal((await item()).free,p.free)
  const {order} = await web.call('order.create',input)
  const agreedAt = new Date(Date.now()+3600_000).toISOString()
  const {order:agreed} = await desk.call('order.change',{id:order.id,version:order.version,action:'agree',agreedAt})
  const {order:sold} = await desk.call('order.change',{id:order.id,version:agreed.version,action:'complete',consent:true})
  assert.equal(sold.status,'sold')
  assert.equal((await item()).free,0)
  await desk.call('stock.adjust',{variantId:p.id,qty:5,action:'count',reason:'Пересчёт'})
  assert.equal((await item()).free,5)
  assert.equal(shop.db.prepare('SELECT count(*) n FROM telegram_outbox').get().n,0)
})

test('У двух локальных установок в одном браузере независимые cookie покупателя и продавца',async t=>{
  const first = installation(t), second = installation(t)
  const a = await first.start(), b = await second.start()
  const cookies = new Map()
  async function request(origin,path,action='session.get',input={},csrf) {
    const response = await fetch(origin+path,{method:'POST',
      headers:{Origin:origin,'Content-Type':'application/json',Cookie:[...cookies.values()].join('; '),
        ...(csrf ? {'X-CSRF-Token':csrf} : {})},
      body:JSON.stringify({action,input,key:randomUUID()})})
    for (const value of response.headers.getSetCookie()) {
      assert.match(value,/HttpOnly; SameSite=Strict/)
      const [pair] = value.split(';')
      cookies.set(pair.split('=')[0],pair)
    }
    const result = await response.json()
    assert.ok(result.ok,action)
    return result.data
  }
  const left = await request(a.origin,'/api')
  const guest = await request(a.origin,'/admin/api')
  const right = await request(b.origin,'/api')
  await request(a.origin,'/admin/api','auth.login',{login:'owner',password:first.options.ownerPassword},guest.csrf)
  assert.equal((await request(b.origin,'/admin/api')).actor.role,'guest')
  assert.equal((await request(a.origin,'/admin/api')).actor.role,'owner')
  assert.notEqual(left.actor.id,right.actor.id)
  assert.equal((await request(a.origin,'/api')).actor.id,left.actor.id)
  assert.equal((await request(b.origin,'/api')).actor.id,right.actor.id)
  assert.equal(cookies.size,4)
})
