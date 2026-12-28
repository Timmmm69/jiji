import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { registerHooks } from 'node:module'
import { lab, invoice, origin, script } from './lab.mjs'

// Exercise both production artifacts. Only the Telegram platform module is
// substituted. Its fetch always terminates inside the local workerd instance.
const sdk={kv:{},tasks:{},api:{},fetch:(...args)=>sdk.http(...args)}
globalThis.testSdk=sdk
const hooks=registerHooks({resolve(id,context,next){
  if (id==='sdk') return {shortCircuit:true,url:'data:text/javascript,export const {kv,tasks,api,fetch}=globalThis.testSdk'}
  return next(id,context)
}})
const load=async path=>(await import('../../dist/telegram-cloud/tgcloud/'+path+'.js')).default
const endpoint=await load('endpoints/shop'), message=await load('handlers/message')
const callback=await load('handlers/callback_query'), minute=await load('tasks/shop')
hooks.deregister()
delete globalThis.testSdk

function telegram(s) {
  const memory=new Map(), sent=[], calls=[], queued=[]
  const user={id:701000001,is_bot:false,first_name:'DO_NOT_FORWARD'}
  let update=0
  const context=()=>({update:{update_id:++update}})
  const chat={id:user.id,type:'private'}
  const source={chat,from:user,date:Math.floor(Date.now()/1000),message_id:4}
  const f={sent,calls,queued,user,lose:()=>false}
  sdk.kv.get=async key=>key==='shop.bridge'?s.cfg:memory.get(key)??null
  sdk.kv.set=async(key,value)=>memory.set(key,value)
  sdk.kv.compareAndSwap=async(key,expected,value)=>{if(memory.get(key)===expected) memory.set(key,value)}
  sdk.kv.incr=async(key,size)=>{const n=(memory.get(key)??0)+size;memory.set(key,n);return n}
  sdk.kv.add=async key=>{if(memory.has(key))return false;memory.set(key,true);return true}
  sdk.tasks.enqueue=async(...args)=>queued.push(args)
  sdk.http=async(url,req)=>{
    assert.equal(url,s.cfg.url)
    const input=JSON.parse(req.body)
    calls.push(input)
    assert.ok(!req.body.includes('DO_NOT_FORWARD'))
    const res=await s.fetch('/bridge',req)
    if (f.lose(input)) { await res.text();throw Error('lost response') }
    return {ok:res.ok,status:res.status,url,json:()=>res.json()}
  }
  sdk.api.sendMessage=async msg=>{
    sent.push(msg)
    if (f.refusal) throw f.refusal
    return {message_id:sent.length,chat:{id:msg.chat_id}}
  }
  sdk.api.answerCallbackQuery=async()=>true
  f.send=text=>message({...source,text},context())
  f.subscribe=async()=>{
    await f.send('/notify')
    const data=sent.at(-1)?.reply_markup?.inline_keyboard[0][0].callback_data
    assert.match(data,/^allow:/)
    await callback({id:'yes'+update,data,from:user,message:source},context())
  }
  f.mini=(action,input={},key=randomUUID())=>endpoint({action,input,key},
    {initData:{user,auth_date:Math.floor(Date.now()/1000)}})
  const time=Math.floor(Date.now()/60000)*60
  f.cron=()=>minute({v:1},{task:{name:'shop',schedule:{name:'shop-minute',time}}})
  return f
}

async function setup(t) {
  const s=await lab()
  t.after(()=>s.close())
  return s
}

test('Готовые сборки. Витрина и Mini App одновременно требуют последнюю штуку',async t=>{
  const s=await setup(t)
  const input=await s.prepare()
  await s.tick()
  const site=s.client(),tg=telegram(s)
  await site.call('session.get')
  const mini=await tg.mini('session.get')
  assert.equal(mini.data.actor.id,'tg:'+tg.user.id)
  assert.ok(!('csrf' in mini.data))
  assert.equal((await tg.mini('team.list')).error.code,'FORBIDDEN')
  const key=randomUUID()
  const race=()=>Promise.all([site.send('order.create',input,key),tg.mini('order.create',input,key)])
  const results=await race()
  assert.equal(results.filter(x=>x.ok).length,1)
  assert.equal(results.find(x=>!x.ok).error.code,'OUT_OF_STOCK')
  const again=await race()
  assert.equal(again.find(x=>x.ok).data.order.id,results.find(x=>x.ok).data.order.id)
  const orders=(await s.owner.call('order.queue')).orders
  assert.equal(orders.length,1)
  const stranger=results[0].ok?await tg.mini('order.get',{id:orders[0].id}):await site.send('order.get',{id:orders[0].id})
  assert.ok(!stranger.ok)
  assert.ok(!JSON.stringify(stranger).includes(input.contact))
  const [product]=(await s.owner.call('goods.list')).items
  assert.equal(product.stock.reserved,1)
  assert.equal(product.stock.free,0)
})

