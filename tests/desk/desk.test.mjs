import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createShop } from '../../server/core/index.mjs'
import { texts } from '../../server/desk/texts.mjs'
import { createUI } from '../../public/shared/ui.mjs'
import { allowed,writer } from '../../public/desk/index.mjs'
import { sample,matches } from '../../public/desk/editor.mjs'
import { mergeDraft,differences } from '../../public/desk/settings.mjs'
import { remaining,ticket } from '../../public/desk/stock.mjs'
import { totals,period } from '../../public/desk/management.mjs'

const owner={id:'owner',role:'owner',channel:'desk'}
const seller={id:'seller-test',role:'seller',channel:'desk'}
const editor={id:'editor-test',role:'editor',channel:'desk'}
const buyer={id:'buyer-test',role:'buyer',channel:'web'}
function setup(t) {
  const shop=createShop({file:':memory:',mode:'demo'})
  t.after(()=>shop.close())
  shop.seed()
  const invoke=(actor,action,input={},key=randomUUID())=>shop.invoke(actor,{action,input,key})
  const ui=actor=>createUI({surface:actor.channel,transport:async request=>shop.invoke(actor,request)})
  const local=async body=>{
    const response=await shop.adapter.handle({shop,path:'/local/telegram',body})
    assert.ok(response.body.ok,JSON.stringify(response.body.error))
    return response.body.data
  }
  return {shop,invoke,ui,local}
}

test('desk registry covers static references, fields and placeholders',()=>{
  for(const file of ['index','editor','management','settings','stock']) {
    const js=readFileSync(new URL('../../public/desk/'+file+'.mjs',import.meta.url),'utf8')
    for(const [,key] of js.matchAll(/(?<!\.)\bt\('([a-zA-Z_]+)'\)/g)) {
      assert.ok(texts['desk.'+key],file+' '+key)
    }
  }
  for(const [k,d] of Object.entries(texts)) {
    assert.deepEqual(d.surfaces,['desk'])
    assert.ok(d.text.trim() && d.group,k)
    for(const key of d.required||[]) assert.ok(d.text.includes('{'+key+'}'),k)
    assert.doesNotMatch(sample(d.text,true),/[{}]/,k)
  }
})

test('lost reply reuses the intent once, and a fresh sale gets a new key',async t=>{
  const {invoke,ui}=setup(t)
  const desk=await ui(seller)
  const p=(await desk.call('goods.list')).items.find(x=>x.stock.free>=3&&x.price)
  const keys=[]
  const send=writer(async (action,input,key)=>{
    keys.push(key)
    const result=invoke(seller,action,input,key)
    assert.ok(result.ok)
    if(keys.length===1)throw Object.assign(new Error(),{code:'UNAVAILABLE'})
    return result.data
  })
  assert.equal(ticket([{...p,qty:p.stock.free+1}]),null)
  assert.equal(ticket([{...p,qty:1.5}]),null)
  const {lines,total}=ticket([{...p,qty:1}])
  await assert.rejects(send('stock.sell',{lines}),{code:'UNAVAILABLE'})
  const first=await send('stock.sell',{lines})
  const second=await send('stock.sell',{lines})
  assert.equal(first.total,total)
  assert.notEqual(first.saleId,second.saleId)
  assert.equal(keys[0],keys[1])
  assert.notEqual(keys[1],keys[2])
  const sale=(await desk.call('stock.sales')).sales.find(s=>s.id===first.saleId)
  assert.equal(remaining(sale.lines[0]),1)
  const input={saleId:first.saleId,variantId:p.id,qty:1,reason:'Проверка'}
  const returned=await desk.call('stock.return',input)
  assert.equal(returned.stock.free,p.stock.free-2)
  assert.equal(returned.stock.isolated,1)
  await assert.rejects(desk.call('stock.return',input))
  const admin=await ui(owner)
  const result=await admin.call('stock.inspect',{returnId:returned.returnId,action:'release',reason:'Годен'})
  assert.equal(result.stock.free,p.stock.free-1)
  const report=await admin.call('report.demand',period('2020-01-01','2099-12-31'))
  assert.deepEqual(totals(report.items),{sold:2,returned:1,net:1,amount:p.price})
  assert.equal(period('2026-02-02','2026-02-01'),null)
  assert.ok(period('2026-02-02','2026-02-02'))
})

