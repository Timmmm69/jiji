import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createShop} from '../../server/core/index.mjs'
const buyer={id:'web1',role:'buyer',channel:'web'}
const owner={id:'owner',role:'owner',channel:'desk'}
const goods={schema:'CREATE TABLE goods_check(v INTEGER)',services:{channelSafe:()=>true},actions:{
  'test.add':{access:'buyer',write:true,run(c,p) {
    c.db.prepare('INSERT INTO goods_check VALUES(?)').run(p.n)
    if (p.reject) c.fail('CONFLICT',{version:1})
    return {id:c.id(),n:p.n}
  }}
}}
test('partial factory, namespace, channel, rollback and stable replay',t=>{
  const shop=createShop({file:':memory:',mode:'demo',modules:{goods}})
  t.after(()=>shop.close())
  const req={action:'test.add',input:{n:1,a:2},key:'one'}
  assert.equal(shop.invoke(buyer,{action:'toString'}).error.code,'NOT_FOUND')
  assert.equal(shop.invoke(owner,req).error.code,'FORBIDDEN')
  const first=shop.invoke(buyer,req)
  assert.equal(first.data.n,1)
  assert.deepEqual(shop.invoke(buyer,{...req,input:{a:2,n:1}}),first)
  assert.equal(shop.invoke(buyer,{...req,input:{n:2}}).error.code,'KEY_REUSED')
  assert.equal(shop.invoke(buyer,{...req,key:'two',input:{n:1,reject:true}}).error.code,'CONFLICT')
  assert.equal(shop.db.prepare('SELECT count(*) AS n FROM goods_check').get().n,1)
  const mini=shop.invoke({...buyer,channel:'mini'},{action:'session.get'}).data
  assert.equal('csrf' in mini,false)
  assert.equal(mini.config.texts.common['core.deskTitle'],undefined)
})
test('closed installation, working hours and independent ids',t=>{
  const a=createShop({file:':memory:',modules:{}}), b=createShop({file:':memory:',modules:{}})
  t.after(()=>{a.close();b.close()})
  assert.notEqual(a.installId,b.installId)
  assert.equal(a.invoke(buyer,{action:'session.get'}).error.code,'CHANNEL_CLOSED')
  const c=a.context(owner)
  assert.equal(c.config.categories.length,6)
  assert.equal(c.workAfter(Date.parse('2026-12-25T17:30:20Z'),4),'2026-12-28T13:30:20.000Z')
})
test('a shop with an owner requires local staff records and rechecks delegated rights on replay',t=>{
  const actions={'channel.apply':{access:'receive',write:true,run(c){c.require('content');return {ok:true}}}}
  const shop=createShop({file:':memory:',modules:{goods:{schema:'',actions,services:{}}},ownerPassword:crypto.randomUUID()})
  t.after(()=>shop.close())
  const staff={id:'staff',role:'seller',channel:'desk',rights:['receive','content']}
  const req={action:'channel.apply',key:crypto.randomUUID()}
  assert.equal(shop.invoke(staff,req).error.code,'UNAUTHORIZED')
  shop.db.prepare("INSERT INTO core_users(id,login,role,active,rights) VALUES('staff','staff','seller',1,?)")
    .run(JSON.stringify(staff.rights))
  assert.ok(shop.invoke(staff,req).ok)
  shop.db.prepare("UPDATE core_users SET rights=? WHERE id='staff'").run(JSON.stringify(['receive']))
  assert.equal(shop.invoke(staff,req).error.code,'FORBIDDEN')
})
test('the work clock counts elapsed time during a spring gap and the repeated autumn hour',t=>{
  const shop=createShop({file:':memory:',modules:{}})
  t.after(()=>shop.close())
  const c=shop.context(owner)
  c.config.timezone='America/New_York'
  Object.assign(c.config.schedule,{days:[7],open:'01:00',close:'04:00'})
  assert.equal(c.workAfter(Date.parse('2025-03-09T06:30:00Z'),1),'2025-03-09T07:30:00.000Z')
  assert.equal(c.workAfter(Date.parse('2025-11-02T05:30:00Z'),2),'2025-11-02T07:30:00.000Z')
})
