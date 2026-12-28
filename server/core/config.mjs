import { texts } from './texts.mjs'
import { templateIssue } from './validate.mjs'

import { texts as goods } from '../goods/texts.mjs'
import { texts as trade } from '../trade/texts.mjs'
import { texts as store } from '../store/texts.mjs'
import { texts as telegram } from '../telegram/texts.mjs'
import { texts as desk } from '../desk/texts.mjs'
const dictionaries={goods,trade,store,telegram,desk}
export const names = ['goods','trade','store','telegram']
export function dictionary() {
  const registry = Object.assign(Object.create(null),texts)
  for (const zone of [...names,'desk']) {
    for (const [key,def] of Object.entries(dictionaries[zone])) {
      if (!key.startsWith(zone+'.') || typeof def.text !== 'string' || !def.surfaces?.length)
        throw Error('Некорректный словарь '+zone+' / '+key)
      registry[key]=def
    }
  }
  return registry
}

// Adapt only persisted snapshots to the current registry. New editor input goes
// straight to validation, where an unknown key remains an error.
export function storedConfig(config,registry) {
  const texts=config.texts
  for (const surface of ['common','web','mini','desk','bot']) {
    const entries=texts[surface]??={}
    for (const key of Object.keys(entries)) {
      const def=registry[key]
      if (!def || (surface!=='common'&&!def.surfaces.includes(surface)) ||
          (entries[key]!==def.text && templateIssue(entries[key],def))) delete entries[key]
    }
  }
  // Only replace the obsolete built-in explanation. Preserve merchant wording.
  const hint='desk.order.amendHint'
  if (registry[hint] && texts.common[hint]==='Резерв изменится по всем строкам сразу. У прежних позиций сохранится цена брони.')
    texts.common[hint]=registry[hint].text
  for (const key in registry) texts.common[key]??=registry[key].text
  return config
}

function category(id,title,fields,kind='safe') {
  return {id,title,kind,active:true,fields:Object.entries(fields).map(([key,label])=>({
    id:key,title:label,type:'text',unit:({volume:'мл',resistance:'Ом'})[key]??'',
    required:false,filter:true,values:[],aliases:[]
  }))}
}
export function liquidPilot(mode,policy) {
  return mode==='pilot' && policy?.market==='MG' && policy.categories?.length===1 && policy.categories[0]==='liquid'
}
export function defaults(mode,registry,policy) {
  const local=mode==='local'
  const liquids=liquidPilot(mode,policy)
  const categories=local||liquids?[]:[
    category('paper','Блокноты',{format:'Формат',color:'Цвет'}),
    category('tools',mode==='demo'?'Для письма':'Письменные принадлежности',{color:'Цвет',size:'Размер'})
  ]
  if (mode==='closed'||local||liquids) categories.push(
    category('liquid','Жидкости',{flavor:'Вкус',volume:'Объём',strength:'Крепость',mark:'Маркировка'},liquids?'safe':'regulated'))
  if (mode==='closed'||local) categories.push(
    category('plate',local?'Никотиновые пластинки':'Пластины',{flavor:'Вкус',mark:'Маркировка'},'regulated'),
    category('cartridge','Картриджи',{compatibility:'Совместимость',version:'Версия',volume:'Объём',resistance:'Сопротивление'},'regulated'),
    category('device','Устройства',{model:'Модель',color:'Цвет'},'regulated'))
  return {version:1,name:local?'Палитра':'Лист',logo:null,locale:'ru-RU',currency:null,
    theme:local?{bg:'#f7f7f4',text:'#202421',accent:'#14594f',onAccent:'#ffffff'}:
      {bg:'#f9f7f2',text:'#202821',accent:'#235844',onAccent:'#ffffff'},
    contact:mode==='demo'?'Стойка магазина «Лист»':'',hours:'Пн–Пт с 10 до 18',timezone:'UTC',
    schedule:{days:[1,2,3,4,5],open:'10:00',close:'18:00',closed:[],remindHours:4,expireHours:8},
    features:{saved:true,alternatives:true,analytics:false},categories,
    pages:(local?[
      ['help','Помощь','Выберите вариант и количество. Цены тестовые. Заявка сохранится только на этом компьютере.'],
      ['reserve','Бронирование','После отправки тестовой заявки доступный остаток уменьшится. Срок брони указан в заявке.'],
      ['delivery','Получение','Выдачу можно проверить в кабинете продавца. Она меняет только локальный остаток.'],
      ['cancel','Отмена','До согласования отмените бронь в заявках. После согласования отмена доступна в кабинете продавца.'],
      ['returns','Возврат','Возврат и проверка состояния товара доступны в кабинете продавца.'],
      ['privacy','Конфиденциальность','Используйте только вымышленные данные. Заявки хранятся на этом компьютере.'],
      ['seller','Продавец','Локальная проверка магазина. Реальные продажи отключены.']
    ]:[
      ['help','Помощь','Выберите вариант и количество. Проверьте состав заявки в корзине.'],
      ['reserve','Бронирование','Бронь начнётся после отправки заявки. Срок указан в заявке. Свяжитесь с продавцом для согласования.'],
      ['delivery','Получение','Место и время передачи согласуйте с продавцом. Онлайн-оплаты нет.'],
      ['cancel','Отмена','До согласования отменить бронь можно в заявках. Позже обратитесь к продавцу.'],
      ['returns','Возврат','Для обсуждения возврата сообщите продавцу номер заявки.'],
      ['privacy','Конфиденциальность','Для демонстрации указывайте только вымышленные данные. Контакт в заявке видит сотрудник, который её обрабатывает.'],
      ['seller','Продавец','Локальная установка для проверки. Реальные продажи отключены.']
    ]).map(([id,title,body])=>({id,title,body})),
    texts:{common:Object.fromEntries(Object.entries(registry).map(([k,d])=>[k,d.text])),web:{},mini:{},desk:{},bot:{}}
  }
}

