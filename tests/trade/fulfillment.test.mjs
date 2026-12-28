import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { preset } from '../../public/store/methods.mjs'
import { createShop } from '../../server/core/index.mjs'
import { current as deliverable, render } from '../../server/telegram/events.mjs'
import { buyer, call, job, line, ok, openShop, owner, put } from './fixture.mjs'

const user=buyer('tg:101','mini'), other=buyer('tg:202','mini')
const seller={id:'desk1',role:'seller',channel:'desk'}
const editor={id:'editor',role:'editor',channel:'desk'}
const start=Date.parse('2026-03-02T10:00:00Z'), hour=3600000
const time=n=>new Date(start+n*hour).toISOString()
const recipient={city:'Москва',name:'Иван Иванов',phone:'+79012345678',point:'Офис 42',
  pointCode:'AAA001',comment:'Без упаковки'}
const consent={consent:true}, reason='Уточнение условий'
const shipment={methodId:'cdek',fee:300,recipient}
const pickup={methodId:'pickup',fee:0,recipient:{contact:'Пишите в чат'}}

function publish(shop,change) {
  const {published:config,revision}=ok(shop,owner,'settings.get')
  change(config)
  const saved=ok(shop,owner,'settings.save',{config,revision})
  return ok(shop,owner,'settings.publish',{revision:saved.revision,reason}).published
}
function fixture(t,overrides={}) {
  let now=start
  const shop=openShop(':memory:',()=>now)
  t.after(()=>shop.close())
  function method(id,changes={}) {
    return {...preset(id,id),enabled:true,eta:'Один день',terms:'Оплата при получении',...changes}
  }
  publish(shop,config=>{
    config.fulfillment={seller:'Магазин Лист',support:'myshop',bot:'',paused:false,methods:[
      method('pickup',{address:'Центральная площадь',hours:'Ежедневно',holdHours:2}),
      method('cdek',{partial:true,fee:300,cities:['Москва'],categories:['paper'],...overrides}),
      method('meet'),method('chat'),method('own',{fee:100}),method('yandex',{fee:0}),
      method('post',{enabled:false})
    ]}
  })
  put(shop,'a',5)
  put(shop,'b',3)
  const get=(o,actor=user)=>ok(shop,actor,'order.get',{id:o.id}).order
  const create=(input={},key)=>ok(shop,user,'order.create',body(input),key).order
  const stock=id=>shop.context(owner).s.trade.stock(shop.context(owner),id)
  const tick=(limit=-1)=>ok(shop,job,'trade.tick',{limit})
  const events=()=>shop.db.prepare('SELECT payload FROM fixture_outbox').all().map(e=>JSON.parse(e.payload))
  const current=e=>shop.context(user).s.trade.eventCurrent(shop.context(user),e)
  return {shop,create,get,stock,tick,events,current,at:n=>{now=start+n*hour}}
}
const body=input=>({termsVersion:2,...consent,...shipment,lines:[line('a',2)],...input})
const change=(shop,o,action,input={},actor=owner,key)=>
  ok(shop,actor,'order.change',{id:o.id,version:o.version,action,...input},key).order
function denied(shop,o,action,input={},actor=owner,code='INVALID_STATE') {
  const result=call(shop,actor,'order.change',{id:o.id,version:o.version,action,...input})
  assert.equal(result.error?.code,code,JSON.stringify(result))
}
const agree=(shop,o)=>change(shop,o,'agree',{agreedAt:time(1)})
const register=(shop,o)=>change(shop,o,'register',{tracking:'CK-123'})
const accept=(shop,o)=>change(shop,o,'acceptOffer',consent,user)

