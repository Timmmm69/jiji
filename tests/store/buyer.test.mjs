import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createUI } from '../../public/shared/ui.mjs'
import { components } from '../../public/store/components.mjs'
import { basket, cartFrom, categoryQuery, controls, currentPath, different, lineOf, merge, nearest, pathOf, priceInput, totalOf, unitPrice, without } from '../../public/store/model.mjs'
import { cart as renderCart } from '../../public/store/checkout.mjs'
import { saved as renderSaved } from '../../public/store/account.mjs'
import { createShop } from '../../server/core/index.mjs'
import * as goods from '../../server/goods/index.mjs'
import * as trade from '../../server/trade/index.mjs'
import * as store from '../../server/store/index.mjs'

function setup(t) {
  const shop=createShop({file:':memory:',mode:'demo',modules:{goods,trade,store}})
  t.after(()=>shop.close())
  shop.seed()
  const owner={id:'owner',role:'owner',channel:'desk'}
  const client=surface=>createUI({surface,transport:async r=>shop.invoke({id:'buyer-'+surface,role:'buyer',channel:surface},r)})
  const manage=(action,input={})=>{
    const result=shop.invoke(owner,{action,input,key:randomUUID()})
    assert.equal(result.ok,true,action+' '+JSON.stringify(result.error))
    return result.data
  }
  return {client,manage}
}

test('Search conditions clear independently. Bounds use exact hundredths and deep links encode IDs.',()=>{
  for(const [a,b] of [['0,01',1],['10.4',1040],['1234',123400],['1.231',null],['-1',null],['1e3',null],['',null]]) {
    assert.equal(unitPrice(a),b)
  }
  const q={attrs:{color:['m','k'],size:['2']},categoryId:'tools',q:'test',sort:'asc',max:300}
  const part=controls(q,[]).find(p=>p.value==='m')
  assert.deepEqual(without(q,part).attrs,{color:['k'],size:['2']})
  assert.deepEqual(categoryQuery(q,{id:'paper',fields:[{id:'color',filter:true}]}),{...q,categoryId:'paper',attrs:{color:['m','k']}})
  const v={seriesId:'а/б',id:'& ?'}
  assert.deepEqual(currentPath(pathOf(v)),{page:'item',id:v.seriesId,variantId:v.id})
  assert.deepEqual(currentPath(pathOf(v)+'?panel'),{page:'item',id:v.seriesId,variantId:v.id})
  for(const price of [0,1,49,100,49001,Number.MAX_SAFE_INTEGER-1,Number.MAX_SAFE_INTEGER]) {
    assert.equal(unitPrice(priceInput(price)),price)
  }
  assert.equal(currentPath('#/item/%00/%zz').page,'catalog')
  assert.deepEqual(nearest([{status:'expired'},{status:'new',expiresAt:'2026-06'},{status:'agreed',agreedAt:'2026-05'}]).map(o=>o.status),['agreed','new'])
})

test('Cart merges by variant, exposes changes, reserves only on submit, replays once and cancels',async t=>{
  const {client,manage}=setup(t)
  const web=await client('web')
  const {items}=await web.call('catalog.search',{q:'Лён'})
  const {variants:[a,b]}=await web.call('catalog.item',{seriesId:items[0].seriesId})
  const cart=merge(merge(merge([],a,2),b,1),a,1)
  assert.equal(cart.length,2)
  assert.equal(totalOf(cart),a.price*3+b.price)
  assert.equal(merge(cart,b,1),'invalidQty')
  assert.deepEqual(cartFrom([...cart,...cart]),[])
  assert.deepEqual(cartFrom([{...cart[0],contact:'ignored'}]),[cart[0]])
  const read=async()=> (await web.call('catalog.cart',{ids:[a.id,b.id]})).items
  assert.deepEqual(await read(),[a,b])
  manage('goods.price',{id:a.id,version:a.version,price:a.price+100})
  const [updated]=await read()
  assert.ok(different(cart[0],updated))
  assert.equal(merge(cart,updated,1),'checkCart')
  const input={contact:'Демонстрация',termsVersion:web.config.version,lines:cart}
  await assert.rejects(web.call('order.create',input),{code:'OFFER_CHANGED'})
  assert.equal((await web.call('order.mine')).orders.length,0)
  input.lines[0]=lineOf(updated,3)
  const key=randomUUID()
  const {order}=await web.call('order.create',input,key)
  assert.equal((await web.call('order.create',input,key)).order.id,order.id)
  assert.equal((await web.call('order.mine')).orders.length,1)
  assert.equal((await read())[0].free,a.free-3)
  assert.equal((await read())[1].free,0)
  assert.equal(order.total,totalOf(input.lines))
  const other=await client('mini')
  await assert.rejects(other.call('order.get',{id:order.id}),{code:'NOT_FOUND'})
  await web.call('order.change',{id:order.id,version:order.version,action:'cancel',reason:'Тест'})
  assert.deepEqual(await read(),[updated,b])
})

