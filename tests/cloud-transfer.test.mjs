import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { openShop } from '../server/core/runtime.mjs'
import { builtinModules, createShop } from '../server/core/index.mjs'
import { digest, transaction, hashPassword, token, verifyPassword } from '../server/core/db.mjs'
import { transfer, transferSchema, ensureReady, nextHash, startHash } from '../cloud/transfer.mjs'
import { runTransfer } from '../cloud/transfer-cli.mjs'
import { checkMac } from '../cloud/bridge.mjs'
import { headers,row,workbook } from './goods/workbook.mjs'

const pilot={market:'US',currency:'USD',termsVersion:2,https:true,telegram:true,categories:['paper']}
const owner={id:'owner',role:'owner',channel:'desk'}, buyer={id:'tg:101',role:'buyer',channel:'mini'}
const botId='123', password=randomUUID(),hash=hashPassword(password)

function folder(t) {
  const path=mkdtempSync(join(tmpdir(),'shop-transfer-'))
  t.after(()=>rmSync(path,{recursive:true,force:true}))
  return path
}

function fixture(t,id=randomUUID(),file=':memory:',opts={}) {
  const db=new DatabaseSync(file)
  db.exec('PRAGMA foreign_keys=ON')
  db.bootstrap=()=>({installId:id,hash})
  const shop=openShop({file,mode:'pilot',pilot,ownerPassword:{installId:id,hash},cloud:{botId},...opts},()=>db,builtinModules)
  t.after(()=>{if (db.isOpen) shop.close()})
  db.exec(transferSchema)
  return shop
}
const call=(s,mode,body)=>transaction(s.db,true,()=>transfer(s,mode,{installId:s.installId,...body}))
function capture(s) {
  const {manifest}=call(s,'export',{action:'begin'})
  const chunks=[]
  do {
    const body={action:'read',id:manifest.id,index:chunks.length}
    const chunk=call(s,'export',body)
    assert.deepEqual(call(s,'export',body),chunk)
    chunks.push(chunk)
  } while (!chunks.at(-1).done)
  return {begin:{action:'begin',manifest,hash:chunks.at(-1).hash,blocks:chunks.length},chunks,id:manifest.id}
}

test('transfer resumes after eviction, lost replies, split UTF-8 rows and deleted AUTOINCREMENT values',t=>{
  const file=join(folder(t),'shop.sqlite')
  const source=fixture(t)
  const db=source.db
  const payload=JSON.stringify({body:'А'.repeat(1680000)})
  const insert=db.prepare("INSERT INTO core_results VALUES(?,'web',?,?,?)")
  for (let i=0;i<300;i++) insert.run('web:buyer',digest('key'+i),digest('request'),i===10?payload:null)
  db.exec("INSERT INTO sqlite_sequence(name,seq) VALUES('store_matches',91)")
  const {begin,chunks,id}=capture(source)
  assert.ok(chunks.length>=5)
  let dest=fixture(t,source.installId,file)
  const send=body=>call(dest,'import',body)
  assert.deepEqual(send(begin),{next:0,ready:false})
  assert.throws(()=>send({action:'finish',id}))
  assert.throws(()=>send({action:'write',id,chunk:chunks[1]}))
  for (const chunk of chunks) {
    assert.ok(JSON.stringify(chunk).length<3*1024*1024)
    assert.throws(()=>ensureReady(dest),/UNAVAILABLE/)
    assert.throws(()=>call(dest,'export',{action:'begin'}))
    const body={action:'write',id,chunk}
    assert.throws(()=>send({...body,chunk:{...chunk,part:chunk.part+'e'}}))
    assert.equal(send(body).next,chunk.index+1)
    dest.close()
    dest=fixture(t,source.installId,file)
    assert.equal(send(begin).next,chunk.index+1)
    assert.equal(send(body).next,chunk.index+1)
  }
  assert.throws(()=>ensureReady(dest),/UNAVAILABLE/)
  assert.ok(send({action:'finish',id}).ready)
  assert.ok(send({action:'finish',id}).ready)
  ensureReady(dest)
  assert.equal(dest.db.prepare('SELECT count(*) AS n FROM core_results').get().n,300)
  assert.equal(dest.db.prepare('SELECT result FROM core_results WHERE key=?').get(digest('key10')).result===payload,true)
  assert.equal(dest.db.prepare("SELECT seq FROM sqlite_sequence WHERE name='store_matches'").get().seq,91)
  assert.throws(()=>send({...begin,manifest:{...begin.manifest,id:randomUUID()}}))
  dest.close()
})

