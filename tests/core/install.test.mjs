import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes,randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync,rmSync,writeFileSync,existsSync,readdirSync,renameSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createShop } from '../../server/core/index.mjs'
import { newSession } from '../../server/core/auth.mjs'
import { createMetrics } from '../../server/core/metrics.mjs'
import { openInstall } from '../../server/core/install.mjs'
import { createHttp } from '../../server/core/http.mjs'
import { preset } from '../../public/store/methods.mjs'

function temp(t) {
  const folder=mkdtempSync(join(tmpdir(),'shop-core-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true,maxRetries:4}))
  return folder
}
function manage(command,folder,backup,password,key) {
  return execFileSync(process.execPath,['scripts/manage.mjs',command],{
    cwd:fileURLToPath(new URL('../../',import.meta.url)),windowsHide:true,encoding:'utf8',stdio:'pipe',
    env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,SHOP_DATA_DIR:folder,
      SHOP_BACKUP_FILE:backup,SHOP_OWNER_PASSWORD:password,SHOP_FULFILLMENT_KEY:key}
  })
}
test('checksummed migrations run once and roll back as a unit',t=>{
  const file=join(temp(t),'migrate.sqlite')
  function open(migrations=[],schema='CREATE TABLE goods_test(value INTEGER)') {
    return createShop({file,modules:{goods:{schema,migrations,actions:{},services:{}}}})
  }
  const original=open()
  const id=original.installId
  original.db.exec('INSERT INTO goods_test VALUES(1)')
  original.close()
  const step='UPDATE goods_test SET value=value+1'
  assert.throws(()=>open([step,'INSERT INTO goods_missing VALUES(0)']))
  assert.throws(()=>open([],'CREATE TABLE goods_test(another INTEGER)'),/миграция/)
  for(let i=0;i<2;i++){
    const shop=open([step])
    assert.equal(shop.installId,id)
    assert.equal(shop.db.prepare('SELECT value FROM goods_test').get().value,2)
    shop.close()
  }
  assert.throws(()=>open(),/новее/)
})
test('CLI demo, locked mode, owner persistence, live backup and isolated restore',t=>{
  const root=temp(t),dir=join(root,'first'),copy=join(root,'restored')
  const password=randomUUID(),other=randomUUID()
  const run=(command,folder=dir,pw=password)=>manage(command,folder,join(root,'backup.sqlite'),pw)
  assert.ok(!run('demo').includes(password))
  const before=JSON.parse(run('check'))
  assert.ok(before.movements>0)
  run('demo',dir,other)
  assert.deepEqual(JSON.parse(run('check')),before)
  assert.throws(()=>run('init'))
  const original=createShop({file:join(dir,'shop.sqlite'),mode:'demo'})
  try {
    const login=p=>original.invoke({id:'guest',role:'guest',channel:'desk'},{
      action:'auth.login',key:randomUUID(),input:{login:'owner',password:p}})
    assert.ok(login(password).ok)
    assert.equal(login(other).error.code,'UNAUTHORIZED')
    newSession(original.db,'desk',Date.now(),'owner')
    original.db.exec("INSERT INTO core_recovery VALUES('web:test','synthetic',9999999999999);"+
      "INSERT INTO core_users(id,login,role,rights,active,ticket,expires) VALUES('a','test','seller','[]',0,'synthetic',9999999999999)")
    run('backup')
    assert.throws(()=>run('backup'))
    run('restore',copy)
    assert.throws(()=>run('restore',dir))
    assert.deepEqual(JSON.parse(run('check',copy)),before)
    const clone=createShop({file:join(copy,'shop.sqlite'),mode:'demo'})
    try {
      assert.equal(clone.db.prepare('SELECT count(*) n FROM core_sessions').get().n,0)
      assert.equal(clone.db.prepare('SELECT count(*) n FROM core_recovery').get().n,0)
      assert.equal(clone.db.prepare('SELECT ticket FROM core_users WHERE id=?').get('a').ticket,null)
      assert.equal(original.db.prepare('SELECT ticket FROM core_users WHERE id=?').get('a').ticket,'synthetic')
      assert.equal(original.db.prepare('SELECT count(*) n FROM core_sessions').get().n,1)
    } finally { clone.close() }
  } finally { original.close() }
})
const buyer={id:'web:backup',role:'buyer',channel:'web'}
const owner={id:'owner',role:'owner',channel:'desk'}
const recipient={city:'Орёл',name:'Иван Примеров',phone:'+79000000001',address:'Тестовый адрес'}
const profile={methodId:'door',recipient,version:0,consent:true}
function call(shop,actor,action,input={}) {
  const result=shop.invoke(actor,{action,input,key:randomUUID()})
  assert.equal(result.ok,true,JSON.stringify(result.error))
  return result.data
}
function prepareDelivery(shop) {
  const {published:config,revision}=call(shop,owner,'settings.get')
  if (shop.mode==='pilot') config.currency='EUR'
  const way={...preset('cdek-door',profile.methodId),enabled:true,eta:'Завтра',terms:'При получении'}
  config.fulfillment={seller:'Продавец',support:'',bot:'',paused:false,methods:[way]}
  return {revision:call(shop,owner,'settings.save',{config,revision}).revision,reason:'Условия получения'}
}

test('demo backup authenticates both record types, carries its sidecar and drops pending Telegram contacts',t=>{
  let shop
  t.after(()=>shop?.close())
  const root=temp(t),dir=join(root,'demo'),dest=join(root,'copy'),file=join(root,'snapshot.sqlite')
  const sidecar=join(dir,'shop.sqlite.fulfillment-key')
  shop=openInstall(dir,{mode:'demo',ownerPassword:randomUUID(),env:{}})
  shop.seed()
  call(shop,owner,'settings.publish',prepareDelivery(shop))
  assert.ok(existsSync(sidecar))
  call(shop,buyer,'order.saveProfile',profile)
  const c=shop.context(buyer)
  const {id:variantId,price,version}=c.s.goods.all(c).find(p=>c.s.trade.stock(c,p.id).free>0)
  const {order}=call(shop,buyer,'order.create',{...profile,termsVersion:2,fee:null,lines:[{variantId,price,version,qty:1}]})
  shop.db.prepare('INSERT INTO telegram_phone VALUES(?,?,?,?)').run('tg:10001','challenge',Date.now()+90000,'+79000000000')
  manage('backup',dir,file)
  assert.ok(existsSync(file+'.fulfillment-key'))
  assert.ok(shop.db.prepare('SELECT 1 FROM telegram_phone').get())
  shop.close();shop=null
  renameSync(sidecar,sidecar+'.held')
  shop=openInstall(dir,{env:{}})
  assert.equal(shop.invoke({...buyer,id:'web:other'},{action:'order.saveProfile',key:randomUUID(),input:profile}).error.code,'UNAVAILABLE')
  assert.equal(existsSync(sidecar),false)
  assert.throws(()=>manage('check',dir))
  shop.close();shop=null
  manage('restore',dest,file)
  shop=openInstall(dest,{env:{}})
  assert.deepEqual(call(shop,buyer,'order.recipient',{id:order.id}).recipient,recipient)
  assert.deepEqual(call(shop,buyer,'order.profile').recipient,recipient)
  assert.equal(shop.db.prepare('SELECT 1 FROM telegram_phone').get(),undefined)
  shop.db.exec("UPDATE trade_profiles SET private='broken'")
  const broken=join(root,'broken.sqlite')
  assert.throws(()=>manage('backup',dest,broken))
  assert.equal(existsSync(broken),false)
  assert.equal(existsSync(broken+'.fulfillment-key'),false)
})

test('pilot publishes, backs up and restores only with the separate fulfillment secret',t=>{
  let shop
  t.after(()=>shop?.close())
  const root=temp(t),dir=join(root,'pilot'),dest=join(root,'copy'),file=join(root,'snapshot.sqlite')
  const env={SHOP_ORIGIN:'https://pilot.invalid',SHOP_TLS_CERT:'unused-cert',SHOP_TLS_KEY:'unused-key',
    SHOP_MARKET:'ZZ',SHOP_CURRENCY:'EUR',SHOP_TERMS_VERSION:'2'}
  shop=openInstall(dir,{mode:'pilot',ownerPassword:randomUUID(),env})
  const input=prepareDelivery(shop)
  const publish=()=>shop.invoke(owner,{action:'settings.publish',input,key:randomUUID()})
  assert.equal(publish().error.details.reason,'key_required')
  shop.close();shop=null
  shop=openInstall(dir,{env:{...env,SHOP_FULFILLMENT_KEY:'incorrect'}})
  assert.equal(publish().error.details.reason,'key_required')
  shop.close();shop=null
  const key=randomBytes(32).toString('hex'),other=randomBytes(32).toString('hex')
  env.SHOP_FULFILLMENT_KEY=key
  assert.throws(()=>openInstall(dir,{env:{...env,SHOP_TG_SECRET:key}}),/отдельный секрет/)
  shop=openInstall(dir,{env})
  assert.equal(publish().ok,true)
  shop.close();shop=null
  shop=openInstall(dir,{env})
  call(shop,buyer,'order.saveProfile',profile)
  assert.equal(existsSync(join(dir,'shop.sqlite.fulfillment-key')),false)
  assert.throws(()=>manage('backup',dir,file))
  assert.ok(!manage('backup',dir,file,undefined,key).includes(key))
  assert.equal(existsSync(file+'.fulfillment-key'),false)
  shop.close();shop=null
  assert.throws(()=>manage('restore',dest,file,undefined,other))
  assert.deepEqual(readdirSync(dest),[])
  manage('restore',dest,file,undefined,key)
  shop=openInstall(dest,{env:{...env,SHOP_FULFILLMENT_KEY:other}})
  assert.equal(shop.invoke({...buyer,id:'web:other'},{action:'order.saveProfile',key:randomUUID(),input:profile}).error.code,'UNAVAILABLE')
  shop.close();shop=null
  shop=openInstall(dest,{env})
  assert.deepEqual(call(shop,buyer,'order.profile').recipient,recipient)
})

test('a failed restore cannot expose a launchable database with old sessions',t=>{
  const root=temp(t),dir=join(root,'src'),copy=join(root,'dst'),file=join(root,'snapshot.sqlite')
  manage('init',dir,file,randomUUID())
  const source=openInstall(dir)
  try {
    newSession(source.db,'desk',Date.now(),'owner')
    source.db.exec("CREATE TRIGGER refuse_revoke BEFORE DELETE ON core_sessions BEGIN SELECT RAISE(ABORT,'test'); END")
  } finally { source.close() }
  manage('backup',dir,file)
  assert.throws(()=>manage('restore',copy,file))
  assert.equal(existsSync(join(copy,'shop.sqlite')),false)
  assert.deepEqual(readdirSync(copy),[])
  const db=new DatabaseSync(file)
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM core_sessions').get().n,1)
    db.exec('DROP TRIGGER refuse_revoke')
  } finally { db.close() }
  manage('restore',copy,file)
  assert.equal(JSON.parse(manage('check',copy,file)).mode,'closed')
})