test('checkout validates service, tariff, region and fields, pause leaves existing reservations and retries usable',t=>{
  const {shop,create,stock}=fixture(t)
  for(const invalid of [
    {methodId:'post'}, {methodId:'elsewhere'}, {fee:null}, {fee:0}, {consent:false},
    {recipient:{...recipient,city:'Тула'}}, {recipient:{...recipient,address:'Другой адрес'}},
    {recipient:{...recipient,phone:'123'}}, {recipient:{...recipient,name:''}},
    {recipient:{...recipient,comment:'<b>'}}, {recipient:null}
  ]) assert.equal(call(shop,user,'order.create',body(invalid)).error.code,'VALIDATION')
  assert.equal(stock('a').free,5)
  const key=randomUUID(), o=create({},key)
  assert.equal(o.total,2000)
  assert.equal(o.delivery.fee,300)
  const next=publish(shop,c=>{
    c.fulfillment.paused=true
    c.fulfillment.methods.find(m=>m.id==='cdek').fee=1000
  })
  assert.equal(call(shop,user,'order.create',body({termsVersion:next.version})).error.code,'UNAVAILABLE')
  assert.equal(create({},key).id,o.id)
  assert.deepEqual(ok(shop,user,'order.recover',{},key).order,{id:o.id,number:o.number,status:'new'})
  assert.equal(agree(shop,o).delivery.fee,300)
  assert.equal(stock('a').reserved,2)
})

test('recipient, profile, internal notes and staff assignment are scoped, encrypted and versioned',t=>{
  const {shop,create,get,events,current}=fixture(t)
  const o=create(), input={id:o.id}
  const profile={...shipment,...consent,version:0}
  assert.equal(ok(shop,user,'order.saveProfile',profile).version,1)
  const saved=ok(shop,user,'order.profile')
  assert.equal(saved.recipient.point,recipient.point)
  assert.equal(saved.recipient.comment,undefined)
  assert.deepEqual(ok(shop,other,'order.profile'),{version:0})
  assert.equal(call(shop,user,'order.saveProfile',profile).error.code,'CONFLICT')
  assert.equal(call(shop,user,'order.clearProfile',{version:0}).error.code,'CONFLICT')
  assert.equal(ok(shop,user,'order.clearProfile',{version:1}).version,2)
  assert.deepEqual(ok(shop,user,'order.profile'),{version:2})
  assert.equal(call(shop,other,'order.recipient',input).error.code,'NOT_FOUND')
  assert.equal(call(shop,editor,'order.recipient',input).error.code,'FORBIDDEN')
  assert.equal(call(shop,buyer(user.id,'bot'),'order.recipient',input).error.code,'FORBIDDEN')
  assert.deepEqual(ok(shop,user,'order.recipient',input).recipient,recipient)
  assert.deepEqual(ok(shop,seller,'order.recipient',input).recipient,recipient)
  const assigned=change(shop,o,'assign',{},seller)
  denied(shop,o,'assign',{},owner,'CONFLICT')
  denied(shop,assigned,'agree',{agreedAt:time(1)})
  const note='Внутренняя отметка'
  const updated=change(shop,assigned,'note',{note},seller)
  assert.equal(updated.delivery.internalNote,note)
  assert.equal(updated.delivery.assignee,seller.id)
  assert.equal(get(o).delivery.assignee,undefined)
  assert.equal(get(o).delivery.internalNote,undefined)
  assert.equal(events().length,1)
  assert.equal(current(events()[0]),true)
  const unlocked=change(shop,updated,'assign',{release:true},seller)
  assert.equal(agree(shop,unlocked).status,'agreed')
  const tables=['trade_contacts','trade_revisions','trade_fulfillment','trade_profiles',
    'core_log','core_results','fixture_outbox','trade_movements']
  const stored=JSON.stringify(tables.map(table=>shop.db.prepare('SELECT * FROM '+table).all()))
  // City coverage is public in the method definition.
  const {city,...privateFields}=recipient
  for (const field of [...Object.values(privateFields),note]) assert.equal(stored.includes(field),false,field)
})

