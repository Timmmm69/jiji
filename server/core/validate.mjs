import { preset, kinds, personal, shipping, cityKey } from '../../public/store/methods.mjs'
import { validFulfillmentKey } from './fulfillment.mjs'
import { isDeepStrictEqual as equal } from 'node:util'

const pages = ['help', 'reserve', 'delivery', 'cancel', 'returns', 'privacy', 'seller']
const surfaces = ['common', 'web', 'mini', 'desk', 'bot']
const currencies = new Set(Intl.supportedValuesOf('currency'))
const keyPattern = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const unsafe = /[<>\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|(?:javascript|vbscript|data|file|https?|tg|mailto)\s*:|\/\/|(?:^|\s)on[a-z]+\s*=|@import\b|\{[^{}]*:[^{}]*\}|\b(?:url|expression|eval|alert|import)\s*\(/iu
const domain = /(?:^|[^\p{L}\d@._-])(?:[\p{L}\d-]{1,63}\.)+(?:[a-z]{2,63}|рф|xn--[a-z\d-]+)(?![\p{L}\d-])/iu

function invalid(c, field, reason = 'invalid', details = {}) {
  c.fail('VALIDATION', { field, reason, ...details })
}

function record(c, value, path, keys, optional=[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(c, path, 'object')
  if (!keys) return
  for (const key of Object.keys(value)) if (!keys.includes(key)&&!optional.includes(key)) invalid(c, path, 'unknown_field')
  for (const key of keys) if (!Object.hasOwn(value, key)) invalid(c, path + '.' + key, 'required')
}

function list(c, value, path, max, min = 0) {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid(c, path, 'length')
}

function unique(c, ids, id, path) {
  const key = String(id).trim().normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ')
  if (ids.has(key)) invalid(c, path, 'duplicate')
  ids.add(key)
}

export function plain(c, text, path, max, optional = false) {
  if (typeof text !== 'string' || text.length > max) invalid(c, path, 'length')
  if (!(optional && text === '') && !/[^\s\p{Cf}]/u.test(text)) invalid(c, path, 'required')
  const normalized = text.normalize('NFKC').replace(/\p{Cf}/gu, '')
  if (unsafe.test(normalized) || domain.test(normalized)) invalid(c, path, 'unsafe')
  return text.trim()
}

function identifier(c, value, path) {
  if (typeof value !== 'string' || !keyPattern.test(value) || value in Object.prototype || value === 'prototype')
    invalid(c, path, 'identifier')
}

// Relative luminance in linear sRGB. Both foregrounds are used for normal-size labels.
function luminance(hex) {
  const [r, g, b] = hex.slice(1).match(/../g).map(part => {
    const value = parseInt(part, 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function validateTheme(c, theme) {
  record(c, theme, 'theme', ['bg', 'text', 'accent', 'onAccent'], ['action'])
  for (const [key, color] of Object.entries(theme)) {
    if (typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color)) invalid(c, 'theme.' + key, 'color')
  }
  for (const [fg, bg] of [['text', 'bg'], ['onAccent', 'accent'], ...(theme.action?[['onAccent','action']]:[])]) {
    const a = luminance(theme[fg]), b = luminance(theme[bg])
    if ((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < 4.5) invalid(c, 'theme.' + fg, 'contrast')
  }
}

function calendarDate(date) {
  return typeof date==='string'&&/^\d{4}-\d\d-\d\d$/.test(date)&&
    Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date
}

function validateSchedule(c, s, zone) {
  if (typeof zone !== 'string' || !/^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/.test(zone)) invalid(c, 'timezone')
  try { new Intl.DateTimeFormat('ru-RU', { timeZone: zone }) } catch { invalid(c, 'timezone') }
  record(c, s, 'schedule', ['days', 'open', 'close', 'closed', 'remindHours', 'expireHours'], ['exceptions'])
  list(c, s.days, 'schedule.days', 7, 1)
  const days = new Set()
  for (const day of s.days) {
    if (!Number.isInteger(day) || day < 1 || day > 7) invalid(c, 'schedule.days')
    unique(c, days, day, 'schedule.days')
  }
  for (const key of ['open', 'close']) {
    if (typeof s[key] !== 'string' || !timePattern.test(s[key])) invalid(c, 'schedule.' + key, 'time')
  }
  if (s.close <= s.open) invalid(c, 'schedule.close', 'range')
  list(c, s.closed, 'schedule.closed', 366)
  const dates = new Set()
  for (const date of s.closed) {
    if (!calendarDate(date)) invalid(c, 'schedule.closed', 'date')
    unique(c, dates, date, 'schedule.closed')
  }
  if (s.exceptions!==undefined) {
    const path='schedule.exceptions'
    list(c,s.exceptions,path,366)
    for (const slot of s.exceptions) {
      record(c,slot,path,['date','open','close'])
      const {date,open,close}=slot
      if (!calendarDate(date)||dates.has(date)) invalid(c,path,'date')
      if (typeof open!=='string'||typeof close!=='string'||!timePattern.test(open)||!timePattern.test(close)||
          open>=close) invalid(c,path,'range')
    }
    s.exceptions.sort((a,b)=>(a.date+a.open).localeCompare(b.date+b.open))
    for (let i=1;i<s.exceptions.length;i++) {
      const a=s.exceptions[i-1], b=s.exceptions[i]
      if (a.date===b.date && a.close>b.open) invalid(c,path,'range')
    }
  }
  for (const key of ['remindHours', 'expireHours']) {
    if (!Number.isInteger(s[key]) || s[key] < 1 || s[key] > 720) invalid(c, 'schedule.' + key, 'range')
  }
  if (s.remindHours >= s.expireHours) invalid(c, 'schedule.remindHours', 'range')
}

function validatePages(c, values) {
  list(c, values, 'pages', pages.length, pages.length)
  const ids = new Set()
  for (const page of values) {
    record(c, page, 'pages', ['id', 'title', 'body'])
    if (!pages.includes(page.id)) invalid(c, 'pages.id')
    unique(c, ids, page.id, 'pages.id')
    plain(c, page.title, 'pages.' + page.id + '.title', 120)
    plain(c, page.body, 'pages.' + page.id + '.body', 12000)
  }
}

function validateFields(c, category, path) {
  list(c, category.fields, path, 64)
  const ids = new Set(), names = new Set()
  for (const field of category.fields) {
    record(c, field, path, ['id', 'title', 'type', 'unit', 'required', 'filter', 'values', 'aliases'])
    identifier(c, field.id, path + '.id')
    unique(c, ids, field.id, path + '.id')
    const at = path + '.' + field.id
    plain(c, field.title, at + '.title', 100)
    unique(c, names, field.title, at + '.title')
    plain(c, field.unit, at + '.unit', 24, true)
    if (!['text', 'number', 'select'].includes(field.type)) invalid(c, at + '.type')
    for (const flag of ['required', 'filter']) if (typeof field[flag] !== 'boolean') invalid(c, at + '.' + flag)
    list(c, field.aliases, at + '.aliases', 100)
    for (const alias of field.aliases) {
      plain(c, alias, at + '.aliases', 100)
      unique(c, names, alias, at + '.aliases')
    }
    list(c, field.values, at + '.values', 500, field.type === 'select' ? 1 : 0)
    const values = new Set()
    for (const value of field.values) {
      plain(c, value, at + '.values', 120)
      unique(c, values, value, at + '.values')
    }
  }
}

function validateCategories(c, categories) {
  list(c, categories, 'categories', 100, 1)
  const ids = new Set(), names = new Set()
  for (const category of categories) {
    record(c, category, 'categories')
    if (!Object.hasOwn(category, 'kind')) category.kind = 'unknown'
    record(c, category, 'categories', ['id', 'title', 'kind', 'active', 'fields'])
    identifier(c, category.id, 'categories.id')
    unique(c, ids, category.id, 'categories.id')
    const path = 'categories.' + category.id
    plain(c, category.title, path + '.title', 100)
    unique(c, names, category.title, path + '.title')
    if (typeof category.active !== 'boolean') invalid(c, path + '.active')
    const current = c.config.categories.find(item => item.id === category.id)
    if (category.kind !== (current?.kind ?? 'unknown')) invalid(c, path + '.kind', 'immutable')
    validateFields(c, category, path + '.fields')
  }
  // Keep stable category IDs. Existing categories can be archived via active=false.
  for (const before of c.config.categories) {
    if (before.kind !== 'unknown' && !categories.some(item => item.id === before.id))
      invalid(c, 'categories.' + before.id, 'archive_only')
  }
}

function checkUsage(c, config) {
  const moneyChanged = c.config.currency !== null && config.currency !== c.config.currency
  const fieldsChanged = !equal(config.categories, c.config.categories)
  if (!moneyChanged && !fieldsChanged) return
  const goods = c.s.goods?.all?.(c) ?? []
  if (moneyChanged && (goods.some(item => item.price != null) ||
      (c.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='trade_movements'").get() &&
       c.db.prepare('SELECT 1 FROM trade_movements LIMIT 1').get())))
    invalid(c, 'currency', 'in_use')
  if (!fieldsChanged) return
  for (const before of c.config.categories) {
    const after = config.categories.find(item => item.id === before.id)
    const path = 'categories.' + before.id
    if (after && equal(before.fields, after.fields)) continue
    const products = goods.filter(item => item.categoryId === before.id)
    if (products.length && !after) invalid(c, path, 'in_use', { affected: products.length, count: products.length })
    if (!products.length) continue
    const keys = new Set([...before.fields, ...after.fields].map(f => f.id))
    for (const id of keys) {
      const old = before.fields.find(f => f.id === id)
      const next = after.fields.find(f => f.id === id)
      if (equal(old, next)) continue
      const changed = old && (!next || old.type !== next.type || old.unit !== next.unit)
      const affected = products.filter(item => {
        const value = item.attrs[id]
        if (!value?.trim()) return next?.required
        return changed || (next?.type === 'select' && !next.values.includes(value))
      }).length
      if (affected) invalid(c, path + '.fields.' + id, 'in_use', { affected, count: affected })
    }
  }
}

const examples = {
  number: 'Л-000123', expiresAt: '28.12.2026 18:00', agreedAt: '28.12.2026 12:00',
  total: '10 200,00', title: 'Блокнот в линейку с плотной обложкой · А5, зелёный',
  name: 'Лист', quantity: '12', qty: '12', count: '12', price: '850,00'
}

export function templateIssue(text, definition) {
  if (typeof text !== 'string' || !text.trim() || text.length > 4096) return { reason: 'length' }
  const required = definition.required ?? [], optional = definition.optional ?? []
  if (!required.length && !/[{}]/.test(text)) return
  const found = new Set()
  const rest = text.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, variable) => {
    found.add(variable)
    return ''
  })
  if (/[{}]/.test(rest)) return { reason: 'syntax' }
  for (const variable of found)
    if (!required.includes(variable) && !optional.includes(variable)) return { reason: 'unknown_variable' }
  for (const variable of required)
    if (!found.has(variable)) return { reason: 'missing_variable', variable }
}

function validateTexts(c, config) {
  const texts = config.texts
  record(c, texts, 'texts', surfaces)
  for (const surface of surfaces) {
    const path = 'texts.' + surface
    record(c, texts[surface], path)
    for (const [key, value] of Object.entries(texts[surface])) {
      if (!Object.hasOwn(c.registry, key)) invalid(c, path, 'unknown_key')
      const definition = c.registry[key]
      if (surface !== 'common' && !definition.surfaces.includes(surface)) invalid(c, path + '.' + key, 'surface')
      const field = path + '.' + key
      plain(c, value, field, 4096)
      const issue = templateIssue(value, definition)
      if (issue) invalid(c, field, issue.reason, issue)
    }
  }
  const samples = {}
  const values = c.mode === 'local' ? { ...examples, number: '0123', name: config.name,
    title: 'Пример товара · Вариант', total: '1 200,00', price: '100,00' } : examples
  for (const [key, def] of Object.entries(c.registry)) {
    if (!Object.hasOwn(texts.common, key)) texts.common[key] = def.text
    const variables = [...(def.required ?? []), ...(def.optional ?? [])]
    const vars = Object.fromEntries(variables.map(v => [v, Object.hasOwn(values, v) ? values[v] : 'Пример']))
    if (key === 'telegram.start') vars.name = config.name
    for (const surface of def.surfaces) {
      let rendered = c.text(key, vars, surface, config)
      // The bot uses the built-in greeting if the actual shop name overflows the message.
      if (key === 'telegram.start' && rendered.length > 4096)
        rendered = c.text(key, vars, surface, { texts: { common: {} } })
      plain(c, rendered, 'texts.' + surface + '.' + key, 4096)
      samples[surface + ':' + key] = rendered
      samples[key] ??= rendered
    }
  }
  return samples
}

export function validate(c, input) {
  record(c, input, 'config', ['version', 'name', 'logo', 'locale', 'currency', 'theme', 'contact',
    'hours', 'timezone', 'schedule', 'features', 'pages', 'categories', 'texts'], ['fulfillment'])
  const config = structuredClone(input)
  if (config.version !== c.config.version) c.fail('CONFLICT', { version: c.config.version })
  plain(c, config.name, 'name', 100)
  if (config.logo !== null) identifier(c, config.logo, 'logo')
  if (config.locale !== 'ru-RU') invalid(c, 'locale')
  if (c.mode === 'local' && config.currency !== null) invalid(c, 'currency', 'immutable')
  if (config.currency !== null && !currencies.has(config.currency)) invalid(c, 'currency')
  if (c.pilotCurrency && config.currency !== null && config.currency !== c.pilotCurrency)
    invalid(c, 'currency', 'immutable')
  plain(c, config.contact, 'contact', 500, true)
  plain(c, config.hours, 'hours', 500, true)
  validateTheme(c, config.theme)
  validateSchedule(c, config.schedule, config.timezone)
  record(c, config.features, 'features', ['saved', 'alternatives', 'analytics'])
  for (const [key, value] of Object.entries(config.features))
    if (typeof value !== 'boolean') invalid(c, 'features.' + key)
  validatePages(c, config.pages)
  validateCategories(c, config.categories)
  if (config.fulfillment!==undefined) validateFulfillment(c,config)
  const samples = validateTexts(c, config)
  checkUsage(c, config)
  return { config, samples }
}

export function validateFulfillment(c,config,publish=false) {
  const f=config.fulfillment
  if (c.mode==='local') invalid(c,'fulfillment','immutable')
  record(c,f,'fulfillment',['seller','support','bot','paused','methods'])
  plain(c,f.seller,'fulfillment.seller',500,!publish)
  for (const key of ['support','bot']) {
    const v=f[key]
    if (typeof v!=='string'||(v&&!/^[a-z][a-z\d_]{4,31}$/i.test(v))||(key==='bot'&&v&&!/bot$/i.test(v)))
      invalid(c,'fulfillment.'+key)
  }
  if (typeof f.paused!=='boolean') invalid(c,'fulfillment.paused')
  list(c,f.methods,'fulfillment.methods',40)
  const ids=new Set(), names=new Set()
  for (const [index,m] of f.methods.entries()) {
    const path='fulfillment.methods.'+(typeof m?.id==='string'?m.id:index)
    record(c,m,path,Object.keys(preset('chat','id')))
    identifier(c,m.id,path)
    unique(c,ids,m.id,path)
    identifier(c,m.carrier,path+'.carrier')
    if (typeof m.kind!=='string'||!Object.hasOwn(kinds,m.kind)) invalid(c,path+'.kind')
    for (const key of ['enabled','code','partial','appointment'])
      if (typeof m[key]!=='boolean') invalid(c,path+'.'+key)
    const live=publish&&m.enabled
    plain(c,m.name,path+'.name',80,!live)
    if (live) unique(c,names,m.name,path+'.name')
    for (const k of ['eta','terms','hours','address']) {
      const point=k==='hours'||k==='address'
      plain(c,m[k],path+'.'+k,k==='terms'?1500:300,!live||(point&&m.kind!=='pickup'))
      if (point&&m.kind!=='pickup'&&m[k]) invalid(c,path+'.'+k)
    }
    for (const k of ['cities','categories']) {
      list(c,m[k],path+'.'+k,100)
      const seen=new Set()
      for (const v of m[k]) {
        plain(c,v,path+'.'+k,80)
        unique(c,seen,k==='cities'?cityKey(v):v,path+'.'+k)
        if (k==='categories'&&!config.categories.some(cat=>cat.id===v&&cat.kind==='safe')) invalid(c,path+'.categories')
      }
    }
    if (!['seller','carrier'].includes(m.payer)) invalid(c,path+'.payer')
    for (const k of ['min','fee','freeFrom','quoteHours','holdHours']) {
      if (k==='fee'&&m.fee===null) continue
      const hours=k.endsWith('Hours')
      if (!Number.isSafeInteger(m[k])||m[k]<(hours?1:0)||m[k]>(hours?720:1000000000)) invalid(c,path+'.'+k,'range')
    }
    if ((m.code&&!personal(m))||(m.appointment&&m.kind!=='pickup')||(m.partial&&!shipping(m)))
      invalid(c,path+'.kind')
  }
  if (publish&&f.methods.some(m=>m.enabled)&&!validFulfillmentKey(c.fulfillmentKey?.()))
    invalid(c,'fulfillment','key_required')
}
