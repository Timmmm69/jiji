import test from 'node:test'
import assert from 'node:assert/strict'
import { createShop } from '../../server/core/index.mjs'
import * as goods from '../../server/goods/index.mjs'
import * as trade from '../../server/trade/index.mjs'
import * as store from '../../server/store/index.mjs'
import {headers,row,workbook} from './workbook.mjs'

const owner={id:'owner',role:'owner',channel:'desk'}
const job={id:'system',role:'system',channel:'job'}
const receiver={id:'clerk',role:'seller',channel:'desk',rights:['receive']}
const config={sourceId:'-10090001',categoryId:'paper',generation:0,enabled:true}
const caption='Лист · Белая ночь\nФормат: A5\nЦвета: 1. Лён, 2. Ива\nЦена: 300\nВ наличии 27 шт.'
const post={sourceId:config.sourceId,generation:1,messageId:'9',groupId:null,editedAt:'2026-12-20T10:00:00Z',text:caption,attachments:[]}
function setup(t,mode='demo') {
  const telegram={schema:'',actions:{'test.ingest':{write:true,access:'internal',run:(c,p)=>c.s.goods.ingest(c,p)}}}
  const shop=createShop({mode,file:':memory:',modules:{goods,trade,store,telegram}})
  t.after(()=>shop.close())
  const invoke=(action,input={},actor=owner,key=crypto.randomUUID())=>shop.invoke(actor,{action,input,key})
  const call=(...args)=>{
    const result=invoke(...args)
    assert.equal(result.ok,true,JSON.stringify(result.error))
    return result.data
  }
  const push=p=>call('test.ingest',{...post,...p},job)
  const read=draftId=>call('channel.get',{draftId})
  const products=()=>goods.services.all(shop.context(job))
  if (mode==='demo') assert.deepEqual(call('channel.source',config).source,{...config,generation:1})
  return {shop,invoke,call,push,read,products}
}
const edit=(d,index=0)=>({draftId:d.draftId,version:d.version,rowId:d.rows[index].rowId})
test('I8 · упорядочение частей альбома, два описания, позднее дополнение и повтор',t=>{
  const {push,read,products,call}=setup(t)
  const groupId='album'
  const {draftId}=push({groupId,text:'',attachments:['last']})
  assert.equal(read(draftId).rows.length,0)
  assert.equal(push({messageId:'8',groupId,text:'Цвет: Чай',attachments:['extra']}).draftId,draftId)
  const first={groupId,messageId:'3',attachments:['first']}
  assert.equal(push(first).draftId,draftId)
  assert.deepEqual(push(first),{draftId,ignored:true})
  assert.deepEqual(push({...first,editedAt:'2026-12-20T09:59:59Z',text:'Старый текст'}),{draftId,ignored:true})
  const d=read(draftId)
  assert.equal(d.version,3)
  assert.deepEqual(d.rows.map(x=>x.fields['attrs.color']),['Лён','Ива','Чай'])
  assert.equal(d.rows[0].fields.title,'Белая ночь')
  assert.equal(d.rows[0].fields.description,undefined)
  assert.deepEqual(d.attachments,['first','extra','last'])
  assert.equal(push({groupId,messageId:'10',text:'',attachments:['last','added']}).draftId,draftId)
  assert.deepEqual(read(draftId).attachments,['first','extra','last','added'])
  assert.equal(call('channel.list').drafts.length,1)
  assert.deepEqual(products(),[])
  assert.equal(read(push({messageId:'32',text:'В наличии 99 шт.'}).draftId).rows.length,0)
})
test('I8 · правка сохраняет ручной ввод, принятый вариант меняется только по выбранным полям',t=>{
  const {push,read,call,products,invoke,shop}=setup(t)
  const {draftId}=push({})
  const original=read(draftId)
  call('channel.save',{...edit(original),fields:{description:'Запись вручную'}},receiver)
  assert.equal(invoke('channel.save',edit(original)).error.code,'CONFLICT')
  const update={editedAt:'2026-12-20T11:00:00Z',text:caption.replace('A5','A6')+'\nОписание: Слова автора'}
  push(update)
  const d=read(draftId)
  assert.equal(d.rows[0].fields.description,'Запись вручную')
  assert.equal(d.rows[0].fields['attrs.format'],'A6')
  assert.equal(invoke('channel.apply',edit(d),receiver).error.code,'FORBIDDEN')
  assert.equal(invoke('channel.apply',{...edit(d),fields:{price:'5'}}).error.code,'VALIDATION')
  const {variantId:id}=call('channel.apply',edit(d))
  call('channel.apply',edit(read(draftId),1))
  const [item,b]=products()
  assert.equal(item.seriesId,b.seriesId)
  assert.equal(item.description,'Запись вручную')
  assert.equal(item.price,null)
  assert.equal(item.published,false)
  const stock=()=>trade.services.stock(shop.context(job),id).physical
  assert.equal(stock(),0)
  const fileBase64=workbook(row(7,headers)+row(8,['code','Блокнот Лист Белая ночь [A6] (Лён)',3,'шт',75,225])).toString('base64')
  const receipt=call('receipt.preview',{fileBase64,sourceId:'Бумага',number:'1',date:'2026-12-21'})
  assert.equal(receipt.rows[0].variantId,id)
  const accepted=call('receipt.accept',{draftId:receipt.draftId,version:receipt.version,rows:receipt.rows.map(r=>({...r,confirmed:true}))})
  assert.deepEqual(accepted.variantIds,[id])
  assert.equal(stock(),3)
  const price=call('goods.price',{id,price:8200,version:item.version}).product
  const published=call('goods.publish',{id,version:price.version,published:true}).product
  const before=call('goods.save',{product:{id,version:published.version,variantCover:'local-test'}}).product
  push({editedAt:'2026-12-20T12:00:00Z',text:update.text.replace('Слова автора','Новый текст').replace('A6','A4')})
  assert.deepEqual(products()[0],before)
  const now=read(draftId)
  const candidate=now.rows[0].candidates[0]
  assert.deepEqual(candidate.changes.map(x=>x.key),['label','description','attrs.format'])
  const action={...edit(now),variantId:id,productVersion:before.version,keys:['label','attrs.format']}
  assert.equal(invoke('channel.apply',{...action,productVersion:1}).error.code,'CONFLICT')
  assert.equal(invoke('channel.apply',{...action,keys:['published']}).error.code,'VALIDATION')
  call('channel.apply',action)
  assert.deepEqual(products()[0],{...before,version:before.version+1,label:'A4 · Лён',attrs:{format:'A4',color:'Лён'}})
  assert.equal(stock(),3)
  assert.deepEqual(read(draftId).rows[0].candidates[0].changes,[])
})
test('I8 · у разных подписей альбома свои серии, марки и варианты даже при совпадении цвета',t=>{
  const {push,read,call,products}=setup(t)
  const groupId='collection'
  const alpha='Лист · Поле\nФормат: A5\nЦвет: Лён'
  const beta='Мир · Роща\nФормат: A5\nЦвет: Лён'
  const {draftId}=push({groupId,messageId:'21',text:beta})
  call('channel.save',{...edit(read(draftId)),fields:{description:'Только у рощи'}})
  push({groupId,messageId:'20',text:alpha})
  const d=read(draftId)
  assert.deepEqual(d.rows.map(x=>[x.fields.brand,x.fields.title,x.fields.description]),[
    ['Лист','Поле',undefined],['Мир','Роща','Только у рощи']])
  call('channel.apply',edit(d))
  call('channel.apply',edit(read(draftId),1))
  const [a,b]=products()
  assert.notEqual(a.seriesId,b.seriesId)
  push({groupId,messageId:'21',text:beta.replace('A5','A6'),editedAt:'2026-12-20T11:00:00Z'})
  const after=read(draftId)
  assert.equal(after.rows[0].pending,false)
  assert.equal(after.rows[1].pending,true)
  assert.equal(after.rows[1].variantId,b.id)
  assert.deepEqual(products(),[a,b])
})

