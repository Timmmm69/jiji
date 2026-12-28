import { DurableObject } from 'cloudflare:workers'
import { durableDatabase } from './db.mjs'
import { openShop } from '../server/core/runtime.mjs'
import { digest } from '../server/core/db.mjs'
import { configuredKey } from '../server/core/fulfillment.mjs'
import { headers, statuses, dispatch } from '../server/core/api.mjs'
import { Failure, fail } from '../server/core/access.mjs'
import { cloudModules } from './modules.mjs'
import { transferSchema, transfer, ensureReady } from './transfer.mjs'
import { bridge, bridgeSchema, verifyBridge, checkMac, keyOK, priority } from './bridge.mjs'
import { meter, meterSchema, throttle } from './meter.mjs'

const maxBody = { '/maintenance':3*1024*1024, '/api':512*1024, '/admin/api':6144*1024, '/bridge':128*1024 }
const jsonHeaders = {...headers,'Content-Type':'application/json; charset=utf-8'}
const response = ({result,cookie,reduce,encoded}) => {
  const status=result.ok ? 200 : statuses[result.error.code] ?? 500
  return new Response(encoded??JSON.stringify(result),{status,headers:{
    ...jsonHeaders,...(cookie?{'Set-Cookie':cookie}:{}),...(reduce?{'X-Shop-Reduce':'1'}:{})
  }})
}
const reject = error => response({result:{ok:false,error:error instanceof Failure
  ? {code:error.code,details:error.details??{}} : {code:'UNAVAILABLE',details:{}}}})

function route(request,env) {
  const url=new URL(request.url)
  const path=url.pathname
  if (env.SHOP_PLAN!=='free-confirmed' || url.protocol!=='https:' || env.SHOP_ORIGIN!==url.origin ||
      !env.SHOP_INSTALL_ID || !env.SHOP_INSTANCE) fail('CHANNEL_CLOSED')
  if (request.method!=='POST' || !Object.hasOwn(maxBody,path) || request.url!==url.origin+path) fail('NOT_FOUND')
  const frozen=['export','import'].includes(env.SHOP_MAINTENANCE)
  if (path==='/maintenance' ? !frozen : env.SHOP_MAINTENANCE!=='off') fail('CHANNEL_CLOSED')
  if (path==='/bridge'||path==='/maintenance' ? request.headers.has('origin') : request.headers.get('origin')!==url.origin) fail('FORBIDDEN')
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(request.headers.get('content-type')) ||
      request.headers.has('content-encoding') || Number(request.headers.get('content-length'))>maxBody[path] ||
      (request.headers.get('cookie')?.length??0)>8192) fail('VALIDATION')
  return path
}

// Forward the stream unchanged. JSON, XLSX, password checks and SQL all run
// inside the object. No Worker timer, deferred callback or outbound HTTP.
export default {
  async fetch(request,env) {
    try {
      route(request,env)
      const id=env.SHOP.idFromName(env.SHOP_INSTALL_ID+'/'+env.SHOP_INSTANCE)
      return await env.SHOP.get(id).fetch(request)
    } catch (error) { return reject(error) }
  }
}

async function read(request,path) {
  if (!request.body) fail('VALIDATION')
  const reader=request.body.getReader()
  const parts=[]
  let size=0
  for (;;) {
    const {done,value}=await reader.read()
    if (done) break
    size+=value.byteLength
    if (size>maxBody[path]) {
      await reader.cancel()
      fail('VALIDATION',{field:'body',reason:'size'})
    }
    parts.push(value)
  }
  try {
    const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(parts))
    const body=JSON.parse(raw)
    if (body && typeof body==='object' && !Array.isArray(body) &&
        (size<=512*1024 || path==='/maintenance' || body.action==='receipt.preview')) return {raw,body}
  } catch {}
  fail('VALIDATION')
}

