import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { lab, origin } from './lab.mjs'
import { runTransfer } from '../transfer-cli.mjs'
import { tables } from '../transfer-data.mjs'
import { transferSchema } from '../transfer.mjs'
import { createShop } from '../../server/core/index.mjs'
import { preset } from '../../public/store/methods.mjs'
import { token } from '../../server/core/db.mjs'

test('Перенос охватывает постоянные данные модулей и исключает временные доступы',t=>{
  const shop=createShop({mode:'demo',file:':memory:'})
  t.after(()=>shop.close())
  const {db}=shop
  db.exec(transferSchema)
  const skip=new Set(['core_migrations','core_install','core_sessions','core_recovery','goods_seed',
    'sqlite_sequence','telegram_phone','cloud_transfer','cloud_fragments'])
  const omitted={core_users:['ticket','expires'],telegram_consent:['challenge','until'],telegram_outbox:['ticket']}
  const schema=db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(t=>t.name)
  assert.deepEqual(tables.map(t=>t.name).sort(),schema.filter(name=>!skip.has(name)).sort())
  for (const {name,cols} of tables) {
    const columns=db.prepare('SELECT name FROM pragma_table_info(?)').all(name).map(c=>c.name)
    assert.deepEqual([...cols].sort(),columns.filter(c=>!omitted[name]?.includes(c)).sort(),name)
  }
})

