import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {createShop} from '../../server/core/index.mjs'
import * as goods from '../../server/goods/index.mjs'
import * as trade from '../../server/trade/index.mjs'
import * as store from '../../server/store/index.mjs'
import {headers,row,workbook} from './workbook.mjs'

const owner = {id:'owner',role:'owner',channel:'desk'}
const buyer = {id:'guest1',role:'buyer',channel:'mini'}
const seller = {id:'staff',role:'seller',channel:'desk'}
const modules = {goods,trade,store}
const item = 'Блокнот Лист Поле [A5] (01. Лён)'
const cartridge = 'Картридж с испарителем Проба Грань SERIES 3ML COREX 3.0 0.4ohm [4шт в упаковке] (3 ML)'
function file(lines,first=7) {
  return workbook(row(first,headers)+lines.map(([title,qty=1,cost=100,unit='шт'],i)=>
    row(first+i+1,['SUPPLIER-CODE',title,qty,unit,cost,(qty*cost).toFixed(2)])).join('')).toString('base64')
}
function fixture(t,mode='closed',opts={}) {
  const shop=createShop({mode,file:':memory:',modules,...opts})
  t.after(()=>shop.close())
  const send=(action,input={},key=randomUUID(),actor=owner)=>shop.invoke(actor,{action,input,key})
  const call=(...args)=>{
    const r=send(...args)
    assert.equal(r.ok,true,JSON.stringify(r.error))
    return r.data
  }
  const preview=(fileBase64,number='12',date='2026-12-23',sourceId='Канцелярия')=>
    call('receipt.preview',{fileBase64,sourceId,number,date})
  return {shop,send,call,preview,c:shop.context(owner)}
}
const ack=d=>({draftId:d.draftId,version:d.version,rows:d.rows.map(r=>({...r,confirmed:true}))})
const save=(call,p)=>call('goods.save',{product:p}).product
const priced=(call,p,price)=>call('goods.price',{id:p.id,version:p.version,price}).product
const publish=(call,p,published=true)=>call('goods.publish',{id:p.id,version:p.version,published}).product

test('Демо «Лист» повторяемо, без товаров из закрытой книги. Разделение прав и каналов', t=>{
  const {shop,call,send,c}=fixture(t,'demo')
  shop.seed()
  shop.seed()
  const {items,total}=call('goods.list',{limit:500})
  assert.ok(new Set(items.map(x=>x.seriesId)).size>=48)
  assert.equal(items.length,total)
  assert.ok(items.every(x=>x.brand==='Лист' && x.kind==='safe' && x.published && x.price>0))
  assert.ok([0,1,5].every(q=>items.some(x=>x.stock.free===q)))
  assert.equal(call('goods.list',{filter:'uncovered'}).total,56)
  assert.equal(send('goods.save',{product:items[0]},undefined,seller).error.code,'FORBIDDEN')
  assert.equal(send('receipt.list',{},undefined,seller).error.code,'FORBIDDEN')
  assert.equal(send('goods.price',{},undefined,buyer).error.code,'FORBIDDEN')
  assert.equal(send('receipt.preview',{sourceId:'local',number:'1',date:'2026-12-23',fileBase64:file([[cartridge]])}).error.code,'CHANNEL_CLOSED')
  assert.equal(goods.services.channelSafe(c),true)
  assert.equal(goods.services.channelSafe({...c,allowedCategories:['paper']}),false)
  assert.equal(send('goods.save',{product:{...items[0],price:1}}).error.code,'FORBIDDEN')
  assert.equal(send('goods.save',{product:{...items[0],published:false}}).error.code,'FORBIDDEN')
  for (const [key,v] of [['variantCover','../other'],['seriesCover','https://invalid.example'],['label','<script>']]) {
    assert.equal(send('goods.save',{product:{...items[0],[key]:v}}).error.code,'VALIDATION')
  }
})