test('only the buyer can confirm a current, available replacement and change the reservation',t=>{
  const {shop,create,stock}=fixture(t)
  let o=create()
  const amend={...consent,reason,lines:[line('b',2)]}
  denied(shop,o,'amend',amend,user,'FORBIDDEN')
  o=change(shop,o,'amend',amend)
  assert.equal(stock('b').reserved,0)
  assert.equal(stock('a').reserved,2)
  denied(shop,o,'acceptOffer',consent,other,'NOT_FOUND')
  denied(shop,o,'acceptOffer',consent,owner,'FORBIDDEN')
  denied(shop,o,'acceptOffer',{},user)
  const competing=create({lines:[line('b',2)]})
  denied(shop,o,'acceptOffer',consent,user,'OUT_OF_STOCK')
  assert.equal(stock('a').reserved,2)
  change(shop,competing,'cancel',{reason},user)
  const accepted=accept(shop,o)
  assert.equal(stock('a').reserved,0)
  assert.equal(stock('b').reserved,2)
  assert.equal(accepted.lines[0].variantId,'b')
  denied(shop,o,'acceptOffer',consent,user,'CONFLICT')
  const next=change(shop,accepted,'amend',{...amend,lines:[line('a')]})
  assert.equal(change(shop,next,'declineOffer',{},user).delivery.declined,true)
  assert.equal(stock('b').reserved,2)
})

test('a negotiated price expires before the reservation, with one reminder and a new quote required',t=>{
  const {shop,create,at,tick,events,current,get,stock}=fixture(t,{fee:null})
  let o=create({fee:null})
  denied(shop,o,'agree',{agreedAt:time(2)})
  o=change(shop,o,'quote',{fee:400,reason})
  assert.equal(o.delivery.offer.until,time(4))
  assert.equal(o.status,'new')
  at(2)
  assert.deepEqual(tick(),{expired:0,reminded:1})
  const reminder=events().at(-1)
  assert.equal(reminder.data.expiresAt,time(4))
  assert.equal(current(reminder),true)
  assert.deepEqual(tick(),{expired:0,reminded:0})
  at(4)
  assert.equal(current(reminder),false)
  denied(shop,o,'acceptOffer',consent,user)
  assert.deepEqual(tick(),{expired:1,reminded:0})
  o=get(o)
  assert.equal(o.delivery.offer.expired,true)
  assert.equal(o.status,'new')
  assert.equal(stock('a').reserved,2)
  const quote=change(shop,o,'quote',{fee:200,reason,at:time(12)})
  assert.equal(quote.delivery.offer.until,time(8))
  const agreed=accept(shop,quote)
  assert.equal(agreed.status,'agreed')
  assert.equal(agreed.delivery.stage,'packing')
  assert.equal(agreed.delivery.fee,200)
  at(36)
  assert.deepEqual(tick(),{expired:0,reminded:0})
  assert.equal(get(o).overdue,true)
  assert.equal(stock('a').reserved,2)
})

test('recipient edits invalidate quotes, registered labels require seller review and new dispatch documents',t=>{
  const {shop,create,get,stock}=fixture(t,{fee:null})
  let o=change(shop,create({fee:null}),'quote',{fee:200,reason})
  const edit={recipient:{...recipient,point:'Новый пункт'}}
  denied(shop,o,'recipient',{recipient:{...recipient,city:'Другой'}},user,'VALIDATION')
  o=change(shop,o,'recipient',edit,user)
  assert.equal(o.delivery.offer,undefined)
  const quote=change(shop,o,'quote',{fee:200,reason,at:time(1)})
  o=register(shop,accept(shop,quote))
  assert.equal(ok(shop,seller,'order.queue',{q:'ck-123'}).orders[0].id,o.id)
  assert.deepEqual(stock('a'),{physical:5,reserved:2,free:3,isolated:0,transit:0})
  o=change(shop,o,'recipient',{recipient},user)
  assert.equal(o.delivery.addressReview,true)
  const details=ok(shop,seller,'order.recipient',{id:o.id})
  assert.deepEqual(details.recipient,edit.recipient)
  assert.deepEqual(details.pending,recipient)
  denied(shop,o,'dispatch')
  denied(shop,o,'reviewAddress',{approve:'yes'},owner,'VALIDATION')
  o=change(shop,o,'reviewAddress',{approve:false})
  assert.equal(o.delivery.tracking,'CK-123')
  o=change(shop,o,'recipient',{recipient},user)
  o=change(shop,o,'reviewAddress',{approve:true})
  assert.equal(o.delivery.fee,null)
  assert.equal(o.delivery.tracking,undefined)
  denied(shop,o,'dispatch')
  assert.equal(get(o).delivery.stage,'packing')
})

