import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { lab,origin,script,invoice } from './lab.mjs'
import { token } from '../../server/core/db.mjs'

async function fixture(t) {
  const s=await lab()
  t.after(()=>s.close())
  return s
}

test('Статика, отдельная админка, заголовки, размер тела и запрещённые пути', async t=>{
  const s=await fixture(t)
  for (const path of ['/','/admin','/store/app.mjs','/desk/settings.mjs','/shared/base.css']) {
    const res=await s.fetch(path,{redirect:'manual'})
    assert.equal(res.status,200,path)
    assert.match(res.headers.get('content-security-policy'),/frame-ancestors 'none'/)
    assert.equal(res.headers.get('x-content-type-options'),'nosniff')
    assert.ok(!(await res.text()).includes(s.cfg.secret))
  }
  for (const path of ['/mini/','/mini/bot.html','/local/telegram','/worker.mjs','/tgcloud.jsonc',
    '/.data/shop.sqlite','/wrangler.jsonc','/admin/api','/bridge','/maintenance']) {
    const r=await s.fetch(path,{redirect:'manual'})
    assert.ok(r.status>=400,path)
    await r.text()
  }
  const json={'content-type':'application/json'}
  for (const [path,headers,body] of [
    ['/api',json,'{}'], ['/admin/api',{...json,origin:'https://other.invalid'},'{}'],
    ['/api',{...json,origin},'x'.repeat(524289)], ['/api?debug=1',{...json,origin},'{}'],
    ['/bridge',{...json,origin},'{}'], ['/api',{origin},'{}'], ['/local/telegram',{origin},'{}'],
    ['/bridge',{...json,authorization:'Bearer '+s.cfg.secret},'{}'],
    ['/bridge',json,'x'.repeat(131073)], ['/maintenance',json,'{}']
  ]) {
    // No Content-Length. Verify that the actual byte count is enforced too.
    const stream=body.length>1024 ? new ReadableStream({start(c){
      c.enqueue(new TextEncoder().encode(body)); c.close()
    }}) : body
    const r=await s.fetch(path,{method:'POST',headers,body:stream,duplex:'half'})
    assert.ok(r.status>=400,path)
    assert.ok(!r.headers.has('access-control-allow-origin'))
    assert.ok(!(await r.text()).includes(s.cfg.secret))
  }
  const r=await s.fetch('/admin/api',{method:'POST',headers:{...json,origin},body:'{"action":"session.get"}'})
  const cookie=r.headers.get('set-cookie').split(';')[0]
  await r.text()
  const invalid=await s.fetch('/admin/api',{method:'POST',headers:{...json,origin,cookie},
    body:JSON.stringify({action:'auth.login',input:{login:'owner',password:s.pass},key:randomUUID()})})
  assert.equal(invalid.status,403)
  await invalid.text()
  assert.doesNotMatch(script,/SHOP_TG_TOKEN|api\.telegram\.org|\.setAlarm\(|\.waitUntil\(|\bsetInterval\(|node:sqlite/)
})

test('Отдельные ключи, время, nonce, ограничения команд и привязка магазина',async t=>{
  const s=await fixture(t)
  const now=Date.now()
  const msg={type:'task',step:0,action:'tick',runId:randomUUID(),startedAt:now,nonce:randomUUID()}
  const command=await s.bridge(msg)
  assert.ok(command.ok)
  assert.equal((await s.bridge(msg)).error.code,'UNAUTHORIZED')
  assert.deepEqual(await s.bridge({...msg,nonce:randomUUID()}),command)
  const wrong={...s.cfg,taskSecret:s.cfg.secret,secret:s.cfg.taskSecret}
  for (const [changes,key] of [
    [{},wrong],[{ts:now-61000}],[{ts:now+70000}],[{startedAt:now-121000}],[{step:33}],
    [{botId:'54321'}],[{installId:randomUUID()}],[{action:'auth.login'}],
    [{type:'mini',request:{action:'session.get'},userId:123},wrong]
  ]) assert.equal((await s.bridge({...msg,nonce:randomUUID(),...changes},key)).ok,false)
  const before=await s.owner.login()
  const other=randomUUID()
  await s.reload({SHOP_INSTALL_ID:other})
  assert.equal((await s.owner.send('settings.get')).error.code,'UNAUTHORIZED')
  assert.equal((await s.client(true).call('session.get')).installId,other)
  assert.equal((await s.bridge(msg)).error.code,'UNAUTHORIZED')
  await s.reload({SHOP_INSTALL_ID:before.installId})
  assert.equal((await s.owner.call('session.get')).actor.role,'owner')
})

test('Ограничение входа переживает выгрузку объекта, задачи отключаются отдельно от сайта',async t=>{
  const s=await fixture(t),input=await s.prepare()
  await s.tick()
  const bad=s.client(true)
  await bad.call('session.get')
  for (let i=0;i<10;i++) assert.equal((await bad.send('auth.login',{login:'owner',password:''})).error.code,'UNAUTHORIZED')
  await s.reload({SHOP_TASKS:'0'})
  assert.equal((await bad.send('auth.login',{login:'owner',password:s.pass})).error.code,'RATE_LIMIT')
  const web=s.client()
  await web.call('session.get')
  assert.equal((await web.call('catalog.search')).total,1)
  assert.equal((await web.send('order.create',input)).error.code,'UNAVAILABLE')
  assert.equal((await s.owner.call('telegram.status')).enabled,false)
  await s.reload({SHOP_TASKS:'1',SHOP_TASK_SECRET:s.cfg.secret})
  assert.equal((await web.send('order.create',input)).error.code,'UNAVAILABLE')
  s.cfg.taskSecret=token()
  await s.reload({SHOP_TASK_SECRET:s.cfg.taskSecret,SHOP_TG_BRIDGE:'0'})
  await s.tick()
  assert.equal((await web.call('order.create',input)).order.status,'new')
  await s.reload({SHOP_PLAN:'disabled'})
  assert.equal((await web.send('order.mine')).error.code,'CHANNEL_CLOSED')
})

test('До HTTP браузер проверяет строки XLSX и не отдаёт закрытые, неизвестные или повреждённые книги',async()=>{
  const {encodeFile}=await import('../../dist/cloudflare/assets/intake/file.mjs')
  const file=body=>new File([Buffer.from(body,'base64')],'test.xlsx')
  const valid=invoice()
  assert.equal(await encodeFile(file(valid)),valid)
  for (const title of ['Неизвестный товар','Картридж Проба Синтетика 3ML 1ohm']) {
    await assert.rejects(encodeFile(file(invoice(1,title))),err=>err.details.reason==='restrictedBook' && err.details.row===8)
  }
  await assert.rejects(encodeFile(file('eA==')),err=>err.details.reason==='file')
})
