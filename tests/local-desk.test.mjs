import test from 'node:test'
import assert from 'node:assert/strict'
import { allowed } from '../public/desk/index.mjs'
import { editorSurfaces, editorTabs, matches, sample } from '../public/desk/editor.mjs'
import { attributeText, coverPath, inventoryView, publicationBlocked } from '../public/desk/products.mjs'

test('Локальный кабинет закрывает доставку сообщений и оставляет обе рабочие поверхности', () => {
  const owner = {mode:'local',can:()=>true}
  assert.equal(allowed(owner,'inbox'),false)
  for (const section of ['home','intake','orders','register','products','team','settings','reports','audit'])
    assert.equal(allowed(owner,section),true)
  assert.equal(allowed({...owner,can:()=>false},'intake'),false)
  assert.deepEqual(editorSurfaces(owner.mode),['web','desk'])
  assert.equal(editorTabs(owner.mode).includes('bot'),false)
  for (const mode of ['demo','closed','pilot']) {
    assert.ok(allowed({...owner,mode},'inbox'))
    assert.ok(editorTabs(mode).includes('bot'))
    assert.deepEqual(editorSurfaces(mode),['web','mini','desk','bot'])
  }
})

test('Локальная проверка допуска категории для витрины и добавления в заявку', () => {
  const checked = {kind:'regulated',active:true}
  const safe = {kind:'safe',active:true}
  assert.equal(publicationBlocked('local',checked,checked),false)
  assert.equal(publicationBlocked('local',checked,{...checked,active:false}),true)
  assert.equal(publicationBlocked('local',checked,undefined),true)
  assert.equal(publicationBlocked('local',safe,checked),true)
  assert.equal(publicationBlocked('local',checked,safe),true)
  assert.equal(publicationBlocked('local',safe,safe),true)
  for (const mode of ['closed','demo','pilot']) {
    assert.equal(publicationBlocked(mode,checked,checked),true)
    assert.equal(publicationBlocked(mode,safe,safe),mode==='closed')
  }
})

test('Для каждой линейки одна карточка, поиск выбирает подходящий вариант', () => {
  const rows = [
    {id:'a',seriesId:'s',label:'Белый',attrs:{color:'Белый'},seriesCover:'2'},
    {id:'b',seriesId:'s',label:'Синий',attrs:{color:'Синий'},seriesCover:'2',variantCover:'5'},
    {id:'c',seriesId:'t',label:'Жёлтый',attrs:{color:'Жёлтый'}}
  ]
  assert.equal(inventoryView(rows,{filter:'series'}).length,2)
  assert.deepEqual(inventoryView(rows,{filter:'series',q:'белый'}),[rows[0]])
  assert.equal(coverPath('local',rows[0]),'/local-covers/2.png')
  assert.equal(coverPath('local',rows[1]),'/local-covers/5.png')
  assert.equal(coverPath('local',rows[2]),null)
  assert.equal(coverPath('local',{variantCover:'../5',seriesCover:'2'}),'/local-covers/2.png')
  assert.equal(coverPath('local',{variantCover:'8'}),null)
  assert.equal(coverPath('demo',rows[0]),null)
})

test('Единицы в маркировке не дублируются, контактные подсказки не предлагаются в локальном редакторе', () => {
  assert.equal(attributeText('local','12ML','мл'),'12ML')
  assert.equal(attributeText('local','0,8','Ом'),'0,8 Ом')
  assert.equal(attributeText('local','15MG',''),'15MG')
  const registry = {
    'store.contactHint':{surfaces:['web'],text:'Контакт'},
    'store.saved':{surfaces:['web'],text:'Сохранено'}
  }
  assert.equal(matches(registry,{},{},'demo').length,2)
  assert.deepEqual(matches(registry,{},{},'local').map(([key])=>key),['store.saved'])
  for (const long of [false,true])
    assert.doesNotMatch(sample('{title} · {name}',long,'local'),/Блокнот|А5|[{}]/i)
})