test('reduction respects free shipping thresholds and assembly preserves the entire reserve pending review',t=>{
  const {shop,create,stock}=fixture(t,{freeFrom:3000})
  let o=create({fee:0,lines:[line('a',4)]})
  o=change(shop,o,'reduce',{lines:[line('a',3)]},user)
  assert.equal(stock('a').reserved,3)
  o=change(shop,o,'reduce',{lines:[line('a',2)]},user)
  assert.equal(o.delivery.reduction.fee,300)
  assert.equal(stock('a').reserved,3)
  o=change(shop,o,'reviewReduction',{approve:true})
  assert.equal(stock('a').reserved,3)
  o=agree(shop,accept(shop,o))
  assert.equal(stock('a').reserved,2)
  assert.equal(o.delivery.fee,300)
  const edit={lines:[line('a')]}
  o=change(shop,o,'reduce',edit,user)
  denied(shop,o,'dispatch')
  o=change(shop,o,'reviewReduction',{approve:false})
  assert.equal(stock('a').reserved,2)
  o=change(shop,o,'reduce',edit,user)
  o=change(shop,o,'reviewReduction',{approve:true})
  assert.equal(stock('a').reserved,1)
  assert.equal(o.total,1000)
})

test('pickup uses the original working calendar and a single-use code shown only to its buyer',t=>{
  const {shop,create,stock,get,at,tick,events,current}=fixture(t)
  let o=agree(shop,create(pickup))
  publish(shop,c=>{c.schedule.closed=['2026-03-02']})
  denied(shop,o,'dispatch')
  denied(shop,o,'complete',consent)
  o=change(shop,o,'ready')
  assert.equal(o.delivery.holdUntil,time(3))
  assert.equal(o.delivery.codeValue,undefined)
  assert.equal(get(o,buyer(user.id,'bot')).delivery.codeValue,undefined)
  const code=get(o).delivery.codeValue
  assert.match(code,/^\d{6}$/)
  denied(shop,o,'ready')
  denied(shop,o,'complete',{...consent,code:'000000'})
  at(2)
  assert.deepEqual(tick(),{expired:0,reminded:1})
  const reminder=events().at(-1)
  assert.equal(reminder.data.expiresAt,time(3))
  assert.equal(current(reminder),true)
  assert.equal(get(o).overdue,false)
  const key=randomUUID(), complete={...consent,code}
  const sold=change(shop,o,'complete',complete,owner,key)
  assert.equal(change(shop,o,'complete',complete,owner,key).saleId,sold.saleId)
  denied(shop,sold,'complete',complete)
  assert.equal(get(o).delivery.codeValue,undefined)
  assert.equal(stock('a').physical,3)
  assert.equal(current(reminder),false)
  assert.equal(shop.db.prepare("SELECT count(*) n FROM core_results WHERE result LIKE '%codeValue%'").get().n,0)
})