test('empty files, lost owners and incompatible migration history fail closed',t=>{
  const dir=temp(t),file=join(dir,'shop.sqlite'),copy=join(dir,'copy.sqlite')
  writeFileSync(file,'')
  assert.throws(()=>manage('init',dir,copy,randomUUID()))
  for (const sql of [
    "UPDATE core_migrations SET digest='changed' WHERE name='core'",
    "INSERT INTO core_migrations VALUES('future',1,'unknown')",
    "DELETE FROM core_users WHERE role='owner'",
    'DELETE FROM core_versions'
  ]) {
    const broken=temp(t)
    const shop=openInstall(broken,{mode:'closed',ownerPassword:randomUUID()})
    try { shop.db.exec(sql) } finally { shop.close() }
    assert.throws(()=>manage('check',broken,copy))
    assert.throws(()=>manage('backup',broken,copy))
    assert.equal(existsSync(copy),false)
    assert.throws(()=>openInstall(broken))
  }
})

test('pilot binds immutable market and categories, requiring approval at restart for each publication',t=>{
  let shop
  t.after(()=>shop?.close())
  const dir=temp(t)
  const env={SHOP_ORIGIN:'https://pilot.invalid',SHOP_TLS_CERT:'unused-cert',SHOP_TLS_KEY:'unused-key',
    SHOP_MARKET:'ZZ',SHOP_CURRENCY:'EUR',SHOP_TERMS_VERSION:'2',SHOP_TG_BRIDGE:'1',SHOP_TG_CATEGORIES:'paper'}
  const owner={id:'owner',role:'owner',channel:'desk'}
  const buyer={id:'web:test',role:'buyer',channel:'web'}
  const start=(patch={})=>openInstall(dir,{env:{...env,...patch}})
  shop=openInstall(dir,{mode:'pilot',ownerPassword:randomUUID(),env})
  const call=(action,input={})=>shop.invoke(owner,{action,input,key:randomUUID()}).data
  const session=()=>shop.invoke(buyer,{action:'session.get'})
  function publish(name) {
    const {published:config,revision}=call('settings.get')
    Object.assign(config,{name,currency:'EUR'})
    const saved=call('settings.save',{config,revision})
    return call('settings.publish',{revision:saved.revision,reason:'Проверка допуска'}).published.version
  }
  assert.throws(()=>createHttp(shop),/HTTPS/)
  assert.equal(session().error.code,'CHANNEL_CLOSED')
  const config=call('settings.get').published
  config.currency='USD'
  assert.equal(shop.invoke(owner,{action:'settings.save',input:{config,revision:1},key:randomUUID()}).error?.code,'VALIDATION')
  assert.equal(publish('Проверка'),2)
  assert.equal(session().error?.code,'CHANNEL_CLOSED')
  assert.deepEqual(shop.context(owner).allowedCategories,[])
  shop.close();shop=null
  for(const patch of [{SHOP_MARKET:'XY'},{SHOP_CURRENCY:'USD'},{SHOP_TG_CATEGORIES:'tools'},
    {SHOP_ORIGIN:'https://pilot.invalid/path'},{SHOP_TLS_CERT:''},{SHOP_TERMS_VERSION:'0'}])
    assert.throws(()=>start(patch))
  shop=start()
  assert.equal(session().data.config.version,2)
  assert.deepEqual(shop.context(owner).allowedCategories,['paper'])
  assert.equal(publish('Следующая редакция'),3)
  assert.equal(session().error.code,'CHANNEL_CLOSED')
  shop.close()
  shop=start()
  assert.equal(session().error.code,'CHANNEL_CLOSED')
  shop.close()
  shop=start({SHOP_TERMS_VERSION:'3'})
  assert.equal(session().data.config.version,3)
})
test('a channel which becomes empty or untrusted no longer serves prior writes, text or events',t=>{
  const item={id:'test',categoryId:'paper',price:1100,published:true,kind:'safe'}
  let safe=true,events=0
  const goods={schema:'',actions:{'test.add':{access:'buyer',write:true,run(c){
    c.emit({userId:'tg:123'})
    return {value:1}
  }}},services:{all:()=>[item],channelSafe:()=>safe}}
  const telegram={schema:'',actions:{},services:{enqueue:()=>++events}}
  const shop=createShop({file:':memory:',mode:'demo',modules:{goods,telegram}})
  t.after(()=>shop.close())
  const actor={id:'tg:123',role:'buyer',channel:'mini'},c=shop.context(actor)
  const request={action:'test.add',key:randomUUID()}
  assert.ok(shop.invoke(actor,request).ok)
  assert.equal(events,1)
  safe=false
  assert.equal(shop.invoke(actor,request).error.code,'CHANNEL_CLOSED')
  assert.equal(c.visible(item),false)
  assert.equal(c.text('core.error.UNAVAILABLE'),'')
  c.emit({userId:'tg:123'})
  assert.equal(events,1)
  safe=true
  item.published=false
  assert.equal(shop.invoke(actor,{action:'session.get'}).error.code,'CHANNEL_CLOSED')
})
test('aggregate metrics and budget signals never contain request details',t=>{
  let shop
  t.after(()=>shop?.close())
  const file=join(temp(t),'metrics.sqlite')
  shop=createShop({file,modules:{}})
  const m=shop.metrics=createMetrics(file,20)
  for(let i=0;i<14;i++) m.http(200,2)
  m.job()
  assert.equal(m.read().level,'warning')
  for(let i=0;i<3;i++) m.http(503,4)
  const req={action:'metrics.get'}
  assert.equal(shop.invoke({id:'employee',role:'seller',channel:'desk'},req).error.code,'FORBIDDEN')
  const {data}=shop.invoke({id:'owner',role:'owner',channel:'desk'},req)
  assert.deepEqual([data.requests,data.errors,data.jobs,data.level],[17,3,1,'reduce'])
  assert.ok(data.dbBytes>0)
})
