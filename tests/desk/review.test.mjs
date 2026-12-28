import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createShop } from '../../server/core/index.mjs'
import { seriesCaption,productDraft,productPayload } from '../../public/desk/products.mjs'
import { shopInstant,dateKey } from '../../public/desk/time.mjs'
import { period } from '../../public/desk/management.mjs'
import { load,ownerChanges } from '../../public/desk/settings.mjs'
import { surfacesFor,matches,sample } from '../../public/desk/editor.mjs'
import { unresolved } from '../../public/intake/index.mjs'
import { createUI } from '../../public/shared/ui.mjs'

const owner={id:'owner',role:'owner',channel:'desk'}
const seller={id:'test-shift',role:'seller',channel:'desk'}
function fixture(t) {
  const shop=createShop({mode:'demo',file:':memory:'})
  shop.seed()
  t.after(()=>shop.close())
  const invoke=(actor,action,input={})=>shop.invoke(actor,{action,input,key:randomUUID()})
  return {invoke,ui:actor=>createUI({surface:actor.channel,transport:async request=>shop.invoke(actor,request)})}
}

test('Подпись серии различает одинаковые названия и совпадение названия с брендом',()=>{
  const a={seriesId:'1',brand:'Север',title:'А5'}
  const b={seriesId:'2',brand:'Юг',title:'А5'}
  assert.equal(seriesCaption([a,b],'1'),'Север · А5')
  assert.equal(seriesCaption([a,b],'2'),'Юг · А5')
  assert.equal(seriesCaption([a,{...b,brand:'Север'}],'2'),'Север · А5 · 2')
})

test('Договорённости и дни отчёта учитывают зону магазина и смену смещения',()=>{
  assert.equal(shopInstant('2026-12-29T15:10','Asia/Kathmandu').toISOString(),'2026-12-29T09:25:00.000Z')
  assert.equal(dateKey(new Date('2026-12-27T21:00Z'),'Asia/Kathmandu'),'2026-12-28')
  assert.equal(shopInstant('2026-03-29T02:10','Europe/Berlin'),null)
  assert.equal(shopInstant('2026-10-25T02:10','Europe/Berlin'),null)
  assert.equal(shopInstant('2026-02-30T10:00','UTC'),null)
  for (const [key,hours] of [['2026-03-29',23],['2026-10-25',25]]) {
    const {from,to}=period(key,key,'Europe/Berlin')
    assert.equal(Date.parse(to)-Date.parse(from),hours*3600000)
  }
  assert.equal(period('2026-02-30','2026-03-01'),null)
  assert.deepEqual(period('2026-01-01','2026-01-01','Asia/Kathmandu'),
    {from:'2025-12-31T18:15:00.000Z',to:'2026-01-01T18:15:00.000Z'})
})

test('Все ключи доступны в редакторе и допускают исключение на каждом заявленном экране',async t=>{
  const {ui}=fixture(t)
  const admin=await ui(owner)
  const {published,registry,revision}=await admin.call('settings.get')
  const config=structuredClone(published)
  const expected=[]
  for(const [key,definition] of Object.entries(registry)) {
    assert.deepEqual(surfacesFor(definition),definition.surfaces,key)
    for(const surface of definition.surfaces) {
      const mark='Проверка '+surface+' '+expected.length+' '
      config.texts[surface][key]=mark+definition.text
      expected.push({key,surface,mark})
    }
    for(const long of [false,true]) assert.doesNotMatch(sample(definition.text,long),/[{}]/,key)
  }
  for(const surface of ['web','mini','desk','bot']) {
    const indexed=new Set(matches(registry,config.texts,{surface,bot:surface==='bot'}).map(([key])=>key))
    assert.deepEqual(indexed,new Set(expected.filter(x=>x.surface===surface).map(x=>x.key)))
  }
  const {samples}=await admin.call('settings.preview',{config})
  for(const {surface,key,mark} of expected) assert.ok(samples[surface+':'+key].startsWith(mark),key)
  const saved=await admin.call('settings.save',{revision,config})
  assert.equal((await ui(seller)).config.version,published.version)
  await admin.call('settings.publish',{revision:saved.revision,reason:'Локальная проверка экранов'})
  const shift=await ui(seller)
  for(const {surface,key,mark} of expected) if(surface==='desk') assert.ok(shift.t(key).startsWith(mark),key)
  const current=await admin.call('settings.get')
  await admin.call('settings.restore',{version:published.version,revision:current.revision,reason:'Сброс проверки'})
  await shift.refresh()
  assert.equal(shift.t('desk.tasks'),published.texts.common['desk.tasks'])
  t.diagnostic(Object.keys(registry).length+' ключей, '+expected.length+' исключений')
})

