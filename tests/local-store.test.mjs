import test from 'node:test'
import assert from 'node:assert/strict'
import * as localStore from '../public/store/local.mjs'
import { createUI } from '../public/shared/ui.mjs'
import { components } from '../public/store/components.mjs'
import { setup, help, saved } from '../public/store/account.mjs'
import { cart, order, orders } from '../public/store/checkout.mjs'
import { item } from '../public/store/item.mjs'
import { lineOf } from '../public/store/model.mjs'
import { texts } from '../server/store/texts.mjs'

const offer={id:'a',seriesId:'one',categoryId:'liquid',title:'Серия',label:'Мята',seriesCover:'2',
  attrs:{flavor:'Мята',strength:'15MG',volume:'25ML'},version:2,free:3,price:11250}
const second={...offer,id:'b',label:'Слива',attrs:{...offer.attrs,flavor:'Слива'},price:21000,free:1}
const fields=['flavor','strength','volume'].map(id=>({id,title:id}))

async function screen() {
  const config={name:'Магазин',locale:'ru-RU',currency:null,timezone:'UTC',version:1,
    features:{saved:true},categories:[{id:'liquid',title:'Жидкости',fields}],pages:[],
    texts:{common:Object.fromEntries(Object.entries(texts).map(([key,d])=>[key,d.text]))}}
  const ui=await createUI({surface:'web',transport:async()=>({ok:true,data:{
    mode:'local',installId:'local',actor:{id:'buyer',rights:['buyer']},config}})})
  ui.localStore=localStore
  const s={ui,lines:[],orders:[],actions:{},forms:{},draft:{contact:''},record:{},area:{},
    saved:{favorites:[],searches:[],arrivals:[]},abort:new AbortController(),page:'catalog',
    show:body=>{s.body=body},save:()=>{},live:()=>true,on:()=>{},one:sel=>sel==='.st-footer'?{}:null,
    toast:()=>{},error:msg=>{s.err=msg},go:path=>{s.path=path}}
  Object.assign(s,components(s))
  setup(s)
  return s
}

test('Local shelf uses trusted cover IDs, variant precedence and a single escaped label',async()=>{
  const s=await screen()
  const unsafe={...offer,title:'<script>1</script>',variantCover:'//example.invalid/image'}
  const html=s.card(unsafe,false,2)
  assert.match(html,/src="\/local-covers\/2.png"/)
  assert.match(html,/&lt;script&gt;/)
  assert.match(html,/25\sмл/)
  assert.match(html,/15\sмг/)
  assert.doesNotMatch(html,/example\.invalid|<script|<svg class="st-cover"|мг\/мл|₽/)
  assert.match(s.artwork({...offer,variantCover:'4'}),/local-covers\/4.png/)
  assert.doesNotMatch(s.artwork({...unsafe,seriesCover:'../other'}),/<img|<svg/)
  assert.match(s.header(),/Цены демонстрационные · Заявки тестовые/)
  assert.doesNotMatch(s.header(),/data-action="menu"/)
  const other=components({...s,ui:{...s.ui,mode:'demo',localStore:undefined}})
  assert.match(other.artwork(offer),/<svg class="st-cover"/)
  assert.doesNotMatch(other.header(),/демонстрационные/)
})

test('Counts use only available liquid variants and never override search, paging or price order',()=>{
  const liquid={variant:offer,variantCount:2,variants:[offer,second]}
  const accessory={variant:{...offer,categoryId:'device',seriesCover:null},variantCount:1}
  const data={total:2,items:[accessory,liquid]}
  assert.match(localStore.liquidSummary(data,[]),/1 серия · 2 вкуса · 4 флакона/)
  liquid.variants[1]={...second,free:0}
  assert.match(localStore.liquidSummary(data,[]),/1 серия · 1 вкус · 3 флакона/)
  assert.equal(localStore.liquidSummary(data,[{key:'attrs'}]),'')
  assert.equal(localStore.liquidSummary({...data,total:3},[]),'')
  assert.equal(localStore.shelf(data,{},[])[0],liquid)
  assert.equal(localStore.shelf(data,{sort:'asc'},[])[0],accessory)
  assert.equal(localStore.shelf(data,{q:'Серия'},[{key:'q'}])[0],accessory)
  assert.equal(localStore.shelf({...data,total:8},{},[])[0],accessory)
})

