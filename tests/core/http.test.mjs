import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createShop } from '../../server/core/index.mjs'
import { createHttp } from '../../server/core/http.mjs'

async function harness(t,mode='demo') {
  const password=randomUUID()
  let safe=true,elapsed=0
  const shop=createShop({file:':memory:',mode,ownerPassword:password,now:()=>Date.now()+elapsed,modules:{
    goods:{schema:'',actions:{},services:{channelSafe:()=>safe}},
    telegram:{schema:'',actions:{},services:{},handle:async({body})=>({status:200,body:{ok:true,data:body.type}})}
  }})
  const server=createHttp(shop)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{server.close();await once(server,'close');shop.close()})
  const origin='http://127.0.0.1:'+server.address().port
  function client(path='/admin/api',jar=new Map()) {
    let csrf
    return async (action,input={},options={})=>{
      const response=await fetch(origin+path,{method:'POST',headers:{Origin:origin,
        'Content-Type':'application/json',Cookie:[...jar.values()].join('; '),
        ...(csrf?{'X-CSRF-Token':csrf}:{}),...options.headers},
        body:JSON.stringify({action,input,key:options.key??randomUUID(),role:'owner',channel:'desk'})})
      const cookie=response.headers.get('set-cookie')
      if (cookie) {
        assert.match(cookie,/HttpOnly; SameSite=Strict/)
        const pair=cookie.split(';')[0]
        jar.set(pair.split('=')[0],pair)
      }
      assert.equal(response.headers.get('cache-control'),'no-store')
      assert.equal(response.headers.get('access-control-allow-origin'),null)
      const result=await response.json()
      if (action==='session.get'&&result.ok) csrf=result.data.csrf
      if (options.status) assert.equal(response.status,options.status,action+': '+result.error?.code)
      else assert.ok(result.ok,action+': '+result.error?.code)
      return result.ok?result.data:result.error
    }
  }
  return {client,password,shop,origin,block:()=>{safe=false},advance:ms=>{elapsed+=ms}}
}
test('separate cookies, CSRF, one-use invite, revocation and recovery',async t=>{
  const {client,password,shop}=await harness(t)
  const jar=new Map(),desk=client('/admin/api',jar),buyer=client('/api',jar)
  const web=await buyer('session.get')
  assert.equal(web.actor.role,'buyer')
  const guest=await desk('session.get')
  assert.deepEqual(guest.actor.rights,[])
  assert.notEqual(web.csrf,guest.csrf)
  const login={login:'owner',password}
  await desk('auth.login',login,{headers:{'X-CSRF-Token':web.csrf},status:403})
  await desk('auth.login',login)
  const owner=await desk('session.get')
  assert.notEqual(owner.csrf,guest.csrf)
  assert.equal(owner.actor.role,'owner')
  assert.equal((await buyer('session.get')).actor.id,web.actor.id)
  assert.equal(jar.size,2)
  await buyer('auth.login',login,{status:403})
  await buyer('audit.list',{},{status:403})
  const invite={login:'seller',role:'seller',rights:['reports'],password}
  const key=randomUUID()
  const {token}=await desk('team.invite',invite,{key})
  assert.equal((await desk('team.invite',invite,{key,status:409})).code,'KEY_REUSED')
  const other=client()
  await other('session.get')
  const accept={login:'seller',password:randomUUID(),token}
  await other('auth.accept',accept)
  const seller=(await other('session.get')).actor
  assert.ok(seller.rights.includes('reports'))
  await other('auth.accept',accept,{status:401})
  await other('team.list',{},{status:403})
  await desk('team.update',{id:seller.id,active:false,rights:[],password})
  await other('settings.get',{},{status:401})
  await desk('team.update',{id:'owner',active:false,rights:[],password},{status:403})
  const {token:recovery}=await buyer('auth.recovery')
  const recovered=client('/api')
  await recovered('session.get')
  await recovered('auth.restore',{token:recovery})
  assert.equal((await recovered('session.get')).actor.id,web.actor.id)
  await recovered('auth.restore',{token:recovery},{status:401})
  await buyer('auth.recovery',{},{status:401})
  const log=JSON.stringify(await desk('audit.list'))+JSON.stringify(shop.db.prepare('SELECT * FROM core_results').all())
  for (const value of [recovery,token,password,accept.password]) assert.ok(!log.includes(value))
  await desk('auth.logout')
  assert.deepEqual((await desk('session.get')).actor.rights,[])
})
test('expiry, no authentication by headers, content and origin checks, local-only bridge',async t=>{
  const {client,origin,block,password,advance}=await harness(t)
  const desk=client()
  await desk('session.get')
  await desk('team.list',{},{headers:{'X-Role':'owner'},status:401})
  await desk('session.get',{},{headers:{Origin:'https://invalid.example'},status:403})
  await desk('session.get',{},{headers:{'Content-Type':'text/plain'},status:400})
  await desk('session.get',{data:'x'.repeat(513*1024)},{status:400})
  await desk('auth.login',{login:'owner',password})
  await desk('session.get')
  const {token}=await desk('team.invite',{login:'editor',role:'editor',password,rights:[]})
  advance(86400001)
  await desk('team.list',{},{status:401})
  await desk('session.get')
  await desk('auth.accept',{login:'editor',password:randomUUID(),token},{status:401})
  assert.equal((await fetch(origin+'/server/index.mjs')).status,404)
  assert.equal((await fetch(origin+'/admin')).status,200)
  assert.equal((await fetch(origin+'/mini/')).status,200)
  const send=path=>fetch(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{"type":"mini"}'})
  assert.equal((await send('/bridge')).status,403)
  assert.equal((await send('/local/telegram')).status,200)
  block()
  assert.equal((await send('/local/telegram')).status,403)
  assert.equal((await fetch(origin+'/mini/')).status,403)
  for(let i=0;i<9;i++) await desk('auth.accept',{login:'editor',password:randomUUID(),token},{status:401})
  await desk('auth.login',{login:'owner',password},{status:429})
})
test('closed data is only available to the desk',async t=>{
  const {client,origin}=await harness(t,'closed')
  await client('/api')('session.get',{},{status:403})
  assert.equal((await fetch(origin+'/mini/')).status,403)
  assert.equal((await client()('session.get')).actor.role,'guest')
})

test('one cookie jar, two shops and two desk tabs never mix identities',async t=>{
  const a=await harness(t), b=await harness(t)
  const jar=new Map()
  const first=a.client('/admin/api',jar), second=b.client('/admin/api',jar)
  const stale=a.client('/admin/api',jar)
  const login=async (client,password)=>{
    await client('session.get')
    await client('auth.login',{login:'owner',password})
    return client('session.get')
  }
  const guest=await stale('session.get')
  const left=await login(first,a.password)
  assert.notEqual(guest.csrf,left.csrf)
  assert.equal((await stale('team.list',{},{status:401})).code,'UNAUTHORIZED')
  const right=await login(second,b.password)
  assert.notEqual(left.installId,right.installId)
  assert.equal(left.actor.id,right.actor.id)
  assert.equal((await first('session.get')).installId,left.installId)
  assert.equal((await second('session.get')).installId,right.installId)
  const webA=a.client('/api',jar), webB=b.client('/api',jar)
  const userA=await webA('session.get'), userB=await webB('session.get')
  assert.notEqual(userA.actor.id,userB.actor.id)
  assert.equal(jar.size,4)
  const {token}=await webA('auth.recovery')
  await webB('auth.restore',{token},{status:401})
  await first('auth.logout')
  assert.equal((await second('session.get')).actor.role,'owner')
  assert.equal((await webA('session.get')).actor.id,userA.actor.id)
})

test('rejected session bootstrap leaves no anonymous sessions behind',async t=>{
  const {client,shop}=await harness(t)
  for(const path of ['/api','/admin/api']) {
    await client(path)('session.get',null,{status:400})
    assert.equal(shop.db.prepare('SELECT count(*) AS n FROM core_sessions').get().n,0)
  }
})