test('I8 · повторные строки цвета, исчезновение и восстановление ручных и принятых вариантов',t=>{
  const {push,read,call,invoke}=setup(t)
  const text='Лист · Поле\nФормат: A5\nЦвет: Синий\nЦвета: Лён, Ива\nЦвет: Красный'
  const {draftId}=push({text})
  const d=read(draftId)
  const colors=rows=>rows.map(r=>r.fields['attrs.color'])
  assert.deepEqual(colors(d.rows),['Синий','Лён','Ива','Красный'])
  call('channel.save',{...edit(d),fields:{description:'Только у синего'}})
  const {variantId}=call('channel.apply',edit(read(draftId),3))
  push({text:text.replace('Синий','Чёрный').replace('Красный','Белый'),editedAt:'2026-12-20T11:00:00Z'})
  const changed=read(draftId)
  assert.deepEqual(colors(changed.rows.filter(r=>r.missing)),['Синий','Красный'])
  assert.equal(changed.rows[0].fields.description,undefined)
  assert.equal(changed.rows[3].variantId,null)
  assert.equal(invoke('channel.apply',edit(changed,4)).error.code,'INVALID_STATE')
  push({text,editedAt:'2026-12-20T12:00:00Z'})
  const back=read(draftId)
  assert.deepEqual(colors(back.rows),colors(d.rows))
  assert.equal(back.rows[0].fields.description,'Только у синего')
  assert.equal(back.rows[3].variantId,variantId)
})

