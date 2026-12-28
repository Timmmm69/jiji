import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { createShop } from '../../server/core/index.mjs'
import { openPrivate, sealPrivate } from '../../server/core/fulfillment.mjs'
import { workAfter } from '../../server/core/time.mjs'
import { accepts, fields, preset, tariff, validField } from '../../public/store/methods.mjs'

const owner={id:'owner',role:'owner',channel:'desk'}
const editor={id:'editor',role:'editor',channel:'desk'}
const buyer={id:'web:test',role:'buyer',channel:'web'}
const method=(key,patch={})=>({...preset(key,key),enabled:true,eta:'На следующий день',
  terms:'Оплата при получении',...patch})
const settings=(...methods)=>({seller:'Продавец',support:'helpdesk',bot:'example_bot',paused:false,methods})
function fixture(t,options={}) {
  const shop=createShop({file:':memory:',mode:'demo',modules:{},fulfillmentKey:'',...options})
  t.after(()=>shop.close())
  const call=(action,input={},actor=owner,key=randomUUID())=>shop.invoke(actor,{action,input,key})
  const ok=(...args)=>{
    const r=call(...args)
    assert.equal(r.ok,true,JSON.stringify(r.error))
    return r.data
  }
  return {shop,call,ok,config:ok('settings.get').published}
}

test('owner can prepare incomplete methods while only published eligible services reach the channel',t=>{
  const pilot={market:'ZZ',currency:'EUR',termsVersion:2,https:true,telegram:true,categories:['paper']}
  const goods={schema:'',actions:{},services:{channelSafe:()=>true}}
  const {ok,call,config}=fixture(t,{mode:'pilot',pilot,modules:{goods},fulfillmentKey:randomBytes(32).toString('hex')})
  config.currency='EUR'
  config.fulfillment=settings(method('pickup',{address:'Временная точка'}),
    method('post',{categories:['tools']}),method('chat',{categories:['paper','tools']}))
  const save=revision=>({config,revision})
  const publish=revision=>({revision,reason:'Новые способы'})
  assert.equal(call('settings.save',save(1),editor).error.code,'FORBIDDEN')
  ok('settings.save',save(1))
  assert.equal(call('settings.publish',publish(2)).error.details.field,'fulfillment.methods.pickup.hours')
  assert.equal(ok('settings.get').published.fulfillment,undefined)
  config.fulfillment.methods[0].enabled=false
  ok('settings.save',save(2))
  ok('settings.publish',publish(3))
  const mini=ok('session.get',{},{...buyer,channel:'mini'}).config
  assert.deepEqual(mini.fulfillment.methods.map(m=>m.id),['chat'])
  assert.deepEqual(mini.fulfillment.methods[0].categories,['paper'])
  assert.ok(!JSON.stringify(mini).includes('Временная точка'))
  assert.equal(ok('session.get',{},buyer).config.fulfillment.methods.length,2)
  assert.equal(ok('session.get').config.fulfillment.methods.length,3)
  assert.equal(ok('session.get',{},{id:'guest',role:'guest',channel:'desk'}).config.fulfillment,undefined)
  const next=ok('settings.get').published
  next.fulfillment.paused=true
  ok('settings.save',{revision:4,config:next})
  assert.equal(ok('session.get',{},buyer).config.fulfillment.paused,false)
  ok('settings.publish',publish(5))
  assert.equal(ok('settings.get').published.fulfillment.paused,true)
  assert.equal(call('session.get',{},buyer).error.code,'CHANNEL_CLOSED')
  assert.equal(ok('settings.version',{version:2}).config.fulfillment.paused,false)
})

test('fulfillment rejects malformed, incompatible and unsafe settings before saving',t=>{
  const {call,ok,config}=fixture(t)
  for (const patch of [
    {kind:['post']},{carrier:'__proto__'},{kind:'other'},{code:true},{appointment:true},{address:'Склад'},
    {categories:['missing']},{cities:['Орёл','орел']},{fee:-1},{min:1.5},{freeFrom:-1},{quoteHours:0},
    {holdHours:721},{terms:'https://example.invalid/'},{payer:'unknown'},{enabled:1},{unexpected:true}
  ]) {
    config.fulfillment=settings(method('post',patch))
    assert.equal(call('settings.save',{config,revision:1}).error?.code,'VALIDATION',JSON.stringify(patch))
  }
  for (const patch of [{seller:'<script>'},{support:'https://example.invalid'},{bot:'shopper'},{paused:'true'}]) {
    config.fulfillment={...settings(),...patch}
    assert.equal(call('settings.save',{config,revision:1}).error?.code,'VALIDATION')
  }
  assert.equal(ok('settings.get').draft,null)
  config.fulfillment=settings()
  ok('settings.save',{config,revision:1})
  ok('settings.publish',{revision:2,reason:'Пока не принимаем заявки'})
  assert.deepEqual(ok('session.get',{},buyer).config.fulfillment.methods,[])
})

