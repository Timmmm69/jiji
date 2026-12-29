import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
import {DatabaseSync} from 'node:sqlite'
import {createHmac,randomUUID} from 'node:crypto'
import {snapshot,origin,installId,botId} from './archive.mjs'
import {digest} from '../server/core/db.mjs'
import assert from 'node:assert/strict'
process.chdir(import.meta.dirname)
const home=process.env.OBLAKO_HOME??path.join(process.env.LOCALAPPDATA,'OblakoMG')
const secrets=JSON.parse(fs.readFileSync(path.join(home,'mg-cloud.json')))
const mode=process.argv[2]
if(!['desk','local'].includes(mode))throw Error('Choose local or desk')
const local=mode==='local'
let mf, send=fetch
if(local){
 secrets.SHOP_DESK_OWNER='301001'
 secrets.SHOP_DESK_VALIDATOR=createHmac('sha256','WebAppData').update(randomUUID()).digest('hex')
 const require=createRequire(new URL('../cloud/package.json',import.meta.url))
 const {Miniflare,convertV4MiniflareOptions}=require('miniflare')
 const cfg=JSON.parse(fs.readFileSync('wrangler.jsonc'))
 const script=fs.readFileSync('bundle-test.mjs','utf8')
 mf=new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',modules:true,script,
  compatibilityDate:cfg.compatibility_date,compatibilityFlags:cfg.compatibility_flags,durableObjects:{SHOP:{className:'OblakoShop',useSQLite:true}},bindings:{...cfg.vars,...secrets}}))
 send=mf.dispatchFetch.bind(mf)
}
let cookie,csrf
async function post(route,data,key){
 const url=origin+route
 const body=JSON.stringify(data)
 const headers={'content-type':'application/json'}
 if(key)headers['X-Shop-Signature']=createHmac('sha256',key).update('shop-v1\nPOST\n'+url+'\n'+body).digest('hex')
 if(route==='/admin/api'){
  headers.origin=origin
  if(cookie)headers.cookie=cookie
  if(csrf)headers['x-csrf-token']=csrf
 }
 const res=await send(url,{method:'POST',body,headers,redirect:'error',signal:AbortSignal.timeout(30000)})
 if(res.headers.get('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0]
 const result=await res.json().catch(()=>null)
 if(!result?.ok)throw Error([route,data.action||data.type,res.status,result?.error?.code,result?.error?.details?.stage].join(' '))
 if(result.data?.csrf)csrf=result.data.csrf
 return result.data
}
const admin=(action,input={})=>post('/admin/api',{action,input,key:randomUUID()})
const bridge=data=>post('/bridge',{botId,installId,ts:Date.now(),nonce:randomUUID(),...data},data.type==='task'?secrets.SHOP_TASK_SECRET:secrets.SHOP_TG_SECRET)
const mini=(action,input={},userId=101,key=randomUUID())=>bridge({type:'mini',userId,request:{action,input,key}})
try{
 if(local)await mf.ready
 if(local){
  const db=new DatabaseSync(path.join(home,'shop/shop.sqlite'),{readOnly:true})
  db.exec('BEGIN')
  const data=snapshot(db)
  db.exec('COMMIT')
  db.close()
  if(digest(JSON.stringify(data))!==secrets.IMPORT_HASH)throw Error('Source changed')
  const imported=await post('/bootstrap',{ts:Date.now(),data},secrets.MG_IMPORT_SECRET)
  if(imported.hash!==secrets.IMPORT_HASH)throw Error('Migration mismatch')
  console.log('Snapshot verified, existing:',!!imported.existing)
 }
 if(local)console.log('Tick',await bridge({type:'task',action:'tick',runId:'verify-'+randomUUID(),startedAt:Date.now(),step:0}))
 const session=await mini('session.get')
 assert.equal(session.config.name,'Облако')
 const {items}=await mini('catalog.search',{inStock:true})
 console.log('Series',items.length,session.config.name)
 if(local){
  const v=items[0].variant,key=randomUUID()
  const input={termsVersion:2,methodId:'chat',consent:true,fee:null,recipient:{contact:'QA'},lines:[{variantId:v.id,qty:1,price:v.price,version:v.version}]}
  const {order}=await mini('order.create',input,101,key)
  assert.equal((await mini('order.create',input,101,key)).order.id,order.id)
  assert.equal((await mini('order.mine',{},102)).orders.length,0)
  console.log('Isolated checkout/duplicate/access OK')
 }
 await admin('session.get')
 await admin('auth.login',{login:'owner',password:fs.readFileSync(path.join(home,'owner.txt'),'utf8').trim()})
 const s=await admin('session.get')
 assert.equal(s.actor.role,'owner')
 const orders=await admin('order.queue')
 const settings=await admin('settings.get')
 assert.equal(settings.history[0].digest,digest(JSON.stringify(settings.published)))
 const stock=await admin('receipt.list')
 const status=await admin('telegram.status')
 if(local){
  const {deskTests}=await import('./test-staff.mjs')
  await deskTests({send,bridge,admin,mini,origin,validator:secrets.SHOP_DESK_VALIDATOR})
 }
 if(mode==='desk'){
  const desk=JSON.parse(fs.readFileSync(path.join(home,'desk-secrets.json')))
  const {members,pending}=await admin('team.telegramList')
  assert(Array.isArray(pending))
  assert(members.some(m=>m.actor==='owner'&&m.user===desk.SHOP_DESK_OWNER&&m.active===1))
  const check=async userId=>(await bridge({type:'staff',action:'status',userId})).enabled
  assert(await check(Number(desk.SHOP_DESK_OWNER)))
  assert.equal(await check(101),false)
  console.log('Private owner binding verified; Telegram links:',members.length,'pending invites:',pending.length)
 }
 console.log('Admin',s.actor.role,'Orders',orders.orders.length,'Receipt units',stock.items[0].totals.stockQty,'Tasks',status.cloud?.tasks,'Last tick',status.cloud?.lastTick,'late',status.cloud?.late)
 await admin('auth.logout')
 for(const route of ['/admin/api','/bridge','/maintenance','/api','/bootstrap','/staff/api','/staff/open']){
  const res=await send(origin+route,{method:'POST',headers:{'content-type':'application/json'},body:'{}'})
  if(![400,401,403,404].includes(res.status))throw Error('unexpected public '+route+' '+res.status)
 }
 console.log('Private routes protected')
}catch(e){console.error(String(e.message).slice(0,140));if(local)console.log(e.stack?.split('\n').filter(s=>s.includes('test-staff.mjs')).slice(0,2));process.exitCode=1}
finally{if(mf)await mf.dispose()}