test('Сайт и Mini App принимают новые брони только в течение пяти минут после подписанного прохода',async t=>{
  const s=await setup(t),input=await s.prepare(4),site=s.client()
  const base=Date.now()
  await s.reload({},base)
  await site.call('session.get')
  const mini=(action,input={},key=randomUUID())=>s.bridge({type:'mini',userId:701000001,request:{action,input,key}})
  const buyers=[site.send,mini]
  const status=async()=>(await s.owner.call('telegram.status')).cloud
  const task={type:'task',action:'tick',runId:randomUUID(),step:0,startedAt:base}
  assert.equal((await s.bridge(task,{...s.cfg,taskSecret:s.cfg.secret})).error.code,'UNAUTHORIZED')
  assert.equal((await status()).lastTick,null)
  assert.equal((await status()).late,true)
  for (const send of buyers) assert.equal((await send('order.create',input)).error.code,'UNAVAILABLE')
  assert.equal((await s.owner.call('order.queue')).orders.length,0)
  await s.tick()
  await s.reload({},base+300000)
  assert.equal((await status()).late,false)
  const receipts=[]
  for (const send of buyers) {
    const key=randomUUID()
    const {order}=(await send('order.create',input,key)).data
    assert.equal(order.status,'new')
    receipts.push({send,key,order})
  }
  const stale=base+300001
  await s.reload({},stale)
  assert.ok((await s.bridge({...task,action:'next',startedAt:stale})).ok)
  assert.equal((await status()).late,true)
  assert.equal((await s.owner.call('goods.list')).items[0].stock.reserved,2)
  for (const {send,key,order} of receipts) {
    assert.equal((await send('order.create',input)).error.code,'UNAVAILABLE')
    assert.equal((await send('catalog.search')).data.total,1)
    assert.equal((await send('order.create',input,key)).data.order.id,order.id)
    assert.equal((await send('order.create',{...input,contact:'Другой'},key)).error.code,'KEY_REUSED')
    assert.equal((await send('order.recover',{},key)).data.order.id,order.id)
    const cancel={action:'cancel',id:order.id,version:order.version,reason:'Тестовая отмена'}
    assert.equal((await send('order.change',cancel)).data.order.status,'cancelled')
    assert.equal((await send('order.recover',{},key)).data.order.status,'cancelled')
  }
  assert.equal((await s.owner.call('order.queue')).orders.length,2)
  assert.ok((await s.owner.call('stock.sell',{lines:input.lines})).saleId)
  await s.tick()
  assert.equal((await status()).late,false)
  for (const send of buyers) assert.equal((await send('order.create',input)).data.order.status,'new')
  const {stock}=(await s.owner.call('goods.list')).items[0]
  assert.equal(stock.reserved,2)
  assert.equal(stock.free,1)
})

test('Потеря ответа Mini App и квитанции SDK, повтор минуты, отсутствие утечек',async t=>{
  const s=await setup(t),input=await s.prepare(),tg=telegram(s)
  await s.tick()
  await tg.subscribe()
  const key=randomUUID()
  tg.lose=b=>b.request?.action==='order.create'
  assert.equal((await tg.mini('order.create',input,key)).error.code,'UNAVAILABLE')
  const recovery=await tg.mini('order.recover',{},key)
  assert.equal(recovery.data.order.status,'new')
  let lost=false
  tg.lose=b=>b.action==='finish'&&!lost&&(lost=true)
  const before=tg.sent.length
  await tg.cron()
  await tg.cron()
  assert.ok(lost)
  assert.equal(tg.calls.filter(x=>x.action==='finish').length,2)
  assert.equal(tg.calls.filter(x=>x.action==='tick').length,1)
  assert.equal(tg.sent.length,before+1)
  assert.ok(!JSON.stringify(tg.sent).includes(input.contact))
  const status=await s.owner.call('telegram.status')
  assert.equal(status.items[0].state,'sent')
  assert.equal(status.items[0].attempts,1)
  assert.equal((await s.owner.call('order.queue')).orders.length,1)
})

