import { randomUUID } from 'node:crypto'
import { actions as auth, persistSession } from './auth.mjs'
import { actions as settings } from './settings.mjs'
import { dictionary, liquidPilot, names, project, render, storedConfig } from './config.mjs'
import { digest, migrate, transaction } from './db.mjs'
import { Failure, fail, resolveActor, visible, canDisplay, writeAudit } from './access.mjs'
import { workAfter } from './time.mjs'
import { shopKey } from './fulfillment.mjs'

const requiredServices={
  goods:['get','all','channelSafe','ingest'],
  trade:['stock','receive','own','eventCurrent','sales'],
  store:['arrive','eventCurrent'],
  telegram:['enqueue']
}
const telegram = ch=>ch==='mini'||ch==='bot'
const object = x=>x!==null && typeof x==='object'&&!Array.isArray(x)
const resultScope=(actor,key)=>[actor.id,actor.channel,digest(key)]
function previousResult(db,scope) {
  return db.prepare('SELECT signature,result FROM core_results WHERE actorId=? AND channel=? AND key=?').get(...scope)
}
function canonical(x,depth=0) {
  if (depth>40) fail('VALIDATION',{field:'input',reason:'depth'})
  if (Array.isArray(x)) return '['+x.map(v=>canonical(v,depth+1)).join(',')+']'
  if (!object(x)) return JSON.stringify(x)
  return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k],depth+1)).join(',')+'}'
}
function checkOrderAccess(c,value) {
  if (value===null || typeof value!=='object') return
  if (Object.hasOwn(value,'variantId')&&!c.visible(c.s.goods.get(c,value.variantId))) fail('NOT_FOUND')
  for (const item of Object.values(value)) checkOrderAccess(c,item)
}
function privateResultField(key,value) {
  if (/^(contact|recipient|phone|codeValue|internalNote|claimReason|cancelReason|password|token|csrf|secret|fileBase64)$/i.test(key)) return
  if (key==='pending' && object(value)) return // proposed recipient
  return value
}
function replay(c,row,signature,action) {
  if (row.signature!==signature || !row.result) fail('KEY_REUSED')
  const result=JSON.parse(row.result)
  if (action.startsWith('settings.')) storedConfig(result.draft??result.published,c.registry)
  if (c.can('buyer')&&c.s.goods?.get) {
    checkOrderAccess(c,result.order)
    checkOrderAccess(c,result.orders)
  }
  return result
}
function policyFor(mode,pilot,cloud) {
  if (mode==='demo') return {categories:['paper','tools']}
  if (mode==='closed'||mode==='local') return {categories:[]}
  if (mode!=='pilot'||typeof pilot?.market!=='string'||!/^[A-Z]{2}$/.test(pilot.market)||
      !Intl.supportedValuesOf('currency').includes(pilot.currency)||
      !Number.isSafeInteger(pilot.termsVersion)||pilot.termsVersion<1||pilot.https!==true) throw Error('Нет явного допуска пилота')
  const permitted=!cloud && liquidPilot(mode,pilot) ? ['liquid'] : ['paper','tools']
  if (pilot.telegram===true&&(!Array.isArray(pilot.categories)||!pilot.categories.length||
      !pilot.categories.every(x=>permitted.includes(x))))
    throw Error('Проверьте категории пилота')
  const categories=pilot.telegram===true ? [...new Set(pilot.categories)].sort() : []
  return {categories,market:pilot.market,currency:pilot.currency,termsVersion:pilot.termsVersion}
}
const session = {access:'public',run(c) {
  if (c.session?.raw) persistSession(c.db,c.actor.channel,c.now,c.session)
  return {actor:c.actor,installId:c.installId,mode:c.mode,config:project(c),
    ...(!telegram(c.actor.channel)?{csrf:c.session?.csrf??null}:{})}
}}
export function openShop({file,mode='closed',now=Date.now,ownerPassword,modules,pilot,cloud,localRegistry,fulfillmentKey},openDatabase,defaultModules) {
  const policy=policyFor(mode,pilot,cloud)
  const partial=modules!==undefined
  const local=mode==='local'
  if (local && (cloud || pilot || partial || !localRegistry)) throw Error('Используйте отдельный локальный запуск.')
  modules??=defaultModules()
  const registry=local?localRegistry:dictionary()
  const actions=new Map([['session.get',session],['metrics.get',{access:'settings',run:()=>shop.metrics?.read()??{}}]])
  const ordered={},s=Object.create(null)
  function register(mod) {
    for (const [name,def] of Object.entries(mod.actions)) {
      if (actions.has(name)||typeof def.run!=='function'||!def.access||Object.hasOwn(Object.prototype,name))
        throw Error('Ошибка регистрации '+name)
      actions.set(name,def)
    }
  }
  register({actions:auth})
  register({actions:settings})
  for (const name of names) {
    const mod=modules[name]
    if (!mod&&partial) continue
    if (!partial && requiredServices[name].some(key=>typeof mod.services?.[key]!=='function'))
      throw Error('Не все обязательные сервисы доступны: '+name)
    if (!partial && !cloud && name==='goods' && typeof mod.services.seed!=='function')
      throw Error('Нет демокаталога')
    if (!partial && !cloud && name==='telegram' && [mod.handle,mod.pump].some(fn=>typeof fn!=='function'))
      throw Error('Адаптер Telegram не укомплектован')
    ordered[name]=mod
    // Retain the schema for integrity checks, but never attach an external adapter.
    if (local && name==='telegram') continue
    register(mod)
    s[name]=mod.services
  }
  if (partial&&Object.keys(modules).some(n=>!names.includes(n))) throw Error('Неизвестный модуль')
  const db=openDatabase()
  let install
  try { install=migrate(db,ordered,mode,now(),ownerPassword,registry,policy) }
  catch(e) { db.close(); throw e }
  const getFulfillmentKey=shopKey(actions.has('order.profile')?db:null,install.id,fulfillmentKey)
  function context(actor,key,session) {
    actor=resolveActor(db,actor)
    const snapshot=db.prepare('SELECT config FROM core_versions ORDER BY version DESC LIMIT 1').get()
    const config=storedConfig(JSON.parse(snapshot.config),registry)
    // Persistent pilots approve only an already published revision at startup.
    // A private in-memory adapter has no second startup and no persistent data.
    const approved=mode!=='pilot'||(config.currency===policy.currency && config.version===policy.termsVersion &&
      (file===':memory:'||install.version===config.version)&&(!cloud||cloud.termsDigest===digest(snapshot.config)))
    let checked
    const c={
      db,actor,now:now(),mode,cloud,installId:install.id,key,fulfillmentKey:getFulfillmentKey,config,s,id:randomUUID,fail,registry,session,
      approved,pilotCurrency:policy.currency,reduce:shop.metrics?.reduce()??false,allowedCategories:approved?[...policy.categories]:[],
      audit:(...args)=>writeAudit(c,...args),
      // Called inside the recovery command's BEGIN IMMEDIATE. A null result
      // seals an unused key against any delayed write, including after restart.
      recoverResult:(abandon)=>{
        const scope=resultScope(actor,key)
        const row=previousResult(db,scope)
        if (row) return JSON.parse(row.result)
        if (!abandon) return undefined
        db.prepare('INSERT INTO core_results VALUES(?,?,?,?,NULL)').run(...scope,digest('abandoned'))
        return null
      },
      can:r=>r==='public'?actor.role!=='system':actor.rights.includes(r),
      require:r=>{if(!c.can(r)) fail(actor.role==='guest'?'UNAUTHORIZED':'FORBIDDEN')},
      // Each request sees one snapshot. A standalone context has no transaction to cache against.
      channelOpen:()=>db.isTransaction && telegram(actor.channel) ? (checked??=canDisplay(c)) : canDisplay(c),
      visible:p=>visible(c,p)&&(!telegram(actor.channel)||c.channelOpen()),
      workAfter:(start,hours,terms=config)=>workAfter(terms,start,hours),
      text:(key,vars,surface=actor.channel,cfg=config)=>{
        if ((telegram(actor.channel)||(actor.role==='system'&&telegram(surface)))&&!c.channelOpen()) return ''
        return render(c,key,vars,surface,cfg)
      },
      emit:event=>{
        if (/^tg:[1-9][0-9]*$/.test(event.userId)&&s.telegram?.enqueue&&c.channelOpen()) return s.telegram.enqueue(c,event)
        return false
      }
    }
    return c
  }
  function gate(c,action,def) {
    const ch=c.actor.channel
    if (local && (telegram(ch) || /^(telegram|channel)\./.test(action))) fail('CHANNEL_CLOSED')
    if (c.can('buyer')) {
      if (mode==='closed'||!c.approved) fail('CHANNEL_CLOSED')
      if (telegram(ch)) {
        if (!c.channelOpen()) fail('CHANNEL_CLOSED')
        if (action!=='session.get' && (![].concat(def?.access).includes('buyer')||action.startsWith('auth.'))) fail('FORBIDDEN')
      }
    }
    if (!def) fail('NOT_FOUND')
    const rights=[].concat(def.access)
    if (!rights.some(c.can)) c.require(rights[0])
    if (action==='settings.publish'||action==='settings.restore'||action==='channel.apply') c.require('content')
  }
  function invoke(actor,request,session) {
    try {
      const {action,input={},key}=request??{}
      const def=actions.get(action)
      const data=transaction(db,def?.write||(action==='session.get'&&session?.raw),()=>{
        const c=context(actor,key,session)
        gate(c,action,def)
        if (!object(input)) fail('VALIDATION',{field:'input',reason:'object'})
        let signature,scope
        const sensitive=action.startsWith('auth.')||action==='team.invite'||action==='team.update'
        const remember=def.write && def.cache!==false && !c.can('internal')
        if (def.write) {
          if (typeof key!=='string'||!key.trim()||key.length>256) fail('VALIDATION',{field:'key',reason:'required'})
        }
        if (remember) {
          scope=resultScope(c.actor,key)
          signature=digest(sensitive?action:action+':'+canonical(input))
          const row=previousResult(db,scope)
          if (row) {
            shop.metrics?.retry()
            if (action.startsWith('saved.')&&!c.config.features.saved) fail('NOT_FOUND')
            return replay(c,row,signature,action)
          }
        }
        // A stale job stops new reservations only. Committed receipts remain replayable.
        if (cloud && action==='order.create' && (!cloud.tasks || cloud.usage?.(c.now)?.late!==false)) fail('UNAVAILABLE')
        const result=def.run(c,input)
        if (result?.then || result===undefined) throw Error('Ожидается синхронный результат')
        const json=JSON.stringify(result)
        if (remember) {
          const stored=sensitive?null:action.startsWith('settings.')?json:
            JSON.stringify(result,privateResultField)
          db.prepare('INSERT INTO core_results VALUES(?,?,?,?,?)').run(...scope,signature,stored)
        }
        return JSON.parse(json)
      })
      return {ok:true,data}
    } catch(e) {
      if (e instanceof Failure) return {ok:false,error:{code:e.code,details:e.details}}
      const unavailable=[5,6,10,13,14].includes(e.errcode&255)
      return {ok:false,error:{code:unavailable?'UNAVAILABLE':'INTERNAL',details:{}}}
    }
  }
  function seed() {
    if (mode!=='demo'||!s.goods?.seed) throw Error('Для демоданных нужна demo')
    transaction(db,true,()=>{
      if (db.prepare('UPDATE core_install SET seeded=1 WHERE seeded=0').run().changes)
        s.goods.seed(context({id:'system',role:'system',channel:'job'},'demo'))
    })
  }
  const shop={db,invoke,context,close:()=>db.close(),seed,mode,installId:install.id,
    isWrite:action=>!!actions.get(action)?.write,adapter:local?undefined:ordered.telegram,now}
  return shop
}