test('I8 · одиночная правка цвета в подписи предлагает изменения принятой карточки',t=>{
  const {push,read,call,products}=setup(t)
  const text='Лист · Берег\nФормат: A5\nЦвет: Белый'
  const {draftId}=push({text})
  const {variantId}=call('channel.apply',edit(read(draftId)))
  push({text:text.replace('Белый','Молочный'),editedAt:'2026-12-20T11:00:00Z'})
  const d=read(draftId)
  assert.equal(d.rows.length,1)
  assert.equal(d.rows[0].variantId,variantId)
  assert.equal(d.rows[0].pending,true)
  assert.deepEqual(d.rows[0].candidates[0].changes.map(x=>x.key),['label','attrs.color'])
  assert.equal(products()[0].attrs.color,'Белый')
})

test('I8 · смена источника, закрытие, проверка прав, устаревшее задание',t=>{
  const {push,read,call,shop,invoke}=setup(t)
  const before=goods.services.source(shop.context(job),config.sourceId)
  assert.equal(invoke('channel.source',config,receiver).error.code,'FORBIDDEN')
  assert.equal(invoke('channel.source',{...config,sourceId:'https://example.invalid'}).error.code,'VALIDATION')
  assert.equal(invoke('channel.source',{...config,sourceId:'-2',categoryId:'liquid'}).error.code,'CHANNEL_CLOSED')
  assert.equal(invoke('test.ingest',{...post,attachments:['file:/secret']},job).error.code,'VALIDATION')
  assert.equal(invoke('test.ingest',{...post,editedAt:'2026-02-30T10:00:00Z'},job).error.code,'VALIDATION')
  const many=Array.from({length:51},(_,i)=>'Вариант '+i).join(',')
  assert.equal(invoke('test.ingest',{...post,text:'Лист · Поле\nЦвета: '+many},job).error.code,'VALIDATION')
  const d=read(push({}).draftId)
  const disabled=call('channel.source',{...before,enabled:false}).source
  assert.equal(disabled.generation,2)
  assert.equal(invoke('channel.source',before).error.code,'CONFLICT')
  assert.deepEqual(push({messageId:'11'}),{draftId:null,ignored:true})
  assert.equal(invoke('channel.apply',edit(d)).error.code,'CHANNEL_CLOSED')
  call('channel.source',{...disabled,enabled:true})
  assert.equal(push({messageId:'12',generation:1}).ignored,true)
  assert.equal(push({messageId:'12',generation:3}).ignored,false)
  assert.equal(read(d.draftId).active,false)
  assert.equal(call('channel.list').drafts.length,2)
})
test('I8 · закрытая установка не принимает даже тестовые посты',t=>{
  const {invoke,push}=setup(t,'closed')
  assert.equal(invoke('channel.source',config).error.code,'CHANNEL_CLOSED')
  assert.equal(invoke('channel.test',post).error.code,'CHANNEL_CLOSED')
  assert.equal(push({}).ignored,true)
})
test('I8 · контрольный пост, одно намерение, существующий вариант защищён от дубля',t=>{
  const {call,invoke,read,push,products}=setup(t)
  const intent=crypto.randomUUID()
  const test={sourceId:config.sourceId,generation:1,text:caption}
  const result=call('channel.test',test,owner,intent)
  assert.deepEqual(call('channel.test',test,owner,intent),result)
  const {variantId}=call('channel.apply',edit(read(result.draftId)))
  const next=read(push({}).draftId)
  assert.equal(next.rows[0].candidates[0].exact,true)
  assert.equal(invoke('channel.apply',edit(next)).error.code,'DUPLICATE')
  call('channel.apply',{...edit(next),variantId,productVersion:1})
  assert.equal(products().length,1)
  assert.equal(products()[0].version,1)
})

test('I8 · единая запись характеристик из текста и накладной, десятичная точка в размере',t=>{
  const {push,read,call,products}=setup(t)
  const tools={sourceId:'-10090002',categoryId:'tools'}
  call('channel.source',{...config,...tools})
  const tool=read(push({...tools,text:'Лист · Линия\nРазмер: 0.5\nЦвет: Синий'}).draftId)
  assert.equal(tool.rows[0].fields['attrs.size'],'0.5')
  const {variantId}=call('channel.apply',edit(tool))
  const next=read(push({...tools,messageId:'10',text:'Ручка Лист Линия [0,5] (02. Синий)'}).draftId)
  const [candidate]=next.rows[0].candidates
  assert.equal(candidate.id,variantId)
  assert.equal(candidate.exact,true)
  assert.equal(products().length,1)
})