test('transfer rejects another installation, migration, category, bot, untrusted role, dirty target and thaw',t=>{
  const s=fixture(t), dest=fixture(t,s.installId)
  const {begin,chunks,id}=capture(s)
  for (const patch of [
    {installId:randomUUID()},{migrations:digest('different')},{policy:{...begin.manifest.policy,market:'CA'}},
    {botId:'222'},{format:'other'}
  ]) assert.throws(()=>call(dest,'import',{...begin,manifest:{...begin.manifest,...patch}}))
  ensureReady(s)
  assert.throws(()=>call(s,'export',{action:'read',id,index:0}))
  const used=fixture(t,s.installId)
  ensureReady(used)
  assert.throws(()=>call(used,'import',begin))
  dest.db.exec("INSERT INTO core_sessions VALUES('h','desk','owner','csrf',2000)")
  assert.throws(()=>call(dest,'import',begin))
  dest.db.exec('DELETE FROM core_sessions')
  const chunk={...chunks[0]}
  const raw=Buffer.from(chunk.part,'base64').toString().replace('"owner","owner","owner","[]"',
    '"owner","owner","owner","[\\"team\\"]"')
  chunk.part=Buffer.from(raw).toString('base64')
  assert.notEqual(chunk.part===chunks[0].part,true)
  chunk.hash=nextHash(startHash(begin.manifest),chunk)
  call(dest,'import',{...begin,hash:chunk.hash})
  assert.throws(()=>call(dest,'import',{action:'write',id,chunk}))
  assert.throws(()=>ensureReady(dest))
  assert.equal(dest.db.prepare("SELECT rights FROM core_users WHERE id='owner'").get().rights,'[]')
  s.db.exec("INSERT INTO goods_series VALUES('bad','x','x','paper','regulated',NULL)")
  assert.throws(()=>capture(s))
  s.db.exec("DELETE FROM goods_series; UPDATE telegram_delivery SET bot_id='999'")
  assert.throws(()=>capture(s))
  s.db.exec("UPDATE telegram_delivery SET bot_id=NULL; "+
    "INSERT INTO goods_series VALUES('g','x','x','paper','safe',NULL); "+
    "INSERT INTO goods_variants(id,seriesId,label,description,attrs,createdAt) VALUES('v','g','x','x','{}',1); "+
    "INSERT INTO trade_movements(id,variantId,at,actorId,type,entityId,physical,reserved) VALUES('m','v',1,'owner','receive','r',2,1)")
  assert.throws(()=>capture(s))
  assert.throws(()=>call(s,'off',{action:'begin'}))
})

function sample(s,file) {
  const invoke=(action,input,key=randomUUID(),actor=owner)=>{
    const result=s.invoke(actor,{action,input,key})
    assert.ok(result.ok,JSON.stringify(result.error))
    return result.data
  }
  const cfg=invoke('settings.get',{}).published
  cfg.currency=pilot.currency
  const draft=invoke('settings.save',{config:cfg,revision:1})
  invoke('settings.publish',{revision:draft.revision,reason:'Проверка'})
  s.close()
  s=createShop({file,mode:'pilot',pilot})
  const fileBase64=workbook(row(7,headers)+row(8,['X','Блокнот Лист Поле [A5] (01. Лён)',2,'шт',75,150])).toString('base64')
  const d=invoke('receipt.preview',{fileBase64,sourceId:'Тест',number:'1',date:'2026-12-23'})
  invoke('receipt.accept',{draftId:d.draftId,version:d.version,rows:d.rows.map(r=>({...r,confirmed:true}))})
  const {id,version}=invoke('goods.list',{}).items[0]
  const price=8500
  const priced=invoke('goods.price',{id,version,price}).product
  const item=invoke('goods.publish',{id,version:priced.version,published:true}).product
  s.db.exec("UPDATE telegram_delivery SET bot_id='123',resume_at=53; "+
    "INSERT INTO telegram_consent VALUES ('tg:101',1,0,'challenge',2000,1,3),('tg:102',0,1,NULL,NULL,1,4); "+
    "INSERT INTO telegram_updates VALUES ('123',12,NULL,1,403); INSERT INTO telegram_nonce VALUES('test_nonce',8888); "+
    "INSERT INTO core_sessions VALUES('h','desk','owner','csrf',2000); INSERT INTO core_recovery VALUES('web:buyer','recover',2000)")
  const request={action:'order.create',key:randomUUID(),input:{contact:'TEST_CONTACT',termsVersion:2,
    lines:[{variantId:id,price,qty:1,version:item.version}]}}
  const result=invoke(request.action,request.input,request.key,buyer)
  s.db.exec("UPDATE telegram_outbox SET state='sending',ticket='attempt',attempts=1; "+
    "INSERT INTO telegram_attempts SELECT 'attempt',id,at,'sending',NULL FROM telegram_outbox")
  const seller=randomUUID()
  s.db.prepare('INSERT INTO core_users VALUES(?,?,?,?,?,?,NULL,NULL)').run(seller,'seller','seller','["stock"]',1,hash)
  s.db.prepare('INSERT INTO core_users VALUES(?,?,?,?,?,NULL,?,?)').run(randomUUID(),'editor','editor','[]',0,'invite',500)
  return {request,result,seller,source:s}
}