test('menu and endpoints enforce the same role boundary',async t=>{
  const {ui}=setup(t)
  const sellerUI=await ui(seller), editorUI=await ui(editor), admin=await ui(owner)
  for(const route of ['settings','team','intake','inbox','reports','inspection','__proto__'])assert.equal(allowed(sellerUI,route),false)
  assert.ok(allowed(sellerUI,'orders') && allowed(sellerUI,'register'))
  assert.ok(allowed(editorUI,'products') && allowed(editorUI,'settings'))
  assert.equal(allowed(editorUI,'orders'),false)
  assert.ok(allowed(admin,'audit') && allowed(admin,'intake'))
  await assert.rejects(sellerUI.call('settings.get'),{code:'FORBIDDEN'})
  await assert.rejects(editorUI.call('order.queue'),{code:'FORBIDDEN'})
  const {published:config,revision}=await editorUI.call('settings.get')
  config.texts.common['desk.order.pending']='Осмотрите товар'
  const saved=await editorUI.call('settings.save',{config,revision})
  await assert.rejects(editorUI.call('settings.publish',{revision:saved.revision,reason:'Тест'}),{code:'FORBIDDEN'})
  await assert.rejects(admin.call('settings.save',{revision,config}),{code:'CONFLICT'})
  config.currency='EUR'
  await assert.rejects(editorUI.call('settings.save',{revision:saved.revision,config}),{code:'FORBIDDEN'})
})

test('merge keeps concurrent edits, flags competing rewrites and honors removed overrides',()=>{
  const base={version:1,name:'А',contact:'A',texts:{web:{'store.cart':'B'}}}
  const local={...base,name:'Б',texts:{web:{}}}
  const remote={...base,version:2,name:'В',contact:'C'}
  const {config,conflicts}=mergeDraft(base,local,remote)
  assert.deepEqual(config,{version:2,name:'В',contact:'C',texts:{web:{}}})
  assert.equal(conflicts.length,1)
  conflicts[0].apply()
  assert.equal(config.name,'Б')
  assert.deepEqual(differences(remote,config).map(d=>d.path),[['name'],['texts','web','store.cart']])
  assert.deepEqual(differences({pages:[{id:'help',title:'A'}]},{pages:[{id:'help',title:'B'}]})[0].path,['pages','help','title'])
})

test('invalid drafts cannot reach the storefront',async t=>{
  const {ui}=setup(t), admin=await ui(owner)
  const {published,revision}=await admin.call('settings.get')
  for(const change of [
    c=>c.texts.bot['telegram.order.created']='Без обязательных параметров',
    c=>c.texts.bot['telegram.start']='Неподдерживаемый {key}',
    c=>c.texts.web['store.cart']=' ',c=>c.texts.web['store.cart']='<b>HTML</b>',
    c=>c.contact='javascript:bad',c=>c.theme.accent=c.theme.onAccent
  ]) {
    const config=structuredClone(published)
    change(config)
    await assert.rejects(admin.call('settings.preview',{config}),{code:'VALIDATION'})
    await assert.rejects(admin.call('settings.save',{config,revision}),{code:'VALIDATION'})
  }
  assert.equal((await admin.call('settings.get')).draft,null)
  assert.equal((await ui(buyer)).config.version,published.version)
})

test('preview, publication and recovery change real buyer, Mini App, desk and bot responses',async t=>{
  const {ui,local}=setup(t)
  const admin=await ui(owner), web=await ui(buyer), desk=await ui(seller)
  const data=await admin.call('settings.get')
  const c=structuredClone(data.published)
  const mini=()=>local({type:'mini',request:{action:'session.get'}})
  let sequence=0
  const chat={id:700000001,type:'private'},from={id:chat.id,is_bot:false}
  const update=event=>local({type:'update',update:{update_id:++sequence,...event}})
  const command=text=>update({message:{chat,from,text}})
  const original=(await command('/start')).reply.text
  const target='store.cart'
  c.name='Берёза'
  c.theme.accent='#183838'
  c.contact='Стойка номер два'
  c.pages.find(p=>p.id==='reserve').body='Проверьте срок.'
  c.categories[0].fields[0].title='Формат листа'
  c.texts.common[target]='Мои товары'
  c.texts.mini[target]='Мой набор'
  c.texts.common['store.clearSearch']='Очистить ввод'
  c.texts.common['store.invalidPrice']='Проверьте число'
  c.texts.common['store.searchHint']='Введите название'
  c.texts.desk['desk.cashHint']='Выберите позицию'
  c.texts.bot['telegram.start']='Начнём выбор'
  c.texts.bot['telegram.order.created']='Бронь {number} действует до {expiresAt}'
  const hits=matches(data.registry,c.texts,{q:'мой набор',surface:'mini'})
  assert.ok(hits.some(([k])=>k===target))
  const preview=await admin.call('settings.preview',{config:c})
  assert.equal(preview.samples['mini:'+target],'Мой набор')
  assert.match(preview.samples['bot:telegram.order.created'],/^Бронь /)
  const saved=await admin.call('settings.save',{revision:data.revision,config:c})
  assert.equal((await ui(buyer)).t(target),web.t(target))
  assert.equal((await command('/start')).reply.text,original)
  await admin.call('settings.publish',{revision:saved.revision,reason:'Проверка выдачи'})
  await web.refresh()
  await desk.refresh()
  assert.equal(web.t(target),'Мои товары')
  assert.equal((await ui(buyer)).t('store.invalidPrice'),'Проверьте число')
  assert.equal(web.t('store.clearSearch'),'Очистить ввод')
  assert.equal(web.t('store.searchHint'),'Введите название')
  assert.equal(web.config.name,c.name)
  assert.equal(web.config.contact,c.contact)
  assert.deepEqual(web.config.pages,c.pages)
  assert.equal(web.config.theme.accent,c.theme.accent)
  assert.equal(web.config.categories[0].fields[0].title,'Формат листа')
  assert.equal(web.t('desk.cashHint'),'')
  assert.equal(desk.t('desk.cashHint'),'Выберите позицию')
  assert.equal((await mini()).config.texts.mini[target],'Мой набор')
  assert.equal((await command('/start')).reply.text,'Начнём выбор')
  const allow=(await command('/notify')).reply.buttons[0][0].data
  await update({callback_query:{id:randomUUID(),from,message:{chat},data:allow}})
  const variant=(await web.call('catalog.search',{inStock:true})).items[0].variant
  const order=await local({type:'mini',request:{action:'order.create',key:randomUUID(),input:{
    termsVersion:web.config.version,contact:'Проверка',lines:[{variantId:variant.id,qty:1,price:variant.price,version:variant.version}]
  }}})
  const sent=await local({type:'inbox'})
  assert.ok(sent.items.some(m=>m.text.startsWith('Бронь '+order.order.number)))
  const {revision}=await admin.call('settings.get')
  const restored=await admin.call('settings.restore',{version:1,revision,reason:'Вернуть версию'})
  assert.equal(restored.published.version,3)
  await Promise.all([web.refresh(),desk.refresh()])
  assert.equal(web.t(target),data.published.texts.common[target])
  assert.equal(desk.t('desk.cashHint'),texts['desk.cashHint'].text)
  assert.deepEqual((await mini()).config.texts.mini,{})
  assert.equal((await command('/start')).reply.text,original)
})