test('Отзыв согласия до отправки и блокировка на стороне Telegram',async t=>{
  const s=await setup(t),input=await s.prepare(3),tg=telegram(s)
  await s.tick()
  await tg.subscribe()
  assert.ok((await tg.mini('order.create',input)).ok)
  await tg.send('/stop')
  assert.equal((await s.owner.call('telegram.status')).items[0].state,'skipped')
  await tg.subscribe()
  assert.ok((await tg.mini('order.create',input)).ok)
  tg.refusal={code:403}
  await tg.cron()
  assert.ok((await s.owner.call('telegram.status')).items.some(i=>i.state==='blocked'))
  assert.ok((await tg.mini('order.create',input)).ok)
  assert.equal((await s.owner.call('telegram.status')).total,2)
})

test('Пропущенные минуты, напоминание, потерянное разрешение и освобождение резерва',async t=>{
  const s=await setup(t),input=await s.prepare(),tg=telegram(s)
  await tg.subscribe()
  const base=Date.parse('2027-01-04T10:00:00Z')
  await s.reload({},base)
  await s.tick()
  const site=s.client()
  await site.call('session.get')
  const order=await s.bridge({type:'mini',userId:tg.user.id,request:{action:'order.create',key:randomUUID(),input}})
  assert.equal(order.data.order.status,'new')
  assert.equal((await site.send('order.create',input)).error.code,'OUT_OF_STOCK')
  const issue=(startedAt,step,action='tick',props={})=>s.bridge({type:'task',runId:'recover-'+startedAt,startedAt,step,action,...props})
  const grant=await issue(base,1,'next')
  assert.ok(grant.data.ticket)
  const duplicate=await issue(base,1,'next')
  assert.equal(duplicate.data.ticket,undefined)
  const remind=base+5*3600000
  await s.reload({},remind)
  assert.equal((await issue(remind,0)).data.reminded,1)
  assert.equal((await issue(remind,1)).data.reminded,0)
  await s.owner.login()
  const status=await s.owner.call('telegram.status')
  assert.equal(status.unknown,1)
  assert.equal(status.pending,1)
  const late=await issue(remind,2,'finish',{id:grant.data.id,ticket:grant.data.ticket,outcome:'sent'})
  assert.equal(late.data.stale,true)
  const after=base+10*3600000
  await s.reload({SHOP_TG_BRIDGE:'0'},after)
  assert.equal((await site.send('order.create',input)).error.code,'UNAVAILABLE')
  assert.equal((await s.owner.call('goods.list')).items[0].stock.reserved,1)
  assert.equal((await issue(after,0)).data.expired,1)
  assert.equal((await issue(after,1)).data.expired,0)
  assert.equal((await s.owner.call('order.queue')).orders[0].status,'expired')
  assert.equal((await site.call('order.create',input)).order.status,'new')
})

test('Смена прав, отзыв доступа и отклонение непроверенной поставки',async t=>{
  const s=await setup(t)
  await s.prepare()
  const password=randomUUID(),login='editor'
  const {token}=await s.owner.call('team.invite',{password:s.pass,login,role:'editor'})
  const desk=s.client(true)
  await desk.call('session.get')
  await desk.call('auth.accept',{login,password,token})
  const id=(await desk.call('session.get')).actor.id
  assert.equal((await desk.send('receipt.preview')).error.code,'FORBIDDEN')
  assert.equal((await desk.send('telegram.status')).error.code,'FORBIDDEN')
  await s.owner.call('team.update',{id,password:s.pass,active:false})
  assert.equal((await desk.send('goods.list')).error.code,'UNAUTHORIZED')
  const unknown=await s.owner.send('receipt.preview',{sourceId:'test',number:'1',date:'2026-12-23',fileBase64:invoice(1,'Неизвестная позиция')})
  assert.equal(unknown.error.code,'CHANNEL_CLOSED')
  const {published,revision}=await s.owner.call('settings.get')
  const draft=await s.owner.call('settings.save',{revision,config:{...published,contact:'Изменено'}})
  await s.owner.call('settings.publish',{reason:'Проверка',revision:draft.revision})
  await s.reload({SHOP_TERMS_VERSION:'3'})
  assert.equal((await s.client().send('session.get')).error.code,'CHANNEL_CLOSED')
})

