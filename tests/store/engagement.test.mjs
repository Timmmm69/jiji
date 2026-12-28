import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createShop } from '../../server/core/index.mjs'
import { pump } from '../../server/telegram/index.mjs'
import { line, reservation } from '../integration/client.mjs'

const day=86400000
const first={role:'buyer',channel:'mini',id:'tg:700000001'}
const second={...first,id:'tg:700000002'}
const owner={role:'owner',channel:'desk',id:'owner'}
const dates={from:'2026-12-01T00:00:00Z',to:'2027-01-01T00:00:00Z'}
function setup(t){
  let now=Date.parse('2026-12-28T10:00:00Z')
  const shop=createShop({file:':memory:',mode:'demo',now:()=>now})
  shop.seed()
  t.after(()=>shop.close())
  const request=(actor,action,input={})=>shop.invoke(actor,{action,input,key:randomUUID()})
  const call=actor=>(action,input)=>{
    const result=request(actor,action,input)
    assert.equal(result.ok,true,action+' '+JSON.stringify(result.error))
    return result.data
  }
  const mini=call(first),desk=call(owner),friend=call(second)
  function order(buyer){
    const p=buyer('catalog.search',{inStock:true}).items[0].variant
    return buyer('order.create',reservation(buyer('session.get'),line(p,1))).order
  }
  return {shop,request,mini,friend,desk,order,now,advance:ms=>now+=ms}
}

test('Аккаунт и частота подписки разделены между покупателями, устаревшая правка отклоняется',t=>{
  const {mini,friend,desk,request}=setup(t)
  const {search}=mini('saved.save',{query:{categoryId:'paper'},cadence:'daytime',once:true,notify:true})
  const [a]=mini('saved.list').searches
  assert.equal(a.revision,1)
  assert.equal(a.cadence,'daytime')
  assert.equal(a.once,true)
  assert.ok(a.preview.length)
  const change={id:search.id,cadence:'daily',revision:a.revision}
  mini('saved.update',change)
  assert.equal(request(first,'saved.update',change).error.code,'CONFLICT')
  assert.equal(request(second,'saved.update',change).error.code,'NOT_FOUND')
  assert.equal(mini('saved.list').searches[0].revision,2)
  mini('account.preferences',{profile:{queries:[{categoryId:'paper'}],excluded:['узор']}})
  assert.deepEqual(mini('saved.list').profile.excluded,['узор'])
  assert.ok(!friend('saved.list').profile)
  mini('account.preferences',{profile:null})
  assert.ok(!mini('saved.list').profile)
  assert.equal(mini('account.step',{stage:'item'}).tracked,false)
  mini('account.settings',{action:'delete'})
  desk('report.monitor',{action:'review',user:first.id,status:'review'})
  assert.equal(mini('account.status').deletion,'review')
  assert.equal(friend('account.status').deletion,null)
  assert.equal(request(first,'report.health').ok,false)
  assert.equal(desk('report.health').requests.length,1)
})

test('Бонус за первую покупку, подтверждение, история, сверка, повтор и отмена',t=>{
  const {mini,friend,desk,request,order,now,advance}=setup(t)
  desk('report.monitor',{action:'campaign',amount:5,previous:0})
  const {code}=mini('account.share',{amount:5})
  assert.equal(mini('account.invite',{code}).eligible,false)
  assert.equal(friend('account.accept',{code}).accepted,true)
  assert.equal(request(second,'account.accept',{code}).ok,false)
  const created=order(friend)
  const agreed=desk('order.change',{id:created.id,version:created.version,action:'agree',agreedAt:new Date(now+3600000).toISOString()}).order
  desk('order.change',{id:agreed.id,version:agreed.version,action:'complete',consent:true})
  assert.equal(friend('account.wallet').rewards.length,1)
  const reward=mini('account.wallet').rewards[0]
  assert.equal(reward.amount,5)
  const target=order(mini)
  const input={id:reward.id,orderId:target.id,version:target.version}
  assert.equal(request(second,'account.redeem',input).ok,false)
  mini('account.redeem',input)
  assert.equal(request(first,'account.redeem',input).ok,false)
  const status=mini('account.status',{detail:true})
  assert.equal(status.unread,true)
  assert.ok(status.events.every(e=>e.orderId===target.id))
  mini('account.settings',{action:'read',seq:status.events[0].seq})
  assert.equal(mini('account.status').unread,false)
  desk('order.change',{id:target.id,version:target.version+1,action:'cancel',reason:'Отмена заявки'})
  assert.equal(mini('account.wallet').rewards[0].used,null)
  const report=desk('report.insights',dates)
  assert.equal(report.sold,1)
  const sale=report.sales[0]
  const cash={id:sale.id,received:200,expense:30,previous:{received:null,expense:null}}
  desk('report.reconcile',cash)
  assert.equal(request(owner,'report.reconcile',cash).error.code,'CONFLICT')
  assert.equal(desk('report.insights',dates).finance.expense,30)
  assert.ok(desk('report.history',{entity:String(created.number)}).items.length)
  desk('report.monitor',{action:'digest',active:true})
  advance(7*day)
  assert.equal(desk('report.digest').due,true)
  desk('report.monitor',{action:'seen'})
  assert.equal(desk('report.digest').due,false)
})