test('a missed pickup invalidates its code, allows a timed reschedule and then releases stock',t=>{
  const {shop,create,get,at,tick,stock}=fixture(t)
  let o=change(shop,agree(shop,create(pickup)),'ready')
  const code=get(o).delivery.codeValue
  at(3)
  denied(shop,o,'complete',{...consent,code})
  assert.equal(get(o).delivery.codeValue,undefined)
  assert.equal(tick().expired,1)
  o=get(o)
  assert.equal(o.delivery.stage,'noShow')
  assert.equal(o.delivery.rescheduleUntil,time(7))
  assert.equal(stock('a').reserved,2)
  denied(shop,o,'quote',{fee:0,reason},owner,'VALIDATION')
  const quote=change(shop,o,'quote',{fee:0,reason,at:time(6)})
  o=accept(shop,quote)
  assert.equal(o.delivery.rescheduleUntil,undefined)
  assert.equal(o.delivery.stage,'packing')
  o=change(shop,o,'ready')
  at(6)
  o=change(shop,o,'event',{stage:'noShow'})
  assert.equal(o.delivery.rescheduleUntil,time(26))
  at(26)
  assert.equal(tick().expired,1)
  assert.equal(get(o).status,'expired')
  assert.equal(stock('a').reserved,0)
  assert.equal(tick().expired,0)
})

test('packing, registration, handoff and correction are distinct and transit events prevent a false reversal',t=>{
  const {shop,create,stock}=fixture(t)
  let o=agree(shop,create({lines:[line('a',2),line('b')]}))
  denied(shop,o,'register',{tracking:'ABC'})
  denied(shop,o,'pack',{lines:[line('a'),line('a')]},owner,'VALIDATION')
  o=change(shop,o,'pack',{lines:[line('a'),line('b')]})
  denied(shop,o,'register',{tracking:'ABC'})
  o=change(shop,o,'pack',{lines:o.lines})
  denied(shop,o,'register',{tracking:'https://example.test'},owner,'VALIDATION')
  denied(shop,o,'dispatch')
  const before=stock('a')
  o=register(shop,o)
  assert.deepEqual(stock('a'),before)
  const key=randomUUID(), registered=o
  o=change(shop,o,'dispatch',{},seller,key)
  assert.equal(change(shop,registered,'dispatch',{},seller,key).version,o.version)
  assert.deepEqual(stock('a'),{physical:3,free:3,reserved:0,transit:2,isolated:0})
  denied(shop,o,'undoDispatch',{reason})
  denied(shop,o,'undoDispatch',{present:true},owner,'VALIDATION')
  denied(shop,o,'undoDispatch',{present:true,reason},user,'FORBIDDEN')
  o=change(shop,o,'undoDispatch',{present:true,reason})
  assert.deepEqual(stock('a'),before)
  assert.equal(o.delivery.stage,'registered')
  o=change(shop,o,'dispatch')
  for(const stage of ['delayed','lost','damaged','arrival','transit']){
    o=change(shop,o,'event',{stage})
    assert.deepEqual(o.delivery.events.at(-1),{stage,at:time(0),source:'Продавец'})
  }
  denied(shop,o,'undoDispatch',{present:true,reason})
  denied(shop,o,'recipient',{recipient},user)
  denied(shop,o,'reduce',{lines:[line('a'),line('b')]},user)
  o=change(shop,o,'complete',consent)
  assert.equal(o.status,'sold')
  assert.deepEqual(stock('a'),{physical:3,free:3,reserved:0,transit:0,isolated:0})
})