test('Условия приёмки, версия, цена, общая обложка, публикация и повторный приход', t=>{
  const {shop,call,send,c,preview}=fixture(t,'demo')
  const doc=file([[item,3,75],['Блокнот Лист Поле [A6] (02. Синий)',1]])
  const d=preview(doc)
  assert.equal(d.rows[0].product.label,'A5 · Лён')
  assert.equal(JSON.stringify(d).includes('SUPPLIER-CODE'),false)
  assert.equal(goods.services.all(c).length,0)
  for (const bad of [{docQty:9},{factor:7},{lineTotal:1},{variantId:'another'}]) {
    const changed=ack(d)
    Object.assign(changed.rows[0],bad)
    assert.equal(send('receipt.accept',changed).error.code,'VALIDATION')
  }
  const key=randomUUID()
  const receipt=call('receipt.accept',ack(d),key)
  assert.deepEqual(call('receipt.accept',ack(d),key),receipt)
  assert.equal(send('receipt.accept',ack(d)).error.code,'DUPLICATE')
  const [a,b]=receipt.variantIds
  const original=goods.services.get(c,a)
  assert.equal(original.price,null)
  assert.equal(original.published,false)
  assert.equal(send('goods.publish',{id:a,version:1,published:true}).error.code,'INVALID_STATE')
  let x=save(call,{...original,seriesCover:'s',variantCover:'v'})
  assert.equal(goods.services.get(c,b).seriesCover,'s')
  assert.equal(goods.services.get(c,b).variantCover,null)
  assert.equal(send('goods.price',{id:b,version:1,price:100}).error.code,'CONFLICT')
  x=publish(call,priced(call,x,24550))
  x=publish(call,publish(call,x,false))
  assert.equal(shop.db.prepare('SELECT count(*) AS n FROM store_arrivals WHERE variant_id=?').get(a).n,1)
  const second=preview(file([['Блокнот Лист Поле [A5] (Лён)',2,140],['Блокнот Лист Поле [A5] (Лайм)']]),'13')
  assert.equal(second.rows[0].variantId,a)
  const next=call('receipt.accept',ack(second))
  assert.equal(next.variantIds[0],a)
  assert.deepEqual(goods.services.get(c,a),x)
  assert.equal(goods.services.get(c,next.variantIds[1]).seriesCover,'s')
  assert.equal(trade.services.stock(c,a).free,5)
  assert.equal(call('goods.list',{filter:'unpriced'}).total,2)
  assert.equal(call('receipt.list').items.length,2)
  assert.equal(call('receipt.get',{draftId:d.draftId}).receipt.id,receipt.receiptId)
  assert.equal(send('receipt.discard',ack(d)).error.code,'DUPLICATE')
  const stale=preview(file([[item,4]]),'14')
  priced(call,x,26700)
  assert.equal(send('receipt.accept',ack(stale)).error.code,'CONFLICT')
  assert.equal(trade.services.stock(c,a).free,5)
})

test('Профиль, фасовка и точная себестоимость. Дубль состава требует осознанного решения',t=>{
  const {preview,send,call,c}=fixture(t)
  let d=preview(file([[cartridge,2,750]]))
  assert.equal(d.rows[0].stockCost,18750)
  assert.equal(send('receipt.accept',d).error.details.reason,'factor')
  const one=call('receipt.accept',ack(d))
  const [id]=one.variantIds
  assert.equal(trade.services.stock(c,id).free,8)
  const hard=preview(file([[cartridge,1,750]]),'12','2026-12-23',' КАНЦЕЛЯРИЯ ')
  assert.ok(hard.duplicates[0].exact)
  assert.equal(send('receipt.accept',{...ack(hard),confirmDuplicate:true,reason:'Повтор'}).error.code,'DUPLICATE')
  const again=preview(file([[cartridge,2,720]]),'13','2026-12-24')
  assert.ok(again.duplicates[0].same && !again.duplicates[0].exact)
  assert.equal(send('receipt.accept',ack(again)).error.code,'DUPLICATE')
  assert.equal(send('receipt.accept',{...ack(again),confirmDuplicate:true}).error.code,'VALIDATION')
  call('receipt.accept',{...ack(again),confirmDuplicate:true,reason:'Другой документ'})
  assert.equal(trade.services.stock(c,id).free,16)
  d=preview(file([[cartridge.replace('4шт','3шт'),1,100]],6),'14')
  assert.ok(d.profileChanged && d.rows[0].changedPack)
  assert.equal(d.rows[0].stockCost,3333)
  assert.equal(d.rows[0].remainder,1)
  assert.equal(send('receipt.accept',ack(d)).error.details.field,'profile')
  call('receipt.accept',{...ack(d),confirmProfile:true})
  assert.equal(trade.services.stock(c,id).free,19)
  assert.equal(goods.services.all(c).length,1)
})