test('Получатель и профиль Mini переживают перенос. Чужой ключ и одноразовый запрос телефона не работают', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'shop-fulfillment-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const s=await lab()
  t.after(()=>s.close())
  const {lines}=await s.prepare(3)
  const state=await s.owner.call('settings.get')
  const method={...preset('cdek-door','door1'),enabled:true,fee:3500,partial:true,eta:'Завтра',terms:'При получении'}
  const pickup={...preset('pickup','point1'),enabled:true,address:'Площадь, 1',hours:'10–18',eta:'Сегодня',terms:'По коду'}
  const fulfillment={seller:'Магазин',support:'',bot:'',paused:false,methods:[method,pickup]}
  const {revision}=await s.owner.call('settings.save',{revision:state.revision,config:{...state.published,fulfillment}})
  const publish={revision,reason:'Подключаем доставку'}
  assert.equal((await s.owner.send('settings.publish',publish)).error.details.reason,'key_required')
  const secret=randomBytes(32).toString('hex')
  await s.reload({SHOP_FULFILLMENT_KEY:secret})
  await s.owner.call('settings.publish',publish)
  const [{version,digest}]=(await s.owner.call('settings.get')).history
  assert.equal((await s.client().send('session.get')).error.code,'CHANNEL_CLOSED')
  await s.reload({SHOP_TERMS_VERSION:String(version),SHOP_TERMS_DIGEST:digest})
  await s.tick()
  const userId=421
  async function mini(action,input={},key=randomUUID()) {
    const result=await s.bridge({type:'mini',userId,request:{action,input,key}})
    assert.ok(result.ok,action+' '+JSON.stringify(result.error))
    return result.data
  }
  const recipient={name:'Иван Тестов',phone:'+70000000123',city:'Тестоград',address:'Тестовый дом 79'}
  const orderInput={methodId:method.id,fee:method.fee,consent:true,recipient,lines:[{...lines[0],qty:2}],termsVersion:version}
  const key=randomUUID()
  const {order}=await mini('order.create',orderInput,key)
  assert.equal(order.delivery.method.carrier,'cdek')
  assert.equal(order.delivery.fee,3500)
  assert.ok(!JSON.stringify(order).includes(recipient.phone))
  await mini('order.saveProfile',{version:0,methodId:method.id,consent:true,recipient})
  const change=async({id,version},action,params={})=>
    (await s.owner.call('order.change',{id,version,action,...params})).order
  const agreedAt=new Date(Date.now()+3600000).toISOString()
  const packing=await change(order,'agree',{agreedAt})
  const registered=await change(packing,'register',{tracking:'TEST-123'})
  const inTransit=await change(registered,'dispatch')
  const returning=await change(inTransit,'partial',{lines,consent:true})
  assert.equal(returning.status,'returning')
  const counter=await mini('order.create',{methodId:pickup.id,consent:true,fee:0,
    recipient:{contact:'TEST-PICKUP'},lines,termsVersion:version})
  const ready=await change(await change(counter.order,'agree',{agreedAt}),'ready')
  assert.equal(ready.delivery.codeValue,undefined)
  const code=(await mini('order.get',{id:ready.id})).order.delivery.codeValue
  assert.match(code,/^\d{6}$/)
  await mini('account.settings',{action:'skip'})
  await mini('saved.save',{query:{categoryId:'paper'},once:true,cadence:'daily'})
  const {challenge}=await mini('account.phoneBegin')
  const msg={chat:{id:userId,type:'private'},from:{id:userId},text:'/start'}
  assert.ok((await s.bridge({type:'update',update:{message:msg,update_id:1}})).ok)
  const archive=join(dir,'test.shop14')
  const options={SHOP_ARCHIVE_FILE:archive,SHOP_ARCHIVE_KEY:token()}
  const requests=[]
  async function transport(url,init) {
    assert.equal(url,origin+'/maintenance')
    const body=JSON.parse(init.body)
    requests.push(body.action)
    assert.ok(!init.body.includes(secret))
    const response=await s.fetch('/maintenance',init)
    if (response.ok && body.action==='read') {
      const reply=await response.clone().json()
      const text=Buffer.from(reply.data.part,'base64').toString()
      for (const privateValue of [secret,recipient.address,recipient.phone,challenge,'TEST-PICKUP','"codeValue"'])
        assert.ok(!text.includes(privateValue))
    }
    return response
  }
  const cli=(action,extra={})=>runTransfer(action,{...s.env,...options,SHOP_FULFILLMENT_KEY:secret,...extra},transport)
  await s.reload({SHOP_MAINTENANCE:'export',SHOP_MAINTENANCE_SECRET:token()})
  const summary=await cli('export-cloud')
  assert.ok(!readFileSync(archive).includes(recipient.phone))
  const wrong=randomBytes(32).toString('hex')
  await assert.rejects(cli('verify',{SHOP_FULFILLMENT_KEY:undefined}))
  await assert.rejects(cli('verify',{SHOP_FULFILLMENT_KEY:wrong}))
  assert.deepEqual(await cli('verify'),summary)
  const local=join(dir,'check')
  await cli('import-local',{SHOP_DATA_DIR:local})
  const db=new DatabaseSync(join(local,'shop.sqlite'),{readOnly:true})
  try {
    assert.equal(db.prepare('SELECT user_id FROM telegram_seen').get().user_id,'tg:'+userId)
    assert.equal(db.prepare('SELECT count(*) AS n FROM telegram_phone').get().n,0)
    assert.equal(db.prepare('SELECT cadence FROM store_prefs WHERE once_only=1').get().cadence,'daily')
    assert.equal(db.prepare('SELECT contact FROM trade_contacts').get().contact,'•••')
  } finally { db.close() }
  await s.reload({SHOP_INSTANCE:'receiver',SHOP_MAINTENANCE:'import',SHOP_FULFILLMENT_KEY:wrong})
  requests.length=0
  await assert.rejects(cli('import-cloud'))
  assert.deepEqual(requests,['begin'])
  await s.reload({SHOP_FULFILLMENT_KEY:secret})
  assert.deepEqual(await cli('import-cloud'),summary)
  await s.reload({SHOP_MAINTENANCE:'off',SHOP_MAINTENANCE_SECRET:''})
  assert.deepEqual((await mini('order.recipient',{id:order.id})).recipient,recipient)
  assert.deepEqual((await mini('order.profile')).recipient,recipient)
  assert.equal((await mini('account.status')).asked,true)
  assert.deepEqual(await mini('account.phoneRead',{challenge}),{closed:true})
  assert.equal((await mini('order.create',orderInput,key)).order.id,order.id)
  await s.owner.login()
  const stock=async()=> (await s.owner.call('goods.list')).items[0].stock
  assert.equal((await stock()).reserved,1)
  assert.equal((await stock()).transit,1)
  assert.equal((await mini('order.get',{id:ready.id})).order.delivery.codeValue,code)
  await change(ready,'complete',{code,consent:true})
  await change(returning,'receiveBack')
  const final=await stock()
  assert.deepEqual([final.transit,final.reserved,final.isolated,final.free],[0,0,1,0])
})