test('invites, revocation and restoration are local to the installation',async t=>{
  const password=randomUUID()
  function install() {
    const shop=createShop({file:':memory:',mode:'demo',ownerPassword:password})
    t.after(()=>shop.close())
    return (actor,action,input={},key=randomUUID())=>shop.invoke(actor,{action,input,key})
  }
  const first=install(), second=install()
  const guest={id:'guest-demo',role:'guest',channel:'desk'}
  const login='shop-staff'
  const rights=['reports','price']
  const {token}=first(owner,'team.invite',{login,password,role:'seller',rights}).data
  const acceptance={login,password:randomUUID(),token}
  assert.equal(second(guest,'auth.accept',acceptance).error.code,'UNAUTHORIZED')
  assert.ok(first(guest,'auth.accept',acceptance).ok)
  assert.equal(first(guest,'auth.accept',acceptance).error.code,'UNAUTHORIZED')
  const {id}=first(owner,'team.list').data.users.find(u=>u.login===login)
  const staff={...seller,id}
  const request=period('2025-01-01','2026-01-01')
  const key=randomUUID()
  assert.ok(first(staff,'report.demand',request,key).ok)
  const {published:config,revision}=first(owner,'settings.get').data
  config.name='Отдельная установка'
  const draft=first(owner,'settings.save',{config,revision}).data
  assert.ok(first(owner,'settings.publish',{revision:draft.revision,reason:'Изменение имени'}).ok)
  assert.notEqual(second(owner,'settings.get').data.published.name,config.name)
  assert.ok(first(owner,'team.update',{id,password,rights:[],active:false}).ok)
  assert.equal(first(staff,'report.demand',request,key).error.code,'UNAUTHORIZED')
  const restored=first(owner,'settings.restore',{version:1,revision:draft.revision+1,reason:'Возврат настроек'})
  assert.ok(restored.ok)
  assert.equal(first(staff,'order.queue').error.code,'UNAUTHORIZED')
  assert.equal(second(owner,'team.list').data.users.length,1)
  const log=JSON.stringify(first(owner,'audit.list').data)
  for(const value of [password,token,acceptance.password])assert.equal(log.includes(value),false)
})

test('delegated stock rights govern the ledger, recount and write-off',async t=>{
  const {ui,invoke}=setup(t)
  const admin=await ui(owner)
  const variantId=(await admin.call('goods.list')).items[0].id
  const count={variantId,action:'count',qty:12,reason:'Сверка'}
  const operator={...seller,rights:['stock']}
  assert.equal(invoke(seller,'stock.adjust',count).error.code,'FORBIDDEN')
  const result=invoke(operator,'stock.adjust',count)
  assert.equal(result.data.stock.physical,12)
  const key=randomUUID(), off={...count,qty:3,action:'writeoff'}
  assert.equal(invoke(operator,'stock.adjust',off,key).data.stock.physical,9)
  assert.equal(invoke(operator,'stock.adjust',off,key).data.stock.physical,9)
  const log=await admin.call('stock.history',{variantId})
  assert.equal(log.items[0].delta.physical,-3)
  assert.equal(log.items[0].actorId,operator.id)
  assert.equal(log.items[0].reason,'Сверка')
})