test('Правка, неоднозначность, явный выбор и псевдоним поставщика',t=>{
  const {preview,send,call,c}=fixture(t)
  const d=preview(file([['Неопознанная серия',1,210,'уп.']]))
  assert.equal(d.rows[0].section,'missing')
  assert.equal(send('receipt.accept',ack(d)).error.code,'VALIDATION')
  const product={title:'Пример',brand:'Образец',categoryId:'plate',attrs:{flavor:'Ива'},label:'Ива'}
  const first=save(call,product)
  const second=save(call,product)
  const r=call('receipt.revise',{...ack(d),edits:[{row:8,product,factor:2}]})
  assert.equal(r.rows[0].section,'possible')
  assert.equal(r.rows[0].candidates.length,2)
  assert.equal(send('receipt.accept',ack(r)).error.code,'VALIDATION')
  assert.equal(send('receipt.accept',ack(d)).error.code,'CONFLICT')
  const selected=call('receipt.revise',{...ack(r),edits:[{row:8,variantId:second.id,variantVersion:second.version}]})
  const receipt=call('receipt.accept',ack(selected))
  assert.deepEqual(receipt.variantIds,[second.id])
  assert.equal(trade.services.stock(c,first.id).physical,0)
  const repeat=preview(file([['Неопознанная серия',3,145,'уп.']]),'13')
  assert.equal(repeat.rows[0].variantId,second.id)
  assert.equal(repeat.rows[0].factor,2)
  call('receipt.accept',ack(repeat))
  assert.equal(trade.services.stock(c,second.id).physical,8)
  const other=preview(file([['Неопознанная серия',1]]),'14','2026-12-24','Другой')
  assert.equal(other.rows[0].variantId,null)
  call('receipt.discard',ack(other))
  assert.equal(send('receipt.accept',ack(other)).error.code,'CONFLICT')
})

test('Уточнённое написание серии у поставщика и новый цвет наследуют выбранную обложку',t=>{
  const {call,c,preview}=fixture(t)
  const custom=save(call,{categoryId:'paper',title:'Поле',brand:'Лист',label:'A5 · Лён',
    attrs:{format:'A5',color:'Лён'},seriesCover:'summer'})
  const doc=preview(file([['Блокнот Лист Поля [A5] (Лён)']]),'АБ-09')
  assert.equal(doc.number,'АБ-09')
  assert.equal(doc.sourceId,'Канцелярия')
  const linked=call('receipt.revise',{...ack(doc),edits:[{row:8,variantId:custom.id,variantVersion:custom.version}]})
  call('receipt.accept',ack(linked))
  const next=preview(file([['Блокнот Лист Поля [A5] (Синий)']]),'АБ-10')
  const [id]=call('receipt.accept',ack(next)).variantIds
  const added=goods.services.get(c,id)
  assert.equal(added.seriesId,custom.seriesId)
  assert.equal(added.seriesCover,'summer')
  assert.equal(added.title,'Поле')
  assert.equal(added.label,'A5 · Синий')
  const renamed=save(call,{...added,title:'Поле летом'})
  const match=call('goods.list',{id,limit:1})
  assert.equal(match.total,1)
  assert.equal(match.items[0].title,renamed.title)
  call('stock.adjust',{variantId:id,receiptId:call('receipt.get',{draftId:next.draftId}).receipt.id,
    action:'count',qty:0,reason:'Контрольный пересчёт'})
  assert.equal(trade.services.stock(c,id).physical,0)
})