test('Guest cart and in-flight identity survive reload without persistent contact or cross-user reuse', t=>{
  function memory(){
    const map=new Map()
    return {getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)}
  }
  for(const name of ['localStorage','sessionStorage']) {
    const old=Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{value:memory(),configurable:true})
    t.after(()=>{if(old)Object.defineProperty(globalThis,name,old);else delete globalThis[name]})
  }
  const one=basket('test:web:one'), another=basket('test:web:one')
  const line={variantId:'a',price:25,version:1,qty:2}
  const pending={key:randomUUID(),termsVersion:4}
  one.load();another.load()
  one.commit([line],pending)
  one.contact(pending.key,'Тест')
  assert.ok(!localStorage.getItem(one.name).includes('Тест'))
  assert.equal(another.commit([]),'otherCart')
  assert.deepEqual(another.load(),{lines:[line],pending})
  assert.equal(another.contact(pending.key),'Тест')
  for (const scope of ['test:web:two','test:mini:one','other:web:one']) {
    assert.deepEqual(basket(scope).load(),{lines:[],pending:null})
    assert.equal(basket(scope).contact(pending.key),'')
  }
  one.contact(pending.key,'')
  assert.equal(another.contact(pending.key),'')
  assert.equal(another.commit([]),'retryPending')
  assert.equal(another.commit([],null,randomUUID()),'otherCart')
  assert.deepEqual(one.load(),{lines:[line],pending})
  assert.equal(one.commit([],null,pending.key),undefined)
  assert.equal(another.commit([],null,pending.key),'otherCart')
  const next={...line,qty:1}
  one.commit([next])
  assert.equal(one.commit([],null,pending.key),'otherCart')
  assert.deepEqual(one.load(),{lines:[next],pending:null})
  assert.equal(one.commit([{...line,price:Number.MAX_SAFE_INTEGER}]),'invalidTotal')
  assert.deepEqual(one.load().lines,[next])
})

test('Read-only storage keeps a tab draft, refuses an unrecorded order and retries after space is freed',t=>{
  const old=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  let raw=null,full=true
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:()=>raw,setItem:(_,value)=>{if(full)throw new Error('QuotaExceededError');raw=value}
  }})
  t.after(()=>{if(old)Object.defineProperty(globalThis,'localStorage',old);else delete globalThis.localStorage})
  const store=basket('quota')
  const lines=[{variantId:'one',qty:2,price:2500,version:1}]
  store.load()
  assert.equal(store.commit(lines),'localOnly')
  assert.deepEqual(store.load().lines,lines)
  const pending={key:randomUUID(),termsVersion:1}
  assert.equal(store.commit(lines,pending),'failedSave')
  assert.deepEqual(store.load(),{lines,pending:null})
  full=false
  assert.equal(store.commit(lines,pending),undefined)
  assert.deepEqual(basket('quota').load(),{lines,pending})
})

test('Unconfirmed availability survives quantity edits and a failed refresh, then unlocks on a successful check',async()=>{
  let online=true,created=0,markup
  const offer={id:'a',seriesId:'s',qty:1,price:2500,version:1,free:3,title:'Лён',attrs:{}}
  const ui={config:{version:1},money:String,escape:String,t:key=>key,call:async action=>{
    if(action==='order.create')created++
    if(!online)throw Object.assign(new Error('offline'),{code:'UNAVAILABLE'})
    return {items:[offer]}
  }}
  const s={ui,storage:{},lines:[lineOf(offer,1)],area:{querySelectorAll:()=>[]},draft:{contact:''},
    on:()=>{},live:()=>true,actions:{},forms:{},one:()=>null,show:html=>{markup=html},
    error:()=>{},commit:lines=>{s.lines=lines;return true}}
  Object.assign(s,components(s))
  await renderCart(s)
  const plus={closest:()=>({dataset:{line:offer.id}})}
  online=false
  await s.recheck()
  s.actions.plus(plus)
  assert.equal(s.lines[0].qty,2)
  assert.match(markup,/disabled>store.checkout/)
  await s.forms.checkout({elements:{contact:{value:'Demo'},accept:{checked:true}}})
  assert.equal(created,0)
  online=true
  await s.recheck()
  assert.doesNotMatch(markup,/disabled>store.checkout/)
  s.stale()
  s.actions.plus(plus)
  assert.match(markup,/disabled>store.checkout/)
})

