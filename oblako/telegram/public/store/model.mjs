export const unitPrice = text => {
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(text.trim())
  if (!match) return null
  const n = Number(match[1] + (match[2] || '').padEnd(2,'0'))
  return Number.isSafeInteger(n) ? n : null
}
export const quantity = value => /^\d+$/.test(String(value)) && +value >= 1 && +value <= 100000
export const priceInput = value => value == null ? '' :
  String(Math.trunc(value / 100)) + (value % 100 ? ',' + String(value % 100).padStart(2,'0') : '')
export const lineOf = (v,qty) => ({variantId:v.id,price:v.price,version:v.version,qty})
export const different = (l,v) => !v || v.version !== l.version || v.price !== l.price || v.free < l.qty
export const totalOf = lines => lines.reduce((sum,l) => sum + l.qty * l.price,0)
export const pathOf = v => '#/item/' + encodeURIComponent(v.seriesId) + '/' + encodeURIComponent(v.id)
export const active = o => ['new','agreed','transit','returning'].includes(o.status)
export const nearest = orders => orders.filter(active).sort((a,b) =>
  (a.agreedAt || a.expiresAt || 'Z').localeCompare(b.agreedAt || b.expiresAt || 'Z'))
export function cartFrom(lines) {
  if (!Array.isArray(lines) || lines.length > 50 || new Set(lines.map(l=>l?.variantId)).size !== lines.length ||
    !lines.every(l => typeof l?.variantId === 'string' && l.variantId && quantity(l.qty) &&
      Number.isInteger(l.qty) && Number.isSafeInteger(l.price) && l.price>0 && Number.isSafeInteger(l.version)) ||
    !Number.isSafeInteger(totalOf(lines))) return []
  return lines.map(({variantId,price,version,qty})=>({variantId,price,version,qty}))
}
export function merge(lines,v,qty) {
  const old = lines.find(l=>l.variantId === v.id)
  if (old && different(old,v)) return 'checkCart'
  if (!old && lines.length >= 50) return 'limit'
  const count = (old?.qty || 0) + qty
  if (!quantity(qty) || !quantity(count) || count>v.free) return 'invalidQty'
  const next = old ? lines.map(l=>l===old?lineOf(v,count):l) : lines.concat(lineOf(v,count))
  return Number.isSafeInteger(totalOf(next)) ? next : 'invalidQty'
}
export function controls(query,categories) {
  const {categoryId,brand,q,min,max,attrs={},inStock,variantId} = query
  const parts = []
  const item = categories.find(c=>c.id===categoryId)
  if (q) parts.push({key:'q',label:q})
  if (categoryId) parts.push({key:'categoryId',label:item?.title || categoryId})
  if (brand) parts.push({key:'brand',label:brand})
  for (const value of query.brands || []) parts.push({key:'brands',value,label:value})
  for (const [field,values] of Object.entries(attrs)) {
    for (const value of values) parts.push({key:'attrs',field,value,label:value})
  }
  if (min != null) parts.push({key:'min',value:min})
  if (max != null) parts.push({key:'max',value:max})
  if (inStock === false) parts.push({key:'inStock'})
  if (variantId) parts.push({key:'variantId'})
  return parts
}
export function without(query,part) {
  const next = structuredClone(query)
  if (part.key === 'attrs') {
    const vals = next.attrs[part.field].filter(v=>v!==part.value)
    if (vals.length) next.attrs[part.field] = vals
    else delete next.attrs[part.field]
    if (!Object.keys(next.attrs).length) delete next.attrs
  } else if (part.key === 'brands') {
    next.brands = next.brands.filter(value => value !== part.value)
    if (next.brands.length < 2) {
      if (next.brands.length) next.brand = next.brands[0]
      delete next.brands
    }
  } else delete next[part.key]
  return next
}
export function categoryQuery(query,category) {
  const next = structuredClone(query)
  if (category) next.categoryId = category.id
  else delete next.categoryId
  for (const k of Object.keys(next.attrs || {})) {
    if (category && !category.fields.some(f=>f.filter && f.id===k)) delete next.attrs[k]
  }
  if (!Object.keys(next.attrs || {}).length) delete next.attrs
  delete next.variantId
  return next
}
export function currentPath(hash) {
  const [,page,id,variantId] = hash.split('?')[0].split('/')
  try {
    const route = page==='invite' && /^[a-f0-9]{32}$/.test(id || '') ? 'invite' :
      ['catalog','item','orders','order','saved','cart','help'].includes(page) ? page : 'catalog'
    return {page:route,id:decodeURIComponent(id||''),variantId:decodeURIComponent(variantId||'')}
  } catch { return {page:'catalog'} }
}

// A single value keeps cart and command identity together across a reload.
// Contact never enters persistent storage. Only an outstanding submission uses this tab's session storage.
export function basket(scope, ephemeral = new Map()) {
  const name = 'shop.store.' + scope
  let raw, locked
  function load() {
    try { raw = localStorage.getItem(name) } catch { raw = undefined }
    // Some WebViews permit reads while all writes fail. Keep the in-memory
    // draft only until a different persistent cart supersedes its base.
    const draft = ephemeral.get(name)
    if (draft && draft.base !== raw) ephemeral.delete(name)
    let data
    try { data = JSON.parse(ephemeral.get(name)?.value ?? raw) } catch {}
    const lines = cartFrom(data?.lines)
    const pending = data?.pending
    locked=lines.length && typeof pending?.key === 'string' && pending.key &&
      Number.isSafeInteger(pending.termsVersion) ? {key:pending.key,termsVersion:pending.termsVersion} : null
    return {lines,pending:locked}
  }
  function commit(lines,pending=null,settledKey) {
    if (settledKey !== undefined && locked?.key !== settledKey) return 'otherCart'
    if (locked && settledKey !== locked.key) return 'retryPending'
    const valid=cartFrom(lines)
    if (!Array.isArray(lines) || valid.length!==lines.length) return 'invalidTotal'
    const value = JSON.stringify({lines:valid,pending})
    try {
      if (localStorage.getItem(name) !== raw) return 'otherCart'
      localStorage.setItem(name,value)
    } catch {
      if (pending || locked) return 'failedSave'
      ephemeral.set(name,{base:raw,value})
      return 'localOnly'
    }
    ephemeral.delete(name)
    raw = value
    locked = pending
  }
  function contact(key,value) {
    const k = name + '.' + key
    if (value === undefined) {
      try { return sessionStorage.getItem(k) || ephemeral.get(k) || '' } catch { return ephemeral.get(k) || '' }
    }
    if (value) ephemeral.set(k,value)
    else ephemeral.delete(k)
    try {
      if (value) sessionStorage.setItem(k,value)
      else sessionStorage.removeItem(k)
    } catch {}
  }
  return {name,load,commit,contact}
}