test('Два черновика · обновление сверяет множитель, ручную поправку и фактический остаток',t=>{
  const {preview,call,send,c}=fixture(t)
  const revise=(d,edits=[])=>call('receipt.revise',{draftId:d.draftId,version:d.version,edits})
  const a=preview(file([[item,2]]))
  const b=preview(file([[item,3]]),'13')
  const manual=revise(preview(file([[item,4]]),'14'),[{row:8,factor:5}])
  const [id]=call('receipt.accept',ack(revise(a,[{row:8,factor:4}]))).variantIds
  assert.equal(send('receipt.accept',ack(b)).error.code,'CONFLICT')
  const updated=revise(b)
  assert.equal(updated.rows[0].factor,4)
  assert.equal(updated.rows[0].needsFactor,true)
  assert.equal(updated.totals.stockQty,12)
  assert.equal(send('receipt.accept',updated).error.details.reason,'factor')
  assert.equal(revise(manual).rows[0].factor,5)
  const next=preview(file([[item,5]]),'15')
  call('receipt.accept',ack(updated))
  assert.equal(send('receipt.accept',ack(next)).error.code,'CONFLICT')
  const refreshed=revise(next)
  assert.equal(refreshed.rows[0].physical,20)
  call('receipt.accept',ack(refreshed))
  assert.equal(trade.services.stock(c,id).physical,40)
})

test('Повторяющиеся строки одного варианта показывают последовательный приход',t=>{
  const {preview,call,c}=fixture(t)
  for (const [n,qty,physical] of [['1',2,0],['2',4,5]]) {
    const draft=preview(file([[item,qty],[item,3]]),n)
    assert.deepEqual(draft.rows.map(r=>r.physical),[physical,physical+qty])
    const {variantIds:[a,b]}=call('receipt.accept',ack(draft))
    assert.equal(a,b)
    assert.equal(trade.services.stock(c,a).physical,physical+qty+3)
    assert.deepEqual(call('receipt.get',{draftId:draft.draftId}).rows.map(r=>r.physical),[physical,physical+qty])
  }
})

test('Служебная нумерация и разделение строки не обходят проверку повторов',t=>{
  const {preview,call,send}=fixture(t)
  const first=preview(file([[item,3]]))
  const revised=call('receipt.revise',{...ack(first),edits:[{row:8,factor:4}]})
  const [id]=call('receipt.accept',ack(revised)).variantIds
  for (const prefix of ['№ 01.','№1.','01','2)','']) {
    const next=preview(file([[item.replace('01.',prefix),3]]),'13')
    assert.equal(next.rows[0].variantId,id)
    assert.equal(next.rows[0].factor,4)
    assert.equal(next.duplicates[0].same,true)
    assert.equal(send('receipt.accept',ack(next)).error.code,'DUPLICATE')
  }
  const split=preview(file([[item,1],[item,2]]),'14')
  assert.equal(send('receipt.accept',ack(split)).error.code,'DUPLICATE')
})

test('Редактирование варианта не переносит его в другую категорию и не скрывает смену цвета от приёмки',t=>{
  const {preview,call,send,c}=fixture(t)
  const [id]=call('receipt.accept',ack(preview(file([[item]])))).variantIds
  const tool=save(call,{categoryId:'tools',title:'Штрих',attrs:{color:'Синий'}})
  for (const seriesId of [null,tool.seriesId]) {
    const product={id,version:1,seriesId,categoryId:'tools',title:'Линия',attrs:{size:'0,5'}}
    assert.equal(send('goods.save',{product}).error.code,'FORBIDDEN')
  }
  const revised=save(call,{id,version:1,label:'A4 · Красный',attrs:{format:'A4',color:'Красный'}})
  const next=preview(file([[item,2]]),'13')
  assert.equal(next.rows[0].section,'possible')
  assert.equal(next.rows[0].variantId,null)
  assert.equal(send('receipt.accept',ack(next)).error.code,'VALIDATION')
  const linked=call('receipt.revise',{...ack(next),edits:[{row:8,variantId:id,variantVersion:revised.version}]})
  call('receipt.accept',ack(linked))
  assert.equal(trade.services.stock(c,id).physical,3)
  assert.equal(preview(file([[item.replace('01.','№ 7.'),3]]),'14').rows[0].section,'known')
})

test('Ошибка на последней строке откатывает все изменения',t=>{
  const {preview,send,c}=fixture(t)
  const d=preview(file([[item],['Блокнот Лист Сад [A5] (Лён)']]))
  c.db.exec("CREATE TRIGGER fail_last BEFORE INSERT ON goods_lines WHEN NEW.row=9 BEGIN SELECT RAISE(ABORT, 'last'); END;")
  assert.equal(send('receipt.accept',ack(d)).ok,false)
  for (const name of ['goods_variants','goods_series','goods_lines','goods_receipts','goods_aliases','trade_movements']) {
    assert.equal(c.db.prepare('SELECT COUNT(*) AS n FROM '+name).get().n,0)
  }
})