test('Receipt lookup never resubmits a cart, keeps unsent lines and clears a confirmed or hidden order', async()=>{
  for (const outcome of ['sent','missing','hidden','offline']) {
    const pending={key:randomUUID(),termsVersion:1}
    const lines=[{variantId:'a',price:100,version:1,qty:2}]
    const calls=[]
    let page, error, committed
    const ui={config:{version:1},escape:String,t:key=>key,call:async(action,input,key)=>{
      calls.push([action,input.abandon,key])
      if (outcome==='offline') throw Object.assign(new Error(),{code:'UNAVAILABLE'})
      if (outcome==='hidden') throw Object.assign(new Error(),{code:'NOT_FOUND',details:{closed:true}})
      if (outcome==='sent') return {order:{id:'order-8'}}
      return {order:null,closed:input.abandon}
    }}
    const s={ui,lines,pending,storage:{contact:(key,value)=>assert.deepEqual([key,value],[pending.key,''])},
      area:{},draft:{contact:''},on:()=>{},show:()=>{},live:()=>true,actions:{retry:()=>{page='cart'}},forms:{},
      error:message=>{error=message},go:path=>{page=path},run:async job=>{try{await job()}catch(err){error=err.code}},
      commit:(next,lock,key)=>{committed=[next,lock,key];s.lines=next;s.pending=lock;return true}}
    Object.assign(s,components(s))
    await renderCart(s)
    assert.deepEqual(calls,[['order.recover',false,pending.key]])
    if (outcome==='offline') {
      assert.equal(error,'UNAVAILABLE')
      assert.equal(committed,undefined)
      assert.equal(s.pending,pending)
    } else if (outcome==='missing') {
      assert.equal(committed,undefined)
      await s.actions.backToCart()
      assert.deepEqual(calls[1],['order.recover',true,pending.key])
      assert.deepEqual(committed,[lines,null,pending.key])
      assert.equal(page,'cart')
    } else {
      assert.deepEqual(committed,[[],null,pending.key])
      if (outcome==='sent') assert.equal(page,'#/order/order-8')
      else assert.equal(error,'store.orderMissing')
    }
  }
})

test('Saved search edit keeps its exact variant, budget and tab instead of reconstructing filters', async t=>{
  const ui=await setup(t).client('web')
  const item=(await ui.call('catalog.search',{})).items[0].variant
  const query={variantId:item.id,max:item.price}
  await ui.call('saved.save',{query})
  let page, markup, tab
  const s={ui,saved:await ui.call('saved.list'),actions:{},draft:{tab:'favorites'},record:{tab:'searches'},
    live:()=>true,save:fields=>{tab=fields.tab},show:html=>{markup=html},go:(route,replace,fields)=>{page={route,fields}}}
  Object.assign(s,components(s))
  await renderSaved(s)
  assert.equal(tab,'searches')
  assert.ok(markup.includes(item.title) && markup.includes(ui.money(item.price)))
  const {id}=s.saved.searches[0]
  s.actions.edit({dataset:{id}})
  assert.deepEqual(page,{route:'#/catalog',fields:{edit:id,depth:16,query}})
  const card=s.card({...item,brand:'',attrs:{color:'constructor'}},false,4)
  assert.doesNotMatch(card,/undefined/)
  assert.match(card,/Вариантов в серии · 4/)
})

test('Publications and restore are observable in web and Mini App text, accessible names, fields and rules',async t=>{
  const {client,manage}=setup(t)
  const web=await client('web'),mini=await client('mini')
  const {published:config,revision}=manage('settings.get')
  const v=(await web.call('catalog.search')).items[0].variant
  const render=ui=>components({ui,saved:{favorites:[]},lines:[],page:'catalog'})
  assert.match(render(web).nav(),/Корзина/)
  config.texts.web['store.cart']='Моя корзина'
  config.texts.mini['store.cart']='Покупки'
  config.texts.common['store.favorite']='Сохранить {title}'
  config.texts.common['store.invalidContact']='Оставьте способ связи.'
  config.texts.common['store.contact']='Ваш контакт'
  config.categories[0].fields[0].title='Формат листа'
  config.contact='Стойка выдачи'
  config.pages.find(p=>p.id==='reserve').body='Уточните срок у продавца.'
  config.theme.accent='#1b443c'
  const saved=manage('settings.save',{revision,config})
  await web.refresh()
  assert.doesNotMatch(render(web).nav(),/Моя корзина/)
  const pub=manage('settings.publish',{revision:saved.revision,reason:'Проверка витрины'})
  await Promise.all([web.refresh(),mini.refresh()])
  assert.match(render(web).nav(),/Моя корзина/)
  assert.match(render(mini).nav(),/Покупки/)
  assert.match(render(web).heart(v),/aria-label="Сохранить /)
  assert.equal(mini.t('store.invalidContact'),'Оставьте способ связи.')
  assert.equal(web.t('store.contact'),'Ваш контакт')
  assert.equal(web.config.categories[0].fields[0].title,'Формат листа')
  assert.equal(web.config.contact,'Стойка выдачи')
  assert.equal(web.config.theme.accent,'#1b443c')
  assert.equal(mini.config.pages.find(p=>p.id==='reserve').body,'Уточните срок у продавца.')
  assert.doesNotMatch(render(web).card({...v,title:'<img onerror="throw Error()">' }),/<img/)
  assert.equal((await client('web')).t('store.cart'),'Моя корзина')
  manage('settings.restore',{revision:pub.revision,version:1,reason:'Возврат'})
  await web.refresh()
  assert.equal(web.t('store.cart'),'Корзина')
  assert.equal(web.config.version,3)
})
