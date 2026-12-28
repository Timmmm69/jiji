import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createShop } from '../../server/core/index.mjs'
import { editorTabs } from '../../public/desk/editor.mjs'
import { load, ownerChanges, mergeDraft } from '../../public/desk/settings.mjs'
import { closure, parseAmount, publicationIssues, scheduleIssue } from '../../public/desk/fulfillment.mjs'
import { preset, tariff } from '../../public/store/methods.mjs'

const owner={id:'owner',role:'owner',channel:'desk'}
const buyer={id:'buyer-demo',role:'buyer',channel:'web'}
const settings=methods=>({seller:'Лист',support:'',bot:'',paused:false,methods})

test('Получение · незаполненная цена не означает бесплатную доставку',()=>{
  assert.equal(parseAmount('0'),0)
  assert.equal(parseAmount('320,50'),32050)
  assert.equal(parseAmount('0.29'),29)
  assert.equal(parseAmount('10000000'),1000000000)
  for (const raw of ['', ' ', '-1', '12.345', '1e2','10000000.01'])
    assert.equal(typeof parseAmount(raw),'string')
  const method={...preset('cdek','delivery'),fee:null,freeFrom:parseAmount('3000')}
  assert.equal(tariff(method,299999),null)
  assert.equal(tariff(method,300000),0)
})

test('График · выходной и интервалы взаимоисключающие, границы могут совпадать',()=>{
  const date='2027-01-04',s={closed:['2027-01-05'],exceptions:[{date,open:'10:00',close:'12:00'}]}
  const afternoon={open:'12:00',close:'15:00'}
  assert.equal(scheduleIssue(s,date,afternoon),undefined)
  assert.ok(scheduleIssue(s,date,{...afternoon,open:'11:59'}))
  assert.ok(scheduleIssue(s,date,{...afternoon,close:'12:00'}))
  assert.ok(scheduleIssue(s,date))
  assert.ok(scheduleIssue(s,s.closed[0],afternoon))
  assert.ok(scheduleIssue(s,'2027-02-29'))
})

test('Получение · локальный режим, несовпадение версий, обязательные поля и предупреждения перед публикацией',()=>{
  assert.ok(!editorTabs('local').includes('fulfillment'))
  assert.ok(editorTabs('demo').includes('fulfillment'))
  const pickup=preset('pickup','point'), f=settings([pickup])
  assert.ok(closure(f))
  assert.deepEqual(publicationIssues(f),[])
  pickup.enabled=true
  assert.equal(closure(f),undefined)
  assert.deepEqual(publicationIssues(f).map(i=>i.field.split('.').at(-1)),['eta','terms','address','hours'])
  Object.assign(pickup,{eta:'Завтра',terms:'При выдаче',address:'Пункт 1',hours:'10–18'})
  assert.deepEqual(publicationIssues(f),[])
  const base={fulfillment:f,pages:[]}, local=structuredClone(base), remote=structuredClone(base)
  local.fulfillment.paused=true
  remote.fulfillment.methods[0].hours='10–15'
  assert.ok(ownerChanges(base,local))
  const merged=mergeDraft(base,local,remote)
  assert.ok(closure(merged.config.fulfillment))
  assert.equal(merged.config.fulfillment.methods[0].hours,'10–15')
  local.fulfillment.methods[0].hours='13–15'
  assert.deepEqual(mergeDraft(base,local,remote).conflicts.map(c=>c.path),[['fulfillment','methods']])
  f.methods.push({...pickup,id:'second',name:' САМОВЫВОЗ '})
  assert.equal(publicationIssues(f)[0].field,'fulfillment.methods.second.name')
})

test('Редактор · черновик разрешён, публикация проверена, пауза сохраняет заказ, сроки и повтор выдачи результата',t=>{
  const shop=createShop({file:':memory:',mode:'demo',now:()=>Date.parse('2027-01-04T10:00Z')})
  t.after(()=>shop.close())
  shop.seed()
  const invoke=(actor,action,input={},key=randomUUID())=>shop.invoke(actor,{action,input,key})
  const call=(...args)=>{
    const response=invoke(...args)
    assert.equal(response.ok,true,JSON.stringify(response.error))
    return response.data
  }
  const ed=load(call(owner,'settings.get'))
  const point={...preset('pickup','office'),enabled:true,eta:'Сегодня',terms:'Оплата при получении'}
  ed.config.fulfillment=settings([point])
  const save=()=>Object.assign(ed,call(owner,'settings.save',{config:ed.config,revision:ed.revision}))
  const publish=()=>({revision:ed.revision,reason:'Демо'})
  save()
  const blocked=invoke(owner,'settings.publish',publish()).error
  assert.equal(blocked.code,'VALIDATION')
  assert.ok(publicationIssues(ed.config.fulfillment).some(i=>i.field===blocked.details.field))
  assert.equal(call(owner,'settings.get').published.fulfillment,undefined)
  Object.assign(point,{address:'Тестовая точка',hours:'10–16'})
  save()
  const {published,revision}=call(owner,'settings.publish',publish())
  const variant=()=>call(buyer,'catalog.search',{inStock:true}).items[0].variant
  const lines=({id,price,version})=>[{variantId:id,qty:1,price,version}]
  const key=randomUUID()
  const input={methodId:point.id,recipient:{contact:'Демо'},consent:true,fee:0,termsVersion:published.version,lines:lines(variant())}
  const {order}=call(buyer,'order.create',input,key)
  const edit=structuredClone(published)
  edit.fulfillment.paused=true
  edit.fulfillment.methods[0].address='Новая точка'
  edit.schedule.exceptions=[{date:'2027-01-04',open:'10:00',close:'11:00'}]
  const draft=call(owner,'settings.save',{config:edit,revision})
  const next=call(owner,'settings.publish',{...publish(),revision:draft.revision})
  const fresh=invoke(buyer,'order.create',{...input,termsVersion:next.published.version,lines:lines(variant())})
  assert.equal(fresh.error.code,'UNAVAILABLE')
  assert.equal(call(buyer,'order.recover',{},key).order.id,order.id)
  const previous=call(buyer,'order.get',{id:order.id}).order
  assert.equal(previous.delivery.method.address,'Тестовая точка')
  assert.equal(previous.expiresAt,order.expiresAt)
})