function config(dir,id) {
  return {SHOP_DATA_DIR:dir,SHOP_INSTALL_ID:id,SHOP_MARKET:'US',SHOP_CURRENCY:'USD',SHOP_TERMS_VERSION:'2',
    SHOP_TG_CATEGORIES:'paper',SHOP_TG_BOT_ID:botId,SHOP_ARCHIVE_FILE:join(dir,'test.shop14'),SHOP_ARCHIVE_KEY:token(),
    SHOP_MAINTENANCE_SECRET:token(),SHOP_ORIGIN:'https://shop.invalid',SHOP_INSTANCE:'new'}
}

test('CLI transfers XLSX receipt, order, stock, roles, consent and uncertain delivery through signed maintenance and back',async t=>{
  const dir=folder(t)
  const file=join(dir,'shop.sqlite')
  const {request,result,seller,source}=sample(createShop({file,mode:'pilot',pilot,ownerPassword:password}),file)
  t.after(()=>{if(source.db.isOpen)source.close()})
  const env=config(dir,source.installId)
  const expected=await runTransfer('export-local',env)
  assert.equal(expected.version,2)
  assert.equal(source.db.prepare('SELECT state FROM telegram_outbox').get().state,'sending')
  assert.equal(source.db.prepare('SELECT count(*) AS n FROM core_sessions').get().n,1)
  assert.equal(readFileSync(env.SHOP_ARCHIVE_FILE).includes('TEST_CONTACT'),false)
  source.close()
  const cloud=fixture(t,source.installId)
  let mode='import',lost=true
  const send=(url,opts)=>{
    assert.equal(url,'https://shop.invalid/maintenance')
    assert.equal(opts.redirect,'error')
    const request=new Request(url,opts)
    checkMac(request,opts.body,env.SHOP_MAINTENANCE_SECRET)
    const body=JSON.parse(opts.body)
    assert.equal(body.instance,env.SHOP_INSTANCE)
    const data=call(cloud,mode,body)
    if (lost && body.action==='write') {
      lost=false
      throw Error('lost reply')
    }
    return Response.json({ok:true,data})
  }
  await assert.rejects(runTransfer('import-cloud',env,send),/lost reply/)
  assert.throws(()=>ensureReady(cloud))
  assert.deepEqual(await runTransfer('import-cloud',env,send),expected)
  ensureReady(cloud)
  cloud.db.prepare('INSERT INTO cloud_steps VALUES(?,?,?)').run('test:1:next',500,'{"duplicate":true,"more":false}')
  mode='export'
  env.SHOP_ARCHIVE_FILE=join(dir,'return.shop14')
  assert.deepEqual(await runTransfer('export-cloud',env,send),expected)
  const target=join(dir,'rollback')
  env.SHOP_DATA_DIR=target
  assert.deepEqual(await runTransfer('import-local',env),expected)
  await assert.rejects(runTransfer('import-local',env))
  const restored=createShop({file:join(target,'shop.sqlite'),mode:'pilot',pilot})
  t.after(()=>{if (restored.db.isOpen) restored.close()})
  const {db}=restored
  const one=sql=>db.prepare(sql).get()
  assert.ok(verifyPassword(password,one("SELECT hash FROM core_users WHERE id='owner'").hash))
  assert.deepEqual(restored.invoke(buyer,request),{ok:true,data:result})
  assert.deepEqual({...one('SELECT physical,reserved,free FROM trade_stock')},{physical:2,reserved:1,free:1})
  assert.ok(restored.context({id:seller,channel:'desk',role:'seller'}).can('stock'))
  assert.ok(!restored.context({id:seller,channel:'desk',role:'seller'}).can('team'))
  assert.ok(!one('SELECT 1 FROM core_sessions UNION ALL SELECT 1 FROM core_recovery UNION ALL SELECT 1 FROM core_users WHERE ticket IS NOT NULL OR expires IS NOT NULL'))
  assert.equal(one('SELECT outcome FROM telegram_attempts').outcome,'unknown')
  assert.deepEqual({...one('SELECT state,ticket FROM telegram_outbox')},{state:'unknown',ticket:null})
  assert.ok(!one('SELECT 1 FROM telegram_consent WHERE challenge IS NOT NULL OR until IS NOT NULL'))
  assert.equal(one("SELECT blocked FROM telegram_consent WHERE user_id='tg:102'").blocked,1)
  assert.equal(one('SELECT reported FROM telegram_updates').reported,403)
  assert.equal(one('SELECT resume_at FROM telegram_delivery').resume_at,53)
  assert.ok(one('SELECT 1 FROM telegram_nonce'))
  assert.ok(one('SELECT 1 FROM cloud_steps'))
  restored.close()
  const damaged=readFileSync(env.SHOP_ARCHIVE_FILE)
  damaged[damaged.length-1]^=1
  writeFileSync(env.SHOP_ARCHIVE_FILE,damaged)
  let sent=false
  await assert.rejects(runTransfer('import-cloud',env,()=>{sent=true}))
  assert.ok(!sent)
})