test('На пороге квоты нет новых билетов, подписанная отписка остаётся доступна',async t=>{
  const s=await setup(t),input=await s.prepare(),tg=telegram(s)
  await s.tick()
  await tg.subscribe()
  assert.ok((await tg.mini('order.create',input)).ok)
  await s.reload({SHOP_REQUEST_BUDGET:'40'})
  for(let i=0;i<40;i++) {
    const result=await s.owner.send('session.get')
    if (!result.ok) {
      assert.equal(result.error.code,'RATE_LIMIT')
      break
    }
  }
  const job={type:'task',runId:randomUUID(),startedAt:Date.now(),action:'next',step:1}
  assert.equal((await s.bridge(job)).error.code,'RATE_LIMIT')
  await tg.send('/stop')
  await s.reload({SHOP_REQUEST_BUDGET:'10000'})
  assert.equal((await s.owner.call('telegram.status')).items[0].state,'skipped')
  assert.equal((await s.bridge(job)).data.ticket,undefined)
})

test('Защита в Telegram переживает отказ записи /stop при исчерпании суточного бюджета',async t=>{
  const s=await setup(t),input=await s.prepare(),tg=telegram(s)
  await s.tick()
  await tg.subscribe()
  assert.ok((await tg.mini('order.create',input)).ok)
  s.cfg.dailyLimit=0
  await assert.rejects(tg.send('/stop'),/RATE_LIMITED/)
  s.cfg.dailyLimit=10000
  const before=tg.sent.length
  await tg.cron()
  assert.equal(tg.sent.length,before)
  assert.equal((await s.owner.call('telegram.status')).items[0].state,'blocked')
})

test('Повтор только после однозначного 429 и разрешения Telegram, остановка после четырёх попыток',async t=>{
  const s=await setup(t),input=await s.prepare(),tg=telegram(s)
  await s.tick()
  await tg.subscribe()
  assert.ok((await tg.mini('order.create',input)).ok)
  let at=Date.now()
  for(let n=1;n<=4;n++) {
    const runId=randomUUID()
    const issue=(action,step,args={})=>s.bridge({type:'task',action,runId,step,startedAt:at,...args})
    const {id,ticket,attempt}=(await issue('next',1)).data
    assert.equal(attempt,n)
    const result=await issue('finish',2,{id,ticket,outcome:'limited',retryAfter:10,retry:n<4})
    assert.equal(result.data.state,n<4?'pending':'failed')
    assert.equal((await issue('next',3)).data.ticket,undefined)
    at+=11000
    await s.reload({},at)
  }
  const status=await s.owner.call('telegram.status')
  assert.equal(status.items[0].attempts,4)
  assert.equal(status.failed,1)
})

test('После простоя один запрос изменяет не более восьми броней. Следующий этап завершает остаток',async t=>{
  const s=await setup(t),input=await s.prepare(10),site=s.client()
  const base=Date.parse('2027-01-04T10:00:00Z')
  await s.reload({},base)
  await s.tick()
  await site.call('session.get')
  for(let i=0;i<10;i++) await site.call('order.create',input)
  const startedAt=base+86400000
  await s.reload({},startedAt)
  const tick=step=>s.bridge({type:'task',action:'tick',runId:'recover-remainder',startedAt,step})
  const first=await tick(0)
  assert.deepEqual(first.data,{expired:8,reminded:0,more:true,delivery:false})
  assert.deepEqual(await tick(0),first)
  const last=await tick(8)
  assert.equal(last.data.expired,2)
  assert.equal(last.data.more,false)
  await s.owner.login()
  const {cloud}=await s.owner.call('telegram.status')
  assert.equal(cloud.lastTick,new Date(startedAt).toISOString())
  assert.equal(cloud.late,false)
  assert.equal((await s.owner.call('goods.list')).items[0].stock.free,10)
})
