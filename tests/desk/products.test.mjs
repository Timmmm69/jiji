import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parsePrice, inventoryView, inventoryPage, productPayload, rebaseProduct, productDraftPrefix
} from '../../public/desk/products.mjs'

const base = {
  id:'var-A1', version:3, seriesId:'ser-1', categoryId:'paper', kind:'safe', title:'Лён', brand:'Лист',
  seriesCover:null, variantCover:null, label:'Синий', attrs:{format:'A5', color:'Синий', weight:'0,4'},
  description:'Листы в точку', price:null, published:false,
  stock:{free:2, physical:11, reserved:8, isolated:1, transit:0}
}

test('Цена преобразуется в целые сотые без округления и без допуска значений вне диапазона API', () => {
  for (const [input,expected] of [['187,50',18750],[' 12 ',1200],['1.2',120],['0,01',1],['0.29',29],['900719925.47',90071992547]]) {
    assert.equal(parsePrice(input),expected)
  }
  for (const invalid of ['', '0', '-1', '0,00', '2.', '1.002', '3e3', '10 руб', '900719925.48', '1,0.1']) {
    assert.equal(parsePrice(invalid),null)
  }
})

test('Поиск по коду, цвету и числу работает на одном варианте, даже при замене ё и десятичного знака', () => {
  const variants = [base,{...base,id:'var-B', label:'Белый', attrs:{format:'A6',color:'Белый'}}]
  assert.deepEqual(inventoryView(variants,{q:'ЛЕН  var-a1  0.4  Синий'}),[base])
  assert.deepEqual(inventoryView(variants,{q:'ser-1 A6'}),[variants[1]])
  assert.deepEqual(inventoryView(variants,{q:'Синий A6'}),[])
  assert.deepEqual(inventoryView(variants,{categoryId:'tools'}),[])
})

test('Порог малого остатка берётся из свободного, задачи по обложкам группируются после поиска', () => {
  const rows = [base,
    {...base,id:'b',label:'Бежевый',price:5500,stock:{free:3}},
    {...base,id:'c',price:9900,published:true,variantCover:'own'},
    {...base,id:'d',seriesId:'ser-2',price:6000,published:true,seriesCover:'common'}]
  const ids = filter => inventoryView(rows,{filter}).map(p => p.id)
  assert.deepEqual(ids('low'),['var-A1','c','d'])
  assert.deepEqual(ids('unpriced'),['var-A1'])
  assert.deepEqual(ids('new'),['var-A1'])
  assert.deepEqual(ids('hidden'),['var-A1','b'])
  assert.deepEqual(ids('covered'),['c','d'])
  assert.equal(ids('uncovered').length,1)
  assert.deepEqual(inventoryView(rows,{filter:'uncovered',q:'Бежевый'}),[rows[1]])
})

test('goods.save получает только данные открытой формы и не затрагивает цену, остатки и публикацию', () => {
  const draft = {...base, price:49000, published:true, seriesCover:'',attrs:{format:' A5 ',color:''}}
  assert.deepEqual(productPayload(draft,'series'),{id:'var-A1',version:3,title:'Лён',brand:'Лист',seriesCover:null})
  const variant = {seriesId:'ser-1',label:'Синий',description:'Листы в точку',variantCover:null,attrs:{format:'A5'}}
  assert.deepEqual(productPayload(draft,'variant'),{...variant,id:'var-A1',version:3})
  assert.deepEqual(productPayload(draft,'add'),variant)
  const created = productPayload(draft,'create')
  assert.equal(created.categoryId,'paper')
  for (const key of ['price','published','id','kind','stock','version','seriesId']) assert.equal(key in created,false)
})

test('При переносе правок не откатываются чужие изменения цены, серии, описания и отдельных характеристик', () => {
  const local = {...base, label:'Синий в точку',attrs:{...base.attrs,format:'A4',weight:''}}
  const current = {...base,version:4,title:'Лён плюс',description:'Новый текст',price:8800,
    attrs:{format:'B6',color:'Сине-зелёный',weight:'0,4',count:'24'}}
  const merged = rebaseProduct(base,local,current,'variant')
  assert.deepEqual(merged,{...current,label:local.label,attrs:{format:'A4',color:'Сине-зелёный',weight:'',count:'24'}})
  assert.equal(current.attrs.format,'B6')
  assert.deepEqual(rebaseProduct(base,{...local,seriesCover:'new'},current,'series'),{...current,seriesCover:'new'})
})

test('Черновики разделены по сотруднику и установке, включая составные идентификаторы', () => {
  const prefix = (installId,id) => productDraftPrefix({installId,actor:{id}})
  assert.notEqual(prefix('one','actor'),prefix('two','actor'))
  assert.notEqual(prefix('one','actor'),prefix('one','other'))
  assert.notEqual(prefix('one:two','three'),prefix('one','two:three'))
})


test('Конфликт не исчезает из очереди без цены, а переход по строкам открывает следующую страницу', () => {
  const current = {...base,version:4,price:555}
  const remaining = Array.from({length:25},(_,n) => ({...base,id:String(n)}))
  const items = [current,...remaining]
  const options = {filter:'unpriced',limit:24}
  const conflict = inventoryPage(items,options,{conflict:base.id})
  assert.equal(conflict.rows[0],current)
  assert.equal(conflict.count,25)
  assert.equal(inventoryPage(items,options,{pin:true,price:base.id}).rows[0],current)
  const next = inventoryPage(items,options,{price:'24'})
  assert.deepEqual(next.rows,remaining)
  assert.equal(next.limit,48)
})
