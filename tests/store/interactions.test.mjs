import test from 'node:test'
import assert from 'node:assert/strict'
import { priceQuery } from '../../public/store/normalize.mjs'
import { filterMemory,seriesCount } from '../../public/store/filters.mjs'
import { safePhoto } from '../../public/store/gallery.mjs'
import { swipeDirection } from '../../public/store/interaction.mjs'
import { codeLabel,shareAddress } from '../../public/store/item.mjs'
import { isRoute,openRoute,bindTelegram } from '../../public/mini/launch.mjs'

test('Сумма с валютой превращается в фильтр за единицу, номер модели и чужая валюта остаются текстом',()=>{
  assert.deepEqual(priceQuery({q:'Красный A4 от 10,5 ₽ до 12 RUB'},'RUB'),{q:'Красный A4',min:1050,max:1200})
  for(const q of ['От 10', 'до 2026 года', 'А5 0,5 мм','от 10 BYN','до 100 ₽/час','до 10000 RUBY']) {
    assert.deepEqual(priceQuery({q},'RUB'),{q})
  }
  assert.deepEqual(priceQuery({q:'до 50 byn'},'BYN'),{max:5000,q:undefined})
  assert.deepEqual([1,2,15,21,111].map(seriesCount),['Показать 1 серию','Показать 2 серии','Показать 15 серий','Показать 21 серию','Показать 111 серий'])
})

test('Запоминание только с согласия и в пределах магазина и пользователя',t=>{
  const storage=new Map()
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)
  }})
  t.after(()=>{if(descriptor)Object.defineProperty(globalThis,'localStorage',descriptor);else delete globalThis.localStorage})
  const first=filterMemory('shop:user:mini')
  assert.equal(first.enabled,false)
  assert.equal(first.read(),undefined)
  const filters={q:'Лён',brands:['а','б'],inStock:false,max:49000,attrs:{size:['А5']}}
  first.set(true,filters)
  assert.equal(first.enabled,true)
  assert.deepEqual(filterMemory('shop:user:mini').read(),filters)
  assert.equal(filterMemory('shop:other:mini').read(),undefined)
  assert.equal(filterMemory('other:user:mini').read(),undefined)
  first.set(false)
  assert.equal(first.read(),undefined)
  assert.equal(storage.size,0)
})

test('Галерея принимает только JPEG из магазина, различает свайп и вертикальную прокрутку',()=>{
  assert.equal(safePhoto('data:image/jpeg;base64,/9j/AAAA'),true)
  for(const src of ['https://example.test/photo.jpg','javascript:alert(1)','data:image/svg+xml;base64,AAAA','data:image/jpeg;base64,bad',null]){
    assert.equal(safePhoto(src),false)
  }
  assert.equal(swipeDirection(-46,5),1)
  assert.equal(swipeDirection(46,44),0)
  assert.equal(swipeDirection(46,0,true),0)
  assert.equal(swipeDirection(65,0,true),-1)
})

test('Точная ссылка, короткий код и отдельный артикул исключают параметры авторизации',()=>{
  const v={seriesId:'s',id:'12345678-1234-1234-1234-123456789abc'}
  assert.equal(codeLabel({variantCode:v.id}),'Код варианта 12345678…')
  assert.equal(codeLabel({sku:'FULL-LONG-ARTICLE-999'}),'Артикул FULL-LONG-ARTICLE-999')
  const location=new URL('https://example.test/mini/?auth=secret#/catalog')
  const route='#/item/s/'+v.id
  assert.equal(shareAddress(v,undefined,location),'https://example.test/mini/'+route)
  const tg=new URL(shareAddress(v,'test_shop_bot',location))
  const win={location:new URL('https://example.test/mini/'),history:{replaceState(){}}}
  assert.equal(openRoute(win,{initDataUnsafe:{start_param:tg.searchParams.get('startapp')}}),route)
  assert.equal(isRoute('#/invite/'+'b'.repeat(32)),true)
  assert.equal(isRoute('#/invite/'+'b'.repeat(32)+'/extra'),false)
  assert.equal(openRoute(win,{initDataUnsafe:{start_param:btoa('#/saved').replace(/=+$/,'')}}),'#/saved')
  assert.equal(win.__jijiArrivals,true)
})

test('Telegram включает защиту один раз при правке и восстанавливает жесты при выходе',()=>{
  const calls=[]
  const win=Object.assign(new EventTarget(),{document:{documentElement:{style:{setProperty(){}}}}})
  const bridge={
    isVersionAtLeast:()=>true, expand:()=>calls.push('expand'),
    enableClosingConfirmation:()=>calls.push('confirm'),disableClosingConfirmation:()=>calls.push('clear'),
    disableVerticalSwipes:()=>calls.push('lock'),enableVerticalSwipes:()=>calls.push('unlock'),
    setBottomBarColor:color=>calls.push(color)
  }
  const stop=bindTelegram(win,bridge,{bg:'#ffffff',surface:'#eeff00'})
  const edit=()=>win.dispatchEvent(new CustomEvent('shop:controls',{detail:{dirty:true,swipe:true}}))
  edit();edit();stop();edit()
  assert.deepEqual(calls,['expand','#eeff00','confirm','lock','clear','unlock'])
})
