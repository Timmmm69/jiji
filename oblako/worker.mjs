import {DurableObject} from 'cloudflare:workers'
import {durableDatabase} from '../cloud/db.mjs'
import {cloudModules} from '../cloud/modules.mjs'
import {meter,meterSchema,throttle} from '../cloud/meter.mjs'
import {bridge,bridgeSchema,checkMac,verifyBridge,priority} from './bridge.mjs'
import {openShop} from '../server/core/runtime.mjs'
import {digest} from '../server/core/db.mjs'
import {configuredKey} from '../server/core/fulfillment.mjs'
import {headers,statuses,dispatch} from '../server/core/api.mjs'
import {Failure,fail} from '../server/core/access.mjs'
import {origin,installId,botId,restore} from './archive.mjs'
import {staffSchema,setOwner,startDesk,checkDesk} from './staff.mjs'
const limits={'/admin/api':6144*1024,'/staff/api':6144*1024,'/staff/open':20000,'/bridge':128*1024,...(BOOTSTRAP?{'/bootstrap':1024*1024}:{})}
function reply({result,cookie}){
 return new Response(JSON.stringify(result),{status:result.ok?200:statuses[result.error.code]??500,
  headers:{...headers,'Content-Type':'application/json; charset=utf-8',...(cookie?{'Set-Cookie':cookie}:{})}})
}
function reject(e){
 return reply({result:{ok:false,error:e instanceof Failure?{code:e.code,details:e.details??{}}:{code:'UNAVAILABLE'}}})
}
function route(req,env){
 const path=new URL(req.url).pathname
 if(req.method!=='POST'||!Object.hasOwn(limits,path)||req.url!==origin+path)fail('NOT_FOUND')
 if(env.SHOP_ORIGIN!==origin||env.SHOP_TG_BOT_ID!==botId||env.SHOP_INSTALL_ID!==installId||env.SHOP_TG_CATEGORIES!=='liquid')fail('CHANNEL_CLOSED')
 if(path==='/admin/api'||path.startsWith('/staff/')?req.headers.get('origin')!==origin:req.headers.has('origin'))fail('FORBIDDEN')
 if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers.get('content-type')||'')||
    req.headers.has('content-encoding')||Number(req.headers.get('content-length'))>limits[path]||
    (req.headers.get('cookie')?.length??0)>8192)fail('VALIDATION')
 return path
}
export default {async fetch(req,env){
 try{
  route(req,env)
  return await env.SHOP.getByName(installId+'/'+env.SHOP_INSTANCE).fetch(req)
 }catch(e){return reject(e)}
}}
function setup(storage,env){
 const db=durableDatabase(storage)
 const key=configuredKey(env)
 if(!key)fail('CHANNEL_CLOSED')
 const cloud={tasks:true,delivery:true,categories:['liquid'],termsDigest:env.SHOP_TERMS_DIGEST,botId}
 const pilot={market:'MG',currency:'MGA',https:true,telegram:true,categories:cloud.categories,termsVersion:Number(env.SHOP_TERMS_VERSION)}
 const shop=openShop({mode:'pilot',pilot,cloud,ownerPassword:{hash:env.SHOP_OWNER_HASH,installId},fulfillmentKey:()=>key},()=>db,cloudModules)
 db.transactionSync(()=>db.exec(bridgeSchema+meterSchema+' CREATE TABLE IF NOT EXISTS mg_ready (id INTEGER PRIMARY KEY, hash TEXT NOT NULL);'))
 db.transactionSync(()=>{
  db.exec(staffSchema)
  if(db.prepare('SELECT id FROM mg_ready').get())setOwner(db,env)
 })
 shop.metrics=meter(db,Number(env.SHOP_REQUEST_BUDGET))
 cloud.usage=shop.metrics.read
 return shop
}
async function read(req,path){
 const reader=req.body?.getReader()
 if(!reader)fail('VALIDATION')
 let length=0
 const chunks=[]
 for(;;){
  const {done,value}=await reader.read()
  if(done)break
  if((length+=value.length)>limits[path]){await reader.cancel();fail('VALIDATION')}
  chunks.push(value)
 }
 try{
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))
  const body=JSON.parse(raw)
  if(body&&typeof body==='object'&&!Array.isArray(body)&&(length<=524288||body.action==='receipt.preview'||(BOOTSTRAP&&path==='/bootstrap')))return {raw,body}
 }catch{}
 fail('VALIDATION')
}
export class OblakoShop extends DurableObject {
 async fetch(req){
  const env=this.env
  try{
   const path=route(req,env)
   const {raw,body}=await read(req,path)
   if(path==='/bridge')verifyBridge(env,body,req,raw)
   if(BOOTSTRAP&&path==='/bootstrap'){
    checkMac(req,raw,env.MG_IMPORT_SECRET)
    if(!Number.isSafeInteger(body.ts)||Math.abs(Date.now()-body.ts)>60000)fail('UNAUTHORIZED')
    const shop=this.shop??=setup(this.ctx.storage,env)
    const ready=shop.db.prepare('SELECT hash FROM mg_ready').get()
    if(ready)return reply({result:{ok:true,data:{hash:ready.hash,existing:true}}})
    try{
     return reply(shop.metrics.run(shop.now(),'regular',()=>({result:{ok:true,data:restore(shop,body.data,env)}})))
    }catch(e){
     return reply({result:{ok:false,error:{code:'UNAVAILABLE',details:{stage:e instanceof Failure?e.code:['Wrong archive','Roundtrip failed','Already provisioned'].includes(e.message)?e.message:'import'}}}})
    }finally{this.shop=undefined}
   }
   const shop=this.shop??=setup(this.ctx.storage,env)
   if(!shop.db.prepare('SELECT 1 FROM mg_ready WHERE id=1').get())fail('CHANNEL_CLOSED')
   const service=path==='/bridge'
   const result=shop.metrics.run(shop.now(),service?priority(body):'regular',()=>{
    if(service)return {result:bridge(shop,body)}
    if(path==='/staff/open')return startDesk(shop,env,body.initData)
    const device=path==='/staff/api'
    const cookie=device?checkDesk(shop,req,body):req.headers.get('cookie')
    const request={headers:{cookie,'x-csrf-token':req.headers.get('x-csrf-token')??undefined},socket:{encrypted:true}}
    const out=dispatch(shop,request,body,true,throttle(shop.db,shop.now()))
    if(device)delete out.cookie
    if(out.result.ok&&body.action==='settings.get'){
     const latest=shop.db.prepare('SELECT config FROM core_versions ORDER BY version DESC LIMIT 1').get()
     out.result.data.history[0].digest=digest(latest.config)
    }
    return out
   })
   return reply(result)
  }catch(e){return reject(e)}
 }
}
