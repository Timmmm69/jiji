import { normalize, rank, withUnit, priceQuery } from '../../public/store/normalize.mjs'

function invalid(c, field) {
  c.fail('VALIDATION', { field, reason: 'invalid' })
}

function string(c, value, field, max = 200) {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f]/u.test(value)) invalid(c, field)
  return value.trim()
}

function id(c, value, field) {
  return string(c, value, field) || invalid(c, field)
}

function integer(c, value, field, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid(c, field)
  return value
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
}

function categoryOf(c, offer) {
  return c.config.categories.find(category => category.id === offer.categoryId)
}

export function normalizeQuery(c, input = {}) {
  if (!object(input)) invalid(c, 'query')
  const query = {}
  for (const key of ['variantId', 'categoryId', 'brand', 'q']) {
    if (input[key] === undefined) continue
    const value = string(c, input[key], key)
    if (value) query[key] = value
  }
  if (input.brands !== undefined) {
    if (!Array.isArray(input.brands) || input.brands.length > 100 || query.brand) invalid(c, 'brands')
    const unique = new Map()
    for (const brand of input.brands) {
      const name = string(c,brand,'brands')
      if (name) unique.set(normalize(name),name)
    }
    if (unique.size === 1) query.brand = unique.values().next().value
    if (unique.size > 1) query.brands = [...unique.values()]
  }
  if (input.attrs !== undefined) {
    if (!object(input.attrs) || Object.keys(input.attrs).length > 64) invalid(c, 'attrs')
    const attrs = {}
    for (const [key, values] of Object.entries(input.attrs)) {
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(key) || key === 'prototype' ||
          Object.hasOwn(Object.prototype, key) || !Array.isArray(values) || values.length > 500) invalid(c, 'attrs')
      const selected = values.map(value => string(c, value, 'attrs')).filter(Boolean)
      if (selected.length) attrs[key] = [...new Set(selected)]
    }
    if (Object.keys(attrs).length) query.attrs = attrs
  }
  for (const field of ['min', 'max', 'offset']) {
    if (input[field] !== undefined) query[field] = integer(c, input[field], field)
  }
  Object.assign(query,priceQuery(query,c.config.currency))
  if (query.min > query.max) invalid(c, 'max')
  if (input.limit !== undefined) query.limit = integer(c, input.limit, 'limit', 1, 100)
  if (input.inStock !== undefined) {
    if (typeof input.inStock !== 'boolean') invalid(c, 'inStock')
    query.inStock = input.inStock
  }
  if (input.sort !== undefined) {
    if (!['relevance', 'asc', 'desc', 'title', 'newest'].includes(input.sort)) invalid(c, 'sort')
    query.sort = input.sort
  }
  return query
}

export function canonical({ variantId, categoryId, brand, brands, q, attrs, min, max }, categories = []) {
  const fields = attrs && Object.fromEntries(Object.keys(attrs).sort().map(key => {
    const definitions = categories.filter(cat => !categoryId || cat.id === categoryId)
      .flatMap(cat => cat.fields.filter(field => field.id === key && field.filter))
    // Across categories a shared field name can refer to different units.
    const field = definitions.every(f => f.unit === definitions[0].unit) ? definitions[0] : undefined
    return [key, [...new Set(attrs[key].map(value => withUnit(value, field)))].sort()]
  }))
  return JSON.stringify({ variantId, categoryId, brand: normalize(brand) || undefined,
    brands: brands?.map(normalize).sort(),
    q: normalize(q) || undefined, attrs: fields, min, max })
}

function offerOf(c, product, forCart=false) {
  if (!product || !c.visible(product)) return null
  const { id, seriesId, title, brand, categoryId, kind, description, label, attrs,
    price, published, version, seriesCover, variantCover } = product
  const {free,reserved}=c.s.trade.stock(c,id)
  return { id, seriesId, title, brand, categoryId, kind, description, label, attrs,
    ...(kind !== 'safe' ? {} : {
      ...(product.sku && product.sku!==id ? {sku:product.sku} : {variantCode:id}),
      publishedAt: product.publishedAt ?? null,
      ...(product.hasExtras ? {hasExtras:true} : {}),
      ...(product.note ? {note:product.note} : {}),
      ...(product.thumb ? {thumb:product.thumb, imageCount:product.imageCount || 1,
        imageScope:product.imageScope === 'series' ? 'series' : 'variant'} : {})
    }),
    price, published, version, seriesCover, variantCover, free,
    ...(forCart && kind==='safe' && c.mode!=='local' && free===0 && reserved>0 ? {temporaryReserved:true} : {}) }
}