test('Серия изображений наследуется, скрытие нескольких вариантов проверяет версии атомарно',t=>{
  const {mini,desk,request,shop}=setup(t)
  const [a,b]=desk('goods.list').items.filter(x=>x.published&&x.stock.free)
  const image='data:image/jpeg;base64,'+Buffer.from([255,216,255,...Array(80).fill(9),255,217]).toString('base64')
  const data={id:a.id,version:a.version,scope:'series',frames:[{image,thumb:image}]}
  assert.equal(request(first,'goods.changeMedia',data).ok,false)
  assert.equal(request(owner,'goods.changeMedia',{...data,frames:[{image:'oops'}]}).ok,false)
  desk('goods.changeMedia',data)
  const item=desk('goods.list',{id:a.id}).items[0]
  assert.equal(item.imageScope,'series')
  assert.equal(item.thumb,image)
  const context=shop.context(owner)
  assert.equal(context.s.goods.get(context,a.id).images,undefined)
  assert.equal(desk('goods.gallery',{id:a.id,scope:'series'}).frames[0].thumb,image)
  const selected={seriesId:item.seriesId,variantId:a.id}
  const full=mini('catalog.item',selected)
  assert.deepEqual(full.variants.find(v=>v.id===a.id).thumbs,[image])
  assert.equal(mini('catalog.item',{...selected,photo:0}).image,image)
  assert.equal(mini('catalog.item',{...selected,summary:true}).variants.some(v=>v.thumbs),false)
  desk('goods.changeMedia',{id:a.id,version:item.version,scope:'variant',frames:[],note:'Комбинируется',extras:[b.id]})
  assert.equal(mini('account.complements',{variantId:a.id}).items[0].id,b.id)
  const rows=desk('goods.list',{ids:[a.id,b.id]}).items.map(({id,version})=>({id,version}))
  assert.equal(request(owner,'goods.hideMany',{items:[rows[0],{...rows[1],version:0}]}).ok,false)
  assert.equal(desk('goods.list',{id:rows[0].id}).items[0].published,true)
  desk('goods.hideMany',{items:rows})
  assert.equal(desk('goods.list',{id:rows[0].id}).items[0].published,false)
  assert.ok(desk('report.rank').items.some(x=>x.id===a.id))
})

function bot(shop){
  let sequence=0
  const chat={id:700000001,type:'private'},from={id:chat.id,is_bot:false}
  const update=async event=>{
    const result=await shop.adapter.handle({shop,path:'/local/telegram',body:{type:'update',update:{update_id:++sequence,...event}}})
    assert.ok(result.body.ok,JSON.stringify(result.body.error))
    return result.body.data
  }
  return {
    message:body=>update({message:{chat,from,...body}}),
    callback:data=>update({callback_query:{id:randomUUID(),from,message:{chat},data}})
  }
}

test('Телефон подтверждается только своим свежим контактом и выдается ровно один раз',async t=>{
  const {mini,friend,now,advance,shop}=setup(t)
  const {message}=bot(shop)
  const request=mini('account.phoneBegin')
  const contact={user_id:700000001,phone_number:'+12025550138'}
  await message({contact,date:now/1000-30})
  assert.equal(mini('account.phoneRead',request).phone,null)
  await message({contact,date:now/1000})
  assert.equal(friend('account.phoneRead',request).closed,true)
  assert.equal(mini('account.phoneRead',request).phone,contact.phone_number)
  assert.equal(mini('account.phoneRead',request).closed,true)
  const stale=mini('account.phoneBegin')
  advance(91000)
  assert.equal(mini('account.phoneRead',stale).closed,true)
  const welcome=await message({text:'/start'})
  advance(660000)
  assert.notEqual((await message({text:'/start'})).reply.text,welcome.reply.text)
})

test('Дневная подборка объединяет поступления и ставит разовое ожидание на паузу только после доставки',async t=>{
  const {mini,desk,shop,advance}=setup(t)
  const {message,callback}=bot(shop)
  const challenge=await message({text:'/notify'})
  await callback(challenge.reply.buttons[0][0].data)
  mini('saved.save',{query:{categoryId:'paper'},notify:true,cadence:'daily',once:true})
  for(const title of ['Тетрадь в клетку','Тетрадь в линейку']){
    const product=desk('goods.save',{product:{title,categoryId:'paper',attrs:{format:'A5'}}}).product
    desk('stock.adjust',{variantId:product.id,action:'count',qty:2,reason:'Пересчёт'})
    const priced=desk('goods.price',{id:product.id,price:250,version:product.version}).product
    desk('goods.publish',{id:product.id,version:priced.version,published:true})
  }
  const sent=[]
  const send=async msg=>{sent.push(msg);return {ok:true}}
  await pump(shop,{send})
  assert.equal(sent.length,0)
  advance(8*3600000)
  await pump(shop,{send:async()=>({ok:false,error_code:429,parameters:{retry_after:30}})})
  assert.equal(mini('saved.list').searches[0].paused,false)
  advance(31000)
  await pump(shop,{send})
  assert.equal(sent.length,1)
  assert.match(sent[0].text,/Подборка за день · 2/)
  assert.equal(mini('saved.list').searches[0].paused,true)
  assert.equal(mini('saved.list').arrivals.length,2)
})