const signInKeys=new Set(['workspace','login','password','signIn','accept','inviteCode','setPassword',
  'signedOut','passwordHint','loading','retry','close','unknown','offline','validation.invalid'].map(k=>'desk.'+k))
export function project(c) {
  const {config,actor,registry}=c
  const surface=actor.channel
  const output=structuredClone(config)
  const desk=surface==='desk'
  if (actor.role==='guest'||c.mode==='local') delete output.fulfillment
  if (c.reduce) output.features.analytics=false
  if (!desk || !c.can('content')) {
    const kind=c.mode==='local'?'regulated':'safe'
    output.categories=desk && c.can('desk') ? output.categories : output.categories.filter(x=>x.active&&x.kind===kind&&
      (surface==='web'||c.allowedCategories.includes(x.id)))
    for (const key of Object.keys(output.texts.common)) {
      if (!registry[key]?.surfaces.includes(surface)||
        (actor.role==='guest'&&!key.startsWith('core.')&&!signInKeys.has(key))) delete output.texts.common[key]
    }
    for (const key of Object.keys(output.texts[surface]))
      if (!Object.hasOwn(output.texts.common,key)) delete output.texts[surface][key]
    for (const name of Object.keys(output.texts))
      if (name!=='common'&&name!==surface) output.texts[name]={}
    if (desk&&!c.can('desk')) {
      output.categories=[]; output.pages=[]; output.contact=''; output.hours=''
    }
  }
  if (output.fulfillment && (!desk||!c.can('settings'))) {
    const allowed=new Set(output.categories.map(cat=>cat.id))
    output.fulfillment.methods=output.fulfillment.methods.filter(m=>{
      if (!m.enabled) return false
      if (!m.categories.length) return true
      m.categories=m.categories.filter(id=>allowed.has(id))
      return m.categories.length>0
    })
  }
  return output
}

export function render(c,key,vars={},surface=c.actor.channel,config=c.config) {
  const def=c.registry[key]
  if (!def || !def.surfaces.includes(surface)) return ''
  const template=config.texts[surface]?.[key]??config.texts.common[key]??def.text
  return template.replace(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g,(_,k)=>String(Object.hasOwn(vars,k)?vars[k]??'':''))
}
