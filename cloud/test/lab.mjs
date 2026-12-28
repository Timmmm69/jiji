import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { token, hashPassword } from '../../server/core/db.mjs'
import { cloudHeaders } from '../../telegram/tgcloud/lib/cloud-sign.js'
import { workbook, row, headers } from '../../tests/goods/workbook.mjs'

export const origin='https://shop.invalid'
const dist=fileURLToPath(new URL('../../dist/cloudflare/',import.meta.url))
const config=JSON.parse(readFileSync(dist+'wrangler.jsonc','utf8'))
export const script=readFileSync(dist+'worker.mjs','utf8')
export function invoice(qty=1,title='Блокнот Лист Поле [A5] (01. Лён)') {
  return workbook(row(7,headers)+row(8,['test',title,qty,'шт',100,(100*qty).toFixed(2)])).toString('base64')
}

export async function lab(options={}) {
  const pass=randomUUID()
  const env={...config.vars,SHOP_PLAN:'free-confirmed',SHOP_ORIGIN:origin,SHOP_INSTALL_ID:randomUUID(),
    SHOP_MARKET:'DE',SHOP_CURRENCY:'EUR',SHOP_TASKS:'1',SHOP_TG_BRIDGE:'1',SHOP_TG_DELIVERY:'1',
    SHOP_TG_BOT_ID:'12345',SHOP_TG_SECRET:token(),SHOP_TASK_SECRET:token(),SHOP_OWNER_HASH:hashPassword(pass)}
  const cfg={cloud:true,url:origin+'/bridge',installId:env.SHOP_INSTALL_ID,botId:env.SHOP_TG_BOT_ID,
    botUsername:'StationeryTestBot',secret:env.SHOP_TG_SECRET,taskSecret:env.SHOP_TASK_SECRET}
  let time
  // An explicit port:0 makes Miniflare reuse the previous port on setOptions.
  // Let workerd select a free loopback port on each reload, also on Windows.
  const settings=()=>convertV4MiniflareOptions({
    host:'127.0.0.1',modules:true,script:time===undefined?script:'Date.now=()=>'+time+';\n'+script,
    compatibilityDate:config.compatibility_date,compatibilityFlags:config.compatibility_flags,
    durableObjects:{SHOP:{className:'Shop',useSQLite:true}},
    assets:{routerConfig:{has_user_worker:true},directory:dist+'assets',run_worker_first:config.assets.run_worker_first,
      assetConfig:{html_handling:config.assets.html_handling}},
    bindings:{...env},...options
  })
  const mf=new Miniflare(settings())
  await mf.ready
  const fetch=(path,init)=>mf.dispatchFetch(origin+path,init)
  async function reload(changes,at=time) {
    time=at
    Object.assign(env,changes)
    await mf.setOptions(settings())
    await mf.ready
  }
  function client(desk=false) {
    let cookie,csrf
    const path=desk?'/admin/api':'/api'
    async function send(action,input={},key=randomUUID()) {
      const response=await fetch(path,{method:'POST',headers:{origin,'content-type':'application/json',
        ...(cookie?{cookie}:{}),...(csrf?{'x-csrf-token':csrf}:{})},body:JSON.stringify({action,input,key})})
      const next=response.headers.get('set-cookie')
      if (next) {
        assert.match(next,/HttpOnly; SameSite=Strict; Secure/)
        cookie=next.split(';')[0]
        csrf=undefined
      }
      const result=await response.json()
      if (action==='session.get' && result.ok) csrf=result.data.csrf
      return result
    }
    async function call(...args) {
      const result=await send(...args)
      assert.ok(result.ok,args[0]+' '+JSON.stringify(result.error))
      return result.data
    }
    async function login(login='owner',password=pass) {
      await call('session.get')
      await call('auth.login',{login,password})
      return call('session.get')
    }
    return {call,send,login}
  }
  async function bridge(payload,config=cfg) {
    const body=JSON.stringify({ts:time??Date.now(),installId:cfg.installId,botId:cfg.botId,nonce:randomUUID(),...payload})
    const r=await fetch('/bridge',{method:'POST',headers:{'Content-Type':'application/json',...cloudHeaders(config,body)},body})
    return r.json()
  }
  async function tick() {
    const result=await bridge({type:'task',action:'tick',runId:randomUUID(),step:0,startedAt:time??Date.now()})
    assert.ok(result.ok,'tick '+JSON.stringify(result.error))
    return result.data
  }
  const owner=client(true)
  async function prepare(qty=1) {
    await owner.login()
    const state=await owner.call('settings.get')
    const config={...state.published,currency:'EUR'}
    const draft=await owner.call('settings.save',{config,revision:state.revision})
    await owner.call('settings.publish',{reason:'Проверка разрешённых товаров',revision:draft.revision})
    const [version]=(await owner.call('settings.get')).history
    assert.match(version.digest,/^[0-9a-f]{64}$/)
    const d=await owner.call('receipt.preview',{sourceId:'Бумага',number:'123',date:'2026-12-23',fileBase64:invoice(qty)})
    const input={draftId:d.draftId,version:d.version,rows:d.rows.map(r=>({...r,confirmed:true}))}
    const key=randomUUID()
    const receipt=await owner.call('receipt.accept',input,key)
    assert.deepEqual(await owner.call('receipt.accept',input,key),receipt)
    const [item]=(await owner.call('goods.list')).items
    assert.equal(item.stock.free,qty)
    const priced=(await owner.call('goods.price',{id:item.id,version:item.version,price:49000})).product
    const product=(await owner.call('goods.publish',{id:item.id,version:priced.version,published:true})).product
    assert.equal((await client().send('session.get')).error.code,'CHANNEL_CLOSED')
    await reload({SHOP_TERMS_VERSION:String(version.version),SHOP_TERMS_DIGEST:version.digest})
    return {termsVersion:version.version,contact:'PRIVATE-CHECK',lines:[
      {variantId:item.id,version:product.version,price:product.price,qty:1}]}
  }
  return {cfg,env,pass,mf,fetch,client,owner,prepare,bridge,tick,reload,close:()=>mf.dispose()}
}