function equivalent() {
  const names=['Первая','Вторая','Третья','Третья','Четвёртая','Четвёртая','Пятая','Пятая','Проба Extreme','Проба Extreme','Проба Extreme','Проба V2','Проба V2']
  const qty=[1,2,2,2,2,2,2,2,2,1,2,1,1]
  const price=Array(13).fill(250)
  return file([...names.map((n,i)=>['Жидкость '+n+' [30ML 20MG '+(n.endsWith('Extreme')?'EXTRA HARD':'HARD')+'] (01. Пример '+i+')',qty[i],price[i]]),
    ['Пластинки Партия [60 portions] (Образец)',2,150],[cartridge,2,750],
    [cartridge.replace('0.4ohm','0.6ohm'),1,750],['Устройство Пример Вариант 3 (Зелёный)',1,2150]])
}

function checkBook(t,book) {
  const {preview,send,call,c}=fixture(t)
  const d=preview(book)
  const same=preview(book)
  assert.deepEqual(d.totals,{rowCount:17,docQty:28,stockQty:37,amount:1020000})
  assert.equal(c.config.currency,null)
  assert.equal(goods.services.channelSafe(c),false)
  assert.equal(send('session.get',{},undefined,buyer).error.code,'CHANNEL_CLOSED')
  assert.equal(send('receipt.accept',d).error.code,'VALIDATION')
  const result=call('receipt.accept',ack(d))
  assert.equal(send('receipt.accept',ack(same)).error.code,'DUPLICATE')
  const variants=result.variantIds.map(id=>({...goods.services.get(c,id),qty:trade.services.stock(c,id).free}))
  const liquids=variants.filter(p=>p.categoryId==='liquid')
  assert.equal(liquids.length,13)
  assert.equal(new Set(liquids.map(p=>p.seriesId)).size,7)
  assert.equal(liquids.reduce((a,p)=>a+p.qty,0),22)
  assert.ok(liquids.every(p=>p.attrs.strength==='20MG' && p.attrs.volume==='30ML' && !/^01/u.test(p.label)))
  assert.deepEqual(liquids.filter(p=>p.title.endsWith('Extreme')).map(p=>p.qty),[2,1,2])
  assert.equal(liquids.filter(p=>p.title.endsWith('V2')).length,2)
  assert.equal(variants.find(p=>p.categoryId==='plate').qty,2)
  assert.deepEqual(variants.filter(p=>p.categoryId==='cartridge').map(p=>[p.attrs.resistance,p.qty]),[['0,4',8],['0,6',4]])
  assert.deepEqual(d.rows.filter(r=>r.factor===4).map(r=>r.stockCost),[18750,18750])
  assert.equal(variants.reduce((sum,x)=>sum+x.qty,0),37)
  assert.equal(c.db.prepare('SELECT count(*) n FROM trade_movements').get().n,17)
  const original=variants.find(p=>p.attrs.resistance==='0,4')
  const changed=priced(call,save(call,{...original,seriesCover:'family',variantCover:'single'}),30500)
  const next=preview(book,'Повтор-2','2026-12-24')
  assert.ok(next.rows.every(r=>r.section==='known'))
  assert.equal(send('receipt.accept',ack(next)).error.code,'DUPLICATE')
  const again=call('receipt.accept',{...ack(next),confirmDuplicate:true,reason:'Подтверждена отдельная партия'})
  assert.deepEqual(again.variantIds,result.variantIds)
  assert.equal(trade.services.stock(c,original.id).physical,16)
  assert.deepEqual(goods.services.get(c,original.id),changed)
}
test('I7. Синтетический эквивалент в closed',t=>checkBook(t,equivalent()))
test('I7. Полная приёмка SHOP_INVOICE_PATH в closed',{skip:!process.env.SHOP_INVOICE_PATH},t=>
  checkBook(t,readFileSync(process.env.SHOP_INVOICE_PATH,'base64')))