export function offers(c) {
  return c.s.goods.all(c).map(product => offerOf(c, product)).filter(Boolean)
}

function relevance(c, offer, query) {
  if ((query.inStock !== false && offer.free <= 0) ||
      (query.variantId && offer.id !== query.variantId) ||
      (query.categoryId && offer.categoryId !== query.categoryId) ||
      (query.brand && normalize(offer.brand) !== normalize(query.brand)) ||
      (query.brands && !query.brands.some(name => normalize(name) === normalize(offer.brand))) ||
      offer.price < query.min || offer.price > query.max) return -1
  if (!query.attrs && !query.q) return 0
  const category = categoryOf(c, offer)
  for (const [key, values] of Object.entries(query.attrs || {})) {
    const field = category?.fields?.find(field => field.id === key && field.filter)
    if (!field || !Object.hasOwn(offer.attrs, key) || !offer.attrs[key]) return -1
    const actual = withUnit(offer.attrs[key], field)
    if (!values.some(value => withUnit(value, field) === actual)) return -1
  }
  return rank(offer, query.q, category)
}

export function matches(c, offer, query) {
  return relevance(c, offer, query) >= 0
}

function cart(c, { ids }) {
  if (!Array.isArray(ids) || ids.length > 50) invalid(c, 'ids')
  const keys = new Set(ids.map(value => id(c, value, 'ids')))
  return { items: [...keys].map(key => offerOf(c, c.s.goods.get(c, key), true)).filter(Boolean) }
}

function item(c, input) {
  const seriesId = id(c, input.seriesId, 'seriesId')
  const selected = input.variantId === undefined ? null : id(c, input.variantId, 'variantId')
  const variants = c.s.goods.all(c).filter(product => product.seriesId === seriesId)
    .map(product => offerOf(c, product)).filter(Boolean)
  if (!variants.length || (selected && !variants.some(offer => offer.id === selected))) c.fail('NOT_FOUND')
  const selectedId = selected ?? variants.find(offer => offer.free > 0)?.id ?? variants[0].id
  const chosen = variants.find(v => v.id === selectedId)
  if (chosen.kind === 'safe' && chosen.thumb && !input.summary) {
    const product = c.s.goods.get(c,selectedId,true)
    if (Array.isArray(product.thumbs)) chosen.thumbs = product.thumbs
    if (input.photo !== undefined) {
      const index = integer(c,input.photo,'photo',0,chosen.imageCount-1)
      const image = product.images?.[index]
      if (!image) c.fail('NOT_FOUND')
      return {image, index, version:chosen.version}
    }
  } else if (input.photo !== undefined) c.fail('NOT_FOUND')
  return { variants, selectedId }
}

const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' })
const byId = (a, b) => a < b ? -1 : a > b ? 1 : 0
const byName = (a, b) => collator.compare(a, b)

function facets(c, catalog, categoryId) {
  const brands = new Set()
  const attrs = new Map()
  const categories = new Map()
  for (const offer of catalog) {
    if (!categories.has(offer.categoryId)) categories.set(offer.categoryId, new Set())
    categories.get(offer.categoryId).add(offer.seriesId)
    if (categoryId && offer.categoryId !== categoryId) continue
    if (offer.brand) brands.add(offer.brand)
    for (const field of categoryOf(c, offer)?.fields ?? []) {
      if (!field.filter || !Object.hasOwn(offer.attrs, field.id)) continue
      const value = offer.attrs[field.id]
      if (!value) continue
      if (!attrs.has(field.id)) attrs.set(field.id, new Set())
      attrs.get(field.id).add(value)
    }
  }
  return {
    categories: Object.fromEntries([...categories].map(([key, ids]) => [key, ids.size])),
    brands: [...brands].sort(byName),
    attrs: Object.fromEntries([...attrs].map(([key, values]) => [key, [...values].sort(byName)]))
  }
}