test('pre-dispatch withdrawal and recall in transit need a decision, intake never bypasses inspection',t=>{
  const {shop,create,stock}=fixture(t)
  let o=agree(shop,create())
  const why='Личный текст покупателя'
  o=change(shop,o,'cancel',{reason:why},user)
  assert.equal(o.delivery.cancelRequest.at,time(0))
  assert.equal(ok(shop,seller,'order.recipient',{id:o.id}).cancelReason,why)
  assert.equal(stock('a').reserved,2)
  denied(shop,o,'register',{tracking:'AB'})
  denied(shop,o,'reviewCancel',{approve:true,reason},user,'FORBIDDEN')
  o=change(shop,o,'reviewCancel',{approve:false,reason})
  assert.equal(o.delivery.cancelOutcome,reason)
  o=change(shop,register(shop,o),'dispatch')
  o=change(shop,o,'cancel',{reason:why},user)
  denied(shop,o,'complete',consent)
  o=change(shop,o,'reviewCancel',{approve:true,reason})
  assert.equal(o.status,'returning')
  assert.equal(stock('a').transit,2)
  assert.equal(stock('a').free,3)
  assert.equal(ok(shop,owner,'stock.pending').items.length,0)
  o=change(shop,o,'receiveBack')
  assert.equal(o.status,'cancelled')
  assert.equal(stock('a').free,3)
  assert.equal(stock('a').isolated,2)
  const [item]=ok(shop,owner,'stock.pending').items
  assert.equal(item.orderId,o.id)
  ok(shop,owner,'stock.inspect',{returnId:item.returnId,action:'release',reason})
  assert.equal(stock('a').free,5)
  assert.equal(ok(shop,owner,'stock.sales').sales.length,0)
  const fresh=create()
  assert.equal(change(shop,fresh,'cancel',{reason:why},user).status,'cancelled')
  assert.equal(stock('a').free,5)
  const next=change(shop,agree(shop,create()),'cancel',{reason:why},user)
  assert.equal(change(shop,next,'reviewCancel',{approve:true,reason}).status,'cancelled')
  assert.equal(stock('a').free,5)
  for(const name of ['trade_movements','trade_revisions','core_results','trade_fulfillment','fixture_outbox'])
    assert.equal(JSON.stringify(shop.db.prepare('SELECT * FROM '+name).all()).includes(why),false)
})

test('partial receipt balances sale and reverse transit, protects both parts and is atomic on retry',t=>{
  const {shop,create,stock,get,current,events}=fixture(t)
  let o=agree(shop,create({lines:[line('a',3),line('b',2)]}))
  o=change(shop,o,'pack',{lines:o.lines})
  o=change(shop,register(shop,o),'dispatch')
  denied(shop,o,'partial',{...consent,lines:o.lines})
  denied(shop,o,'partial',{...consent,lines:[line('a',0),line('b',0)]})
  denied(shop,o,'partial',{...consent,lines:[line('a',4),line('b',0)]},owner,'VALIDATION')
  denied(shop,o,'partial',{...consent,lines:[line('a',2)]},owner,'VALIDATION')
  const input={...consent,lines:[line('a',1),line('b',2)]}
  const key=randomUUID(), before=o
  shop.db.exec("CREATE TRIGGER reject_part BEFORE INSERT ON trade_sale_lines WHEN NEW.variantId='b' BEGIN SELECT raise(ABORT,'stop'); END")
  denied(shop,o,'partial',input,owner,'INTERNAL')
  assert.equal(stock('a').transit,3)
  assert.equal(ok(shop,owner,'stock.sales').sales.length,0)
  shop.db.exec('DROP TRIGGER reject_part')
  o=change(shop,o,'partial',input,owner,key)
  assert.equal(change(shop,before,'partial',input,owner,key).saleId,o.saleId)
  assert.equal(o.status,'returning')
  assert.equal(o.total,2000)
  assert.equal(o.delivery.receipts.length,2)
  assert.equal(stock('a').transit,2)
  assert.equal(stock('b').transit,0)
  assert.equal(ok(shop,owner,'stock.sales').sales[0].total,3000)
  const event=events().at(-1)
  assert.equal(current(event),true)
  shop.db.exec("UPDATE fixture_goods SET published=0 WHERE id='b'")
  assert.equal(call(shop,user,'order.get',{id:o.id}).error.code,'NOT_FOUND')
  assert.equal(ok(shop,user,'order.mine').orders.length,0)
  assert.equal(current(event),false)
  shop.db.exec("UPDATE fixture_goods SET published=1 WHERE id='b'")
  o=change(shop,o,'receiveBack')
  assert.equal(o.status,'sold')
  assert.equal(o.total,3000)
  assert.equal(get(o).delivery.split.back[0].qty,2)
  assert.equal(stock('a').isolated,2)
  assert.equal(stock('a').transit,0)
  assert.equal(ok(shop,owner,'stock.sales').sales.length,1)
  assert.equal(ok(shop,owner,'stock.pending').items[0].qty,2)
  assert.deepEqual(shop.db.prepare('PRAGMA foreign_key_check').all(),[])
})