test('service fields, coverage, fixed, unknown and free tariffs share one definition',()=>{
  assert.deepEqual(fields(method('chat')),['contact','comment'])
  assert.deepEqual(fields(method('pickup',{appointment:true})),['contact','window','comment'])
  assert.ok(!fields(method('post')).includes('address'))
  assert.ok(fields(method('cdek')).includes('point'))
  assert.ok(fields(method('cdek-door')).includes('address'))
  const zone=method('own',{min:100,cities:['Орёл'],categories:['paper'],freeFrom:300})
  assert.equal(accepts(zone,'  ОРЕЛ ',100,['paper']),true)
  assert.equal(accepts(zone,'Орёл',99,['paper']),false)
  assert.equal(accepts(zone,'Орёл',100,['paper','tools']),false)
  assert.equal(accepts(zone,null,100,['paper']),false)
  assert.equal(tariff(zone,299),null)
  assert.equal(tariff({...zone,fee:50},299),50)
  assert.equal(tariff(zone,300),0)
  assert.ok(validField('phone','+7 (900) 111-22-33'))
  assert.ok(validField('name','Иван Петров'))
  assert.ok(validField('postcode','010101'))
  for (const [k,v] of [['phone','+7 (900 111-22-33'],['phone','12345'],['name','И-'],['city','\u202e'],
    ['comment','<b>'],['postcode','10101'],['ignored','x']]) assert.equal(validField(k,v),false)
})

test('split and exceptional work days replace regular hours and preserve elapsed seconds across DST',t=>{
  const {ok,call,config,shop}=fixture(t)
  const date='2027-01-08'
  config.schedule.closed=['2027-01-11']
  config.schedule.exceptions=[{date,open:'14:00',close:'15:00'},{date,open:'09:00',close:'11:00'},
    {date:'2027-01-09',open:'10:00',close:'11:00'}]
  for (const patch of [{open:'10:59'},{open:'15:00'},{date:'2027-02-29'},{date:'2027-01-11'}]) {
    const slot=config.schedule.exceptions[0]
    config.schedule.exceptions[0]={...slot,...patch}
    assert.equal(call('settings.save',{config,revision:1}).error.details.field,'schedule.exceptions')
    config.schedule.exceptions[0]=slot
  }
  ok('settings.save',{config,revision:1})
  ok('settings.publish',{revision:2,reason:'Короткие дни'})
  const c=shop.context(owner),start=Date.parse('2027-01-08T10:30:15Z')
  assert.equal(c.workAfter(start,1),'2027-01-08T14:30:15.000Z')
  assert.equal(c.workAfter(start,2),'2027-01-09T10:30:15.000Z')
  assert.equal(c.workAfter(start,3),'2027-01-12T10:30:15.000Z')
  c.config.schedule={...c.config.schedule,open:'09:00',exceptions:[]}
  assert.equal(c.workAfter(start,1,config),'2027-01-08T14:30:15.000Z')
  const terms={timezone:'America/New_York',schedule:{...config.schedule,exceptions:
    ['2025-03-09','2025-11-02'].map(date=>({date,open:'01:00',close:'04:00'}))}}
  assert.equal(workAfter(terms,Date.parse('2025-03-09T06:30Z'),1),'2025-03-09T07:30:00.000Z')
  assert.equal(workAfter(terms,Date.parse('2025-11-02T05:30Z'),2),'2025-11-02T07:30:00.000Z')
})

test('authenticated delivery payload is bound to one installation, order or profile',()=>{
  const hex=randomBytes(32).toString('hex'),id=randomUUID(),shop=randomUUID()
  const value={recipient:{address:'Тестовая улица'}}
  const sealed=sealPrivate(hex,shop,id,value)
  assert.notEqual(sealed,sealPrivate(hex,shop,id,value))
  assert.deepEqual(openPrivate(hex,shop,id,sealed),value)
  assert.throws(()=>openPrivate(hex,shop,'profile:'+id,sealed))
  assert.throws(()=>openPrivate(hex,randomUUID(),id,sealed))
  assert.throws(()=>openPrivate(hex,shop,id,sealed.slice(1)))
  assert.throws(()=>sealPrivate('123',shop,id,value))
})

test('a retry cannot leak recipient fields or unpublished lines nested in an offer or split',t=>{
  let hidden
  const goods={schema:'',services:{get:(c,id)=>({categoryId:'paper',kind:'safe',price:1,published:id!==hidden})},
    actions:{'test.receipt':{access:'buyer',write:true,run:()=>({order:{lines:[{variantId:'A'}],delivery:{
      offer:{lines:[{variantId:'B'}]},split:{back:[{variantId:'C'}]},reduction:{lines:[{variantId:'D'}]},
      pending:{address:'private'},recipient:{name:'private'},internalNote:'private',codeValue:'private',
      claimReason:'private',cancelReason:'private',phone:'private'}}})}}}
  const {call,ok,shop}=fixture(t,{modules:{goods}})
  const req=['test.receipt',{},buyer,randomUUID()]
  assert.equal(ok(...req).order.delivery.phone,'private')
  assert.ok(!JSON.stringify(ok(...req)).includes('private'))
  assert.ok(!shop.db.prepare('SELECT result FROM core_results').get().result.includes('private'))
  for (hidden of ['A','B','C','D']) assert.equal(call(...req).error.code,'NOT_FOUND')
})