test('Занятый код не превращает новую категорию в опубликованную, общий черновик защищён',async t=>{
  const {ui,invoke}=fixture(t)
  const admin=await ui(owner)
  const data=await admin.call('settings.get')
  const ed=load(data)
  const original=ed.config.categories[0]
  const added=structuredClone(original)
  ed.config.categories.push(added)
  assert.equal(ed.publishedItems.has(original),true)
  assert.equal(ed.publishedItems.has(added),false)
  assert.equal(ed.publishedItems.has(added.fields[0]),false)
  ed.config.categories.pop()
  ed.config.name='Магазин демо'
  assert.equal(ownerChanges(ed.published,ed.config),false)
  ed.config.timezone='Asia/Kathmandu'
  assert.equal(ownerChanges(ed.published,ed.config),true)
  const {revision}=await admin.call('settings.save',{config:ed.config,revision:ed.revision})
  const editor={...seller,rights:['content','publish']}
  for(const [action,input] of [['settings.save',{config:data.published}],['settings.restore',{version:1,reason:'Проверка'}]]) {
    assert.equal(invoke(editor,action,{...input,revision}).error?.code,'FORBIDDEN')
  }
  assert.equal((await admin.call('settings.get')).draft.timezone,'Asia/Kathmandu')
})

test('Незаполненная строка и неразрешённое совпадение требуют уточнения до приёмки',()=>{
  assert.equal(unresolved({section:'missing'}),true)
  assert.equal(unresolved({section:'possible'}),true)
  assert.equal(unresolved({section:'possible',variantId:'a'}),false)
  assert.equal(unresolved({section:'possible',choice:{id:null}}),false)
  assert.equal(unresolved({section:'fresh'}),false)
})

test('Пересчёт после параллельной продажи не может восстановить проданный товар',async t=>{
  const {ui}=fixture(t)
  const admin=await ui(owner), shift=await ui(seller)
  const p=(await admin.call('goods.list')).items.find(x=>x.stock.free>2 && x.price)
  await shift.call('stock.sell',{lines:[{variantId:p.id,version:p.version,price:p.price,qty:1}]})
  await assert.rejects(admin.call('stock.adjust',{action:'count',variantId:p.id,qty:p.stock.physical,
    expectedStock:p.stock,reason:'Сверка'}),e=>e.code==='CONFLICT' && e.details.stock.free===p.stock.free-1)
  assert.equal((await admin.call('goods.list',{id:p.id})).items[0].stock.physical,p.stock.physical-1)
})

test('Повтор создания товара или варианта после потери ответа и перезагрузки не создаёт копию в каталоге',async t=>{
  const {ui}=fixture(t)
  const first=await ui(owner)
  const sample=(await first.call('goods.list')).items.find(p=>p.categoryId==='paper')
  const start=(await first.call('goods.list')).total
  for (const mode of ['create','add']) {
    const base={categoryId:sample.categoryId,seriesId:mode==='add'?sample.seriesId:undefined}
    const local={...base,title:'Проверка черновика',label:'Осень',attrs:sample.attrs}
    const draft=productDraft(base,local)
    const submit=(desk,d)=>desk.call('goods.save',{product:productPayload(d.local,mode)},d.attempt)
    const saved=await submit(first,draft)
    const restored=JSON.parse(JSON.stringify(draft))
    const fresh=await ui(owner)
    const retried=await submit(fresh,restored)
    assert.equal(retried.product.id,saved.product.id)
    const edited=productDraft(restored.base,{...restored.local,label:'Зима'},restored)
    await assert.rejects(submit(fresh,edited),e=>e.code==='KEY_REUSED')
    assert.notEqual(productDraft(base,local).attempt,draft.attempt)
  }
  assert.equal((await first.call('goods.list')).total,start+2)
})