function setup(storage,env) {
  const db=durableDatabase(storage)
  const key=configuredKey(env)
  const budget=Number(env.SHOP_REQUEST_BUDGET)
  if (!Number.isSafeInteger(budget) || budget<1 || budget>80000 ||
      !/^[\w-]{1,64}$/.test(env.SHOP_INSTANCE)) fail('UNAVAILABLE')
  const tasks=env.SHOP_TASKS==='1' && keyOK(env.SHOP_TASK_SECRET) &&
    env.SHOP_TASK_SECRET!==env.SHOP_TG_SECRET && /^[1-9]\d{0,15}$/.test(env.SHOP_TG_BOT_ID)
  const cloud={tasks,categories:env.SHOP_TG_CATEGORIES?.split(','),
    termsDigest:env.SHOP_TERMS_DIGEST, botId:env.SHOP_TG_BOT_ID,
    delivery:tasks && keyOK(env.SHOP_TG_SECRET) && env.SHOP_TG_BRIDGE==='1' && env.SHOP_TG_DELIVERY==='1'
  }
  const pilot={
    market:env.SHOP_MARKET,currency:env.SHOP_CURRENCY,termsVersion:Number(env.SHOP_TERMS_VERSION),
    https:true,telegram:true,categories:cloud.categories
  }
  const ownerPassword={hash:env.SHOP_OWNER_HASH,installId:env.SHOP_INSTALL_ID}
  const shop=openShop({mode:'pilot',pilot,ownerPassword,cloud,fulfillmentKey:()=>key},()=>db,cloudModules)
  db.transactionSync(()=>db.exec(bridgeSchema+meterSchema+transferSchema))
  const bound=db.prepare('SELECT bot_id FROM telegram_delivery WHERE singleton=1').get().bot_id
  if (bound && bound!==cloud.botId) cloud.tasks=cloud.delivery=false
  shop.metrics=meter(db,budget)
  cloud.usage=shop.metrics.read
  return shop
}

export class Shop extends DurableObject {
  async fetch(request) {
    try {
      const env=this.env
      const path=route(request,env)
      const {raw,body}=await read(request,path)
      const service=path==='/bridge'
      const maintenance=path==='/maintenance'
      if (service) verifyBridge(env,body,request,raw)
      if (maintenance) {
        const secret=env.SHOP_MAINTENANCE_SECRET
        if ([env.SHOP_TG_SECRET,env.SHOP_TASK_SECRET].includes(secret) || body.installId!==env.SHOP_INSTALL_ID ||
            body.instance!==env.SHOP_INSTANCE || !Number.isSafeInteger(body.ts) || Math.abs(Date.now()-body.ts)>60000 ||
            typeof body.nonce!=='string' || !/^[a-zA-Z0-9_-]{16,128}$/.test(body.nonce)) fail('UNAUTHORIZED')
        checkMac(request,raw,secret)
      }
      // No await below. Authorization, role checks, policy, reservations and
      // the resulting journal entry see the same serialized state.
      const shop=this.shop??=setup(this.ctx.storage,env)
      const execute=()=>{
        if (maintenance) {
          const fresh=shop.db.prepare('INSERT OR IGNORE INTO cloud_admin_nonce VALUES(?,?)').run(body.nonce,body.ts+60000)
          if (!fresh.changes) fail('UNAUTHORIZED')
          return {result:{ok:true,data:transfer(shop,env.SHOP_MAINTENANCE,body)}}
        }
        ensureReady(shop)
        if (service) return {result:bridge(shop,body)}
        const req={headers:{cookie:request.headers.get('cookie'),
          'x-csrf-token':request.headers.get('x-csrf-token')??undefined},socket:{encrypted:true}}
        const api=dispatch(shop,req,body,path==='/admin/api',throttle(shop.db,shop.now()))
        if (path==='/admin/api' && body.action==='settings.get' && api.result.ok) {
          const latest=shop.db.prepare('SELECT config FROM core_versions ORDER BY version DESC LIMIT 1').get()
          api.result.data.history[0].digest=digest(latest.config)
        }
        return api
      }
      const scope=maintenance?'critical':service?priority(body):'regular'
      const out=shop.metrics.run(shop.now(),scope,()=>{
        const answer=execute()
        const encoded=JSON.stringify(answer.result)
        const limit=maintenance?3072:path==='/admin/api'?6144:service&&body.type==='task'?32:2048
        if (Buffer.byteLength(encoded)>limit*1024) fail('UNAVAILABLE')
        return {...answer,encoded}
      })
      if (maintenance && body.action==='finish') this.shop=undefined
      return response({...out,reduce:shop.metrics.reduce()})
    } catch (error) { return reject(error) }
  }
}