function compare(query, a, b) {
  const left = a.variant
  const right = b.variant
  const price = query.sort === 'asc' ? left.price - right.price :
    query.sort === 'desc' ? right.price - left.price : 0
  const title = query.sort === 'title' ? byName(left.title, right.title) : 0
  const latest = query.sort === 'newest' ?
    Number(!left.free)-Number(!right.free) || (right.publishedAt ?? 0)-(left.publishedAt ?? 0) : 0
  const priority = price || title || latest || b.score - a.score || Number(!left.free) - Number(!right.free)
  if (priority || (!query.q && (!query.sort || query.sort === 'relevance'))) return priority
  return byId(left.seriesId, right.seriesId) || byId(left.id, right.id)
}

// Only offer a correction for a single alphabetic word. Never relax the actual query.
function oneEdit(a, b) {
  if (a.length > b.length) return oneEdit(b, a)
  if (b.length - a.length > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  if (b.length > a.length) return a.slice(i) === b.slice(i + 1)
  return i < a.length && (a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)))
}

function correction(c, catalog, query) {
  const word = normalize(query.q)
  if (!/^\p{L}{4,80}$/u.test(word)) return
  const filters = { ...query, q: undefined }
  for (const offer of catalog) {
    if (!matches(c, offer, filters)) continue
    for (const text of [offer.title, offer.label, offer.brand, ...Object.values(offer.attrs)]) {
      for (const token of text?.match(/[\p{L}\d]+/gu) ?? []) {
        if (/^\p{L}{4,80}$/u.test(token) && oneEdit(word, normalize(token))) return token
      }
    }
  }
}

function search(c, input) {
  const query = normalizeQuery(c, input)
  const { offset = 0, limit = 16 } = query
  const catalog = offers(c)
  const counts = new Map()
  const available = new Map()
  const groups = new Map()
  for (const variant of catalog) {
    const key = variant.seriesId
    counts.set(key, (counts.get(key) || 0) + 1)
    if (variant.free > 0) available.set(key,(available.get(key) || 0)+1)
    const score = relevance(c, variant, query)
    if (score < 0) continue
    const candidate = { variant, score }
    const current = groups.get(key)
    if (!current || compare(query, candidate, current) < 0) groups.set(key, candidate)
  }
  const items = [...groups.values()].sort((a, b) => compare(query, a, b))
    .slice(offset, offset + limit)
    .map(({ variant }) => ({ seriesId: variant.seriesId, title: variant.title,
      variantCount: counts.get(variant.seriesId), availableCount: available.get(variant.seriesId) || 0, variant }))
  if (c.mode === 'local') {
    const page = new Map(items.map(item => [item.seriesId, []]))
    for (const offer of catalog) page.get(offer.seriesId)?.push(offer)
    for (const item of items) item.variants = page.get(item.seriesId)
  }
  const data = { items, total: groups.size, facets: facets(c, catalog, query.categoryId) }
  if (query.q && !groups.size) {
    const suggestion = correction(c, catalog, query)
    if (suggestion) data.suggestion = suggestion
  }
  return data
}

function alternatives(c, input) {
  const source = offerOf(c, c.s.goods.get(c, id(c, input.variantId, 'variantId')))
  if (!source) c.fail('NOT_FOUND')
  if (!c.config.features.alternatives || source.free > 0 || input.max == null) return { items: [] }
  const budget = integer(c, input.max, 'max')
  const fields = categoryOf(c, source)?.fields
  if (!fields?.length || !fields.every(field => normalize(source.attrs[field.id])) ||
      fields.length !== Object.keys(source.attrs).length) return { items: [] }
  const items = offers(c).filter(offer =>
    offer.id !== source.id && offer.categoryId === source.categoryId &&
    offer.free > 0 && offer.price <= budget && Object.keys(offer.attrs).length === fields.length &&
    fields.every(field => withUnit(offer.attrs[field.id], field) === withUnit(source.attrs[field.id], field)))
    .sort((a, b) => Math.abs(a.price - source.price) - Math.abs(b.price - source.price) ||
      a.price - b.price || byId(a.id, b.id))
  return { items: items.slice(0, 3) }
}

export const actions = {
  'catalog.search': { access: 'buyer', run: search },
  'catalog.alternatives': { access: 'buyer', run: alternatives },
  'catalog.item': { access: 'buyer', run: item },
  'catalog.cart': { access: 'buyer', run: cart }
}