test('a service without partial receipt rejects a split, sold claims require inspection and a separate settlement',t=>{
  const {shop,create,get,stock}=fixture(t,{partial:false})
  let o=change(shop,register(shop,agree(shop,create())),'dispatch')
  denied(shop,o,'partial',{...consent,lines:[line('a')]})
  o=change(shop,o,'complete',consent)
  const input={variantId:'a',qty:1,reason:'Личная причина'}
  o=change(shop,o,'returnRequest',input,user)
  denied(shop,o,'returnRequest',input,user)
  denied(shop,o,'claim',{stage:'received'})
  o=change(shop,o,'claim',{stage:'rejected',reason})
  assert.equal(o.delivery.claim.outcome,reason)
  o=change(shop,o,'returnRequest',input,user)
  assert.equal(o.delivery.previousClaims[0].stage,'rejected')
  o=change(shop,o,'claim',{stage:'approved'})
  assert.equal(call(shop,owner,'stock.return',{...input,saleId:o.saleId}).error.code,'INVALID_STATE')
  assert.equal(stock('a').isolated,0)
  o=change(shop,o,'claim',{stage:'received'})
  assert.equal(o.delivery.claim.decision,null)
  assert.equal(stock('a').isolated,1)
  denied(shop,o,'claim',{stage:'settled',...consent})
  const {returnId}=o.delivery.claim
  ok(shop,owner,'stock.inspect',{returnId,action:'discard',reason})
  assert.equal(get(o).delivery.claim.decision,'discard')
  denied(shop,o,'claim',{stage:'settled'})
  o=change(shop,o,'claim',{stage:'settled',...consent})
  assert.equal(o.delivery.receipts[0].returned,1)
  denied(shop,o,'returnRequest',{...input,qty:2},user,'VALIDATION')
  o=change(shop,o,'returnRequest',input,user)
  assert.equal(o.delivery.previousClaims[1].decision,'discard')
  assert.equal(stock('a').isolated,0)
  assert.equal(stock('a').physical,3)
})

test('meeting and chat require explicit terms, direct courier handoff requires registration',t=>{
  const {shop,create}=fixture(t)
  const contact='В чате'
  const chat=create({methodId:'chat',fee:null,recipient:{contact},lines:[line('a')]})
  const meeting=create({methodId:'meet',fee:0,recipient:{contact,area:'У метро',window:'Вечером'},lines:[line('a')]})
  for (const order of [chat,meeting]) {
    denied(shop,order,'agree',{agreedAt:time(1)})
    denied(shop,order,'quote',{fee:0,reason},owner,'VALIDATION')
    const quote=change(shop,order,'quote',{fee:0,reason,at:time(1)})
    const accepted=accept(shop,quote)
    assert.equal(accepted.delivery.agreement,reason)
    if (order===chat) assert.equal(change(shop,accepted,'complete',consent).status,'sold')
    else assert.equal(change(shop,accepted,'ready').delivery.stage,'ready')
  }
  const fields={phone:recipient.phone,city:recipient.city,address:'Дом 12',window:'Утром'}
  const yandex=agree(shop,create({methodId:'yandex',fee:0,recipient:{...fields,name:recipient.name},lines:[line('a')]}))
  denied(shop,yandex,'dispatch')
  const registered=change(shop,yandex,'register')
  assert.equal(change(shop,registered,'dispatch').status,'transit')
  const own=agree(shop,create({methodId:'own',fee:100,recipient:fields,lines:[line('a')]}))
  assert.equal(change(shop,own,'dispatch').status,'transit')
})