test('Selected flavor and each price and balance survive a live item refresh',async t=>{
  const s=await screen()
  const previous=Object.getOwnPropertyDescriptor(globalThis,'document')
  t.after(()=>{if (previous) Object.defineProperty(globalThis,'document',previous); else delete globalThis.document})
  globalThis.document={title:''}
  let variants=[offer,second]
  s.ui.call=async()=>({variants,selectedId:second.id})
  await item(s)
  assert.match(s.body,/class="st-label">Слива/)
  assert.match(s.body,/Мята<\/span><span class="st-quote"><b>112,50/)
  assert.match(s.body,/Слива<\/span><span class="st-quote"><b>210,00/)
  variants=[offer,{...second,price:21100,free:0}]
  await s.recheck()
  assert.match(s.body,/211,00/)
  assert.match(s.body,/Нет в наличии/)
  assert.match(s.body,/data-action="hunt"/)
  assert.doesNotMatch(s.body,/class="st-step"/)
})

test('Local checkout still requires consent and uses a test identity and versioned cart',async()=>{
  const s=await screen()
  const requests=[]
  s.lines=[lineOf(offer,2)]
  s.commit=(lines,pending)=>{Object.assign(s,{lines,pending});return true}
  s.ui.call=async(action,input,key)=>{
    if (action==='catalog.cart') return {items:[offer]}
    requests.push({action,input,key})
    return {order:{id:'reserved'}}
  }
  await cart(s)
  assert.doesNotMatch(s.body,/name="contact"|Телефон/)
  assert.match(s.body,/local-covers\/2.png/)
  const form={elements:{accept:{checked:false}},querySelector:()=>({})}
  await s.forms.checkout(form)
  assert.equal(requests.length,0)
  assert.equal(s.err,s.t('consentRequired'))
  form.elements.accept.checked=true
  await s.forms.checkout(form)
  assert.equal(requests.length,1)
  assert.equal(requests[0].action,'order.create')
  assert.ok(requests[0].key)
  assert.deepEqual(requests[0].input,{lines:[lineOf(offer,2)],contact:'Тестовый покупатель',termsVersion:1})
  assert.equal(s.path,'#/order/reserved')
})

test('Local receipts, help and hunts have no contacts, recovery codes or notification controls',async()=>{
  const s=await screen()
  const hidden=/data-action="(?:contact|copyNumber|recovery|notify|issueCode)"|type="password"|name="notify"/
  help(s)
  assert.doesNotMatch(s.body,hidden)
  await orders(s)
  assert.doesNotMatch(s.body,hidden)
  s.ui.call=async()=>({order:{number:'1',status:'new',total:offer.price,lines:[{title:offer.title,qty:1,price:offer.price}]}})
  await order(s)
  assert.match(s.body,/data-action="cancelOrder"/)
  assert.doesNotMatch(s.body,hidden)
  s.draft.tab='searches'
  s.saved.searches=[{id:'watch',query:{variantId:offer.id},variant:offer,count:0}]
  await saved(s)
  assert.match(s.body,/data-action="pause"/)
  assert.doesNotMatch(s.body,hidden)
  s.open=(_,body)=>{s.body=body}
  s.saveSearch({variantId:offer.id,max:12300},null,offer)
  assert.doesNotMatch(s.body,hidden)
  let sent
  s.ui.call=async(action,input)=>{sent={action,input};return {search:{id:'watch'}}}
  await s.forms.save({isConnected:false})
  assert.deepEqual(sent,{action:'saved.save',input:{query:{variantId:offer.id,max:12300}}})
})