test('CLI rejects demo, closed and unknown migration history without changing the source',async t=>{
  for (const mode of ['demo','closed','pilot']) {
    const dir=folder(t)
    const s=createShop({file:join(dir,'shop.sqlite'),mode,pilot,ownerPassword:password})
    const env=config(dir,s.installId)
    if (mode==='pilot') s.db.exec("UPDATE core_migrations SET digest='bad' WHERE name='core'")
    s.close()
    await assert.rejects(runTransfer('export-local',env))
  }
})

test('prior pilot schema upgrades only on snapshot and blocked old notifications remain invalid',async t=>{
  const dir=folder(t),file=join(dir,'shop.sqlite')
  const modules=builtinModules()
  modules.telegram={...modules.telegram,migrations:modules.telegram.migrations.slice(0,1)}
  const source=createShop({file,mode:'pilot',pilot,modules,ownerPassword:password})
  const env=config(dir,source.installId)
  source.db.exec("UPDATE telegram_delivery SET bot_id='123'; "+
    "INSERT INTO telegram_consent VALUES('tg:101',0,1,NULL,NULL,1); "+
    "INSERT INTO telegram_outbox VALUES('event','tg:101','saved.match','v',1,'{}','text',1,1,2,3,'pending',0,0,NULL,1)")
  source.close()
  await runTransfer('export-local',env)
  const before=new DatabaseSync(file,{readOnly:true})
  try {
    assert.equal(before.prepare("SELECT max(version) AS v FROM core_migrations WHERE name='telegram'").get().v,2)
    assert.throws(()=>before.prepare('SELECT consent_generation FROM telegram_outbox'))
  } finally { before.close() }
  env.SHOP_DATA_DIR=join(dir,'verified')
  await runTransfer('import-local',env)
  const copy=new DatabaseSync(join(env.SHOP_DATA_DIR,'shop.sqlite'),{readOnly:true})
  try {
    assert.equal(copy.prepare('SELECT consent_generation FROM telegram_outbox').get().consent_generation,-1)
    assert.equal(copy.prepare('SELECT blocked FROM telegram_consent').get().blocked,1)
  } finally { copy.close() }
  await assert.rejects(runTransfer('verify',{...env,SHOP_ARCHIVE_KEY:token()}))
  await assert.rejects(runTransfer('verify',{...env,SHOP_TG_BOT_ID:'456'}))
})