test('bounded jobs process a mixed backlog exactly once even with paused checkout and a missed pickup',t=>{
  const {shop,create,get,tick,at,stock}=fixture(t)
  put(shop,'a',10)
  const ready=change(shop,agree(shop,create(pickup)),'ready')
  const ordinary=create({lines:[line('a')]})
  const pending=[]
  for (let i=0;i<8;i++) {
    const o=create({lines:[line('a')]})
    pending.push(change(shop,o,'quote',{fee:200,reason}))
  }
  publish(shop,c=>{c.fulfillment.paused=true})
  at(2)
  assert.deepEqual(tick(8),{expired:0,reminded:8})
  assert.deepEqual(tick(8),{expired:0,reminded:1})
  assert.deepEqual(tick(8),{expired:0,reminded:0})
  at(30)
  assert.deepEqual(tick(8),{expired:8,reminded:0})
  assert.deepEqual(tick(8),{expired:2,reminded:0})
  assert.deepEqual(tick(8),{expired:0,reminded:0})
  for (const o of [ready,ordinary,...pending]) {
    const result=get(o)
    assert.equal(result.status,'expired')
    assert.equal(result.delivery.offer,undefined)
  }
  assert.deepEqual(get(ready).delivery.events.slice(-2).map(e=>e.stage),['noShow','expired'])
  assert.equal(stock('a').free,15)
})

test('registered recipient and profile ciphertext cannot be exchanged between records',t=>{
  const {shop,create}=fixture(t)
  const a=create(), b=create()
  ok(shop,user,'order.saveProfile',{...shipment,...consent,version:0})
  shop.db.prepare('UPDATE trade_fulfillment SET private=(SELECT private FROM trade_fulfillment WHERE orderId=?) WHERE orderId=?')
    .run(a.id,b.id)
  shop.db.prepare('UPDATE trade_profiles SET private=(SELECT private FROM trade_fulfillment WHERE orderId=?)').run(a.id)
  assert.deepEqual(ok(shop,user,'order.recipient',{id:a.id}).recipient,recipient)
  assert.equal(call(shop,user,'order.recipient',{id:b.id}).error.code,'UNAVAILABLE')
  assert.equal(call(shop,user,'order.profile').error.code,'UNAVAILABLE')
})

test('the real local Telegram outbox uses the pickup deadline and no personal data or code',t=>{
  let now=start
  const shop=createShop({file:':memory:',mode:'demo',now:()=>now})
  t.after(()=>shop.close())
  shop.seed()
  publish(shop,config=>{
    config.fulfillment={seller:'Магазин Лист',support:'',bot:'',paused:false,methods:[
      {...preset('pickup','pickup'),enabled:true,address:'Площадь',hours:'Ежедневно',
        terms:'На месте',eta:'Сегодня',holdHours:2}
    ]}
  })
  shop.db.prepare('INSERT INTO telegram_consent(user_id,enabled,at) VALUES(?,1,?)').run(user.id,now)
  const v=ok(shop,user,'catalog.search',{inStock:true,limit:1}).items[0].variant
  const item={variantId:v.id,qty:1,price:v.price,version:v.version}
  const {order}=ok(shop,user,'order.create',body({...pickup,lines:[item]}))
  const ready=change(shop,agree(shop,order),'ready')
  now+=2*hour
  assert.equal(ok(shop,job,'trade.tick').reminded,1)
  const row=shop.db.prepare("SELECT * FROM telegram_outbox WHERE type='order.reminder'").get()
  assert.equal(deliverable(shop.context(job),row),true)
  assert.equal(JSON.parse(row.payload).expiresAt,ready.delivery.holdUntil)
  const message=render(shop.context(job),row)
  assert.ok(message.text.includes(order.number))
  assert.equal(JSON.stringify(row).includes(pickup.recipient.contact),false)
  assert.deepEqual(Object.keys(JSON.parse(row.payload)).sort(),['agreedAt','expiresAt','number','total'])
  now+=hour
  assert.equal(deliverable(shop.context(job),row),false)
})
