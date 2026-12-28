import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createShop } from '../../server/core/index.mjs'
import * as trade from '../../server/trade/index.mjs'
import * as goods from '../../server/goods/index.mjs'
import * as store from '../../server/store/index.mjs'
import { actions, canonical, matches, normalizeQuery, offers } from '../../server/store/search.mjs'
import { normalize, rank } from '../../public/store/normalize.mjs'

function product(id, changes = {}) {
  return { id, seriesId: id, title: 'Волна', label: 'Синий', brand: 'Лист', description: 'Линер для чертежей',
    attrs: { size: '0,4', color: 'Синий' }, categoryId: 'tools', kind: 'safe', published: true, price: 11000,
    version: 1, seriesCover: null, variantCover: null, purchaseCost: 7000, ...changes }
}

function fixture(products, free = {}) {
  const fields = [
    { id: 'size', title: 'Размер', unit: 'мм', aliases: ['Толщина'], filter: true },
    { id: 'color', title: 'Цвет', filter: true }
  ]
  const context = {
    config: { features: { alternatives: true }, categories: [
      { id: 'tools', title: 'Письменные принадлежности', fields },
      { id: 'paper', title: 'Блокноты', fields: [{ id: 'format', filter: true }] }
    ] },
    visible: p => p.published && p.kind === 'safe' && p.price > 0,
    fail(code) { throw Object.assign(new Error(code), { code }) },
    s: {
      goods: { all: () => products, get: (_, id) => products.find(p => p.id === id) },
      trade: { stock: (_, id) => ({ free: free[id] ?? 1, physical: 100 }) }
    }
  }
  const run = (action, input = {}) => actions['catalog.' + action].run(context, input)
  return { context, run, search: query => run('search', query) }
}

test('U2 · одна серия, фильтры, остаток и открытие относятся к одному варианту', () => {
  const { search, run, context } = fixture([
    product('a', { seriesId: 's', price: 15000 }),
    product('b', { seriesId: 's', label: 'Алый', attrs: { size: '0.6', color: 'Алый' } }),
    product('c', { seriesId: 's', attrs: { size: '1', color: 'Лён' }, price: 5000 })
  ], { b: 14, c: 0 })
  assert.equal(search({ attrs: { color: ['Синий'], size: ['0.6'] } }).total, 0)
  const query = { categoryId: 'tools', brand: 'лист', attrs: { color: ['Алый', 'Синий'], size: ['0.4 мм'] } }
  const { items: [row], total, facets } = search(query)
  assert.equal(total, 1)
  assert.equal(row.variantCount, 3)
  assert.equal(row.variant.id, 'a')
  assert.equal(row.variant.free, 1)
  assert.deepEqual(facets.categories, { tools: 1 })
  assert.deepEqual(facets.attrs.color, ['Алый', 'Лён', 'Синий'])
  assert.equal(run('item', { seriesId: row.seriesId, variantId: row.variant.id }).selectedId, 'a')
  assert.equal(search({ ...query, max: 14000 }).total, 0)
  assert.equal(search({ ...query, sort: 'asc' }).items[0].variant.price, 15000)
  assert.equal(search({ sort: 'asc' }).items[0].variant.id, 'b')
  assert.equal(search({ sort: 'desc' }).items[0].variant.id, 'a')
  assert.equal(search({ variantId: 'c' }).total, 0)
  assert.equal(search({ variantId: 'c', inStock: false }).items[0].variant.free, 0)
  const sold = offers(context).find(p => p.id === 'c')
  assert.ok(matches(context, sold, { inStock: false, variantId: 'c' }))
  assert.ok(!matches(context, sold, { inStock: false, variantId: 'a' }))
})

test('F1 · подсказки и поиск сохраняют числовые значения, модель, запятую и единицу', () => {
  const a = product('a', { label: 'V2 · 0,4 Ом', attrs: { size: '0,4', model: 'Вектор V2' } })
  const { search, context } = fixture([a, product('b', { label: 'V20 · 0,45 Ом', attrs: { size: '0,45' } })])
  assert.equal(normalize(' ЛЁН\u00a0  0,4Ω '), 'лен 0.4 ом')
  for (const q of ['0,4 Ом', '0.4ом', '0.4 ohm', 'V2', 'Вектор V2', 'толщина 0.4 мм', 'линер']) {
    const { items } = search({ q })
    assert.ok(rank(a, q, context.config.categories[0]) >= 0)
    assert.equal(items[0].variant.id, 'a')
  }
  for (const q of ['0.6 ом', '0,45 мм V2', '0.4 мл', 'V3', 'V200', '0.4 V20']) {
    assert.equal(search({ q }).total, 0)
    assert.equal(search({ q }).suggestion, undefined)
  }
  assert.equal(search({ q: 'Волан' }).suggestion, 'Волна')
  assert.equal(search({ q: 'Волан' }).total, 0)
  assert.equal(search({ q: 'Волан', max: 100 }).suggestion, undefined)
})

test('F1 · нули дробной части нормализуются для величин, но не для версий модели', () => {
  const spec = product('one', { label: 'Линер 1,0 мм', attrs: { size: '1,00', model: 'V1.0' } })
  const other = product('two', { label: 'Линер 1,01 мм', attrs: { size: '1.01', model: 'V1' } })
  const { search } = fixture([spec, other])
  for (const q of ['1 мм', '1,0 мм', '1.000mm', 'V1.0 1мм', '1,0', '1.00']) {
    assert.deepEqual(search({ q }).items.map(i => i.variant.id), ['one'])
  }
  assert.equal(search({ q: 'V1 1 мм' }).total, 0)
  assert.equal(search({ q: '1,01 мм', attrs: { size: ['1'] } }).total, 0)
  assert.equal(search({ attrs: { size: ['1'] } }).items[0].variant.id, 'one')
  assert.equal(normalize('0,4000Ω'), '0.4 ом')
  assert.equal(normalize('V1.0 / 2.0'), 'v1.0 / 2.0')
  assert.equal(rank(product('version', { label: 'Серия', attrs: { model: '1' } }), '1.0'), -1)
})

test('F1 · точный вариант опережает одноимённую серию, фильтры применяются до ранжирования', () => {
  const { search } = fixture([
    product('a', { title: 'Лён' }), product('b', { label: 'Лён', price: 20000 }),
    product('c', { title: 'Лён красный' })
  ])
  assert.deepEqual(search({ q: 'лен' }).items.map(r => r.variant.id), ['b', 'a', 'c'])
  assert.equal(search({ q: 'ЛЁН', max: 11000 }).items[0].variant.id, 'a')
})

test('F2 · скрытые варианты исключены из всех чтений, подсказок и счётчиков', () => {
  const hidden = { title: 'Перламутр', brand: 'Скрытый', seriesId: 's', attrs: { color: 'Жёлтый' } }
  const { search, run } = fixture([
    product('a', { seriesId: 's' }), product('b', { ...hidden, published: false }),
    product('c', { ...hidden, kind: 'unknown' }), product('d', { ...hidden, price: null }),
    product('e', { categoryId: 'paper', attrs: { format: 'A4' }, brand: 'Лес' })
  ], { a: 0 })
  const result = search({ categoryId: 'tools', inStock: false })
  assert.deepEqual(result.facets, { brands: ['Лист'], categories: { paper: 1, tools: 1 },
    attrs: { size: ['0,4'], color: ['Синий'] } })
  assert.equal(result.items[0].variantCount, 1)
  assert.ok(!('purchaseCost' in result.items[0].variant))
  assert.ok(!('physical' in result.items[0].variant))
  assert.equal(search({ q: 'Перламтр' }).suggestion, undefined)
  assert.deepEqual(run('cart', { ids: ['a','b','c','d','a','absent'] }).items.map(p => p.id), ['a'])
  assert.deepEqual(run('item', { seriesId: 's' }).variants.map(p => p.id), ['a'])
  for (const variantId of ['b', 'c', 'd', 'absent']) {
    assert.equal(search({ variantId, inStock: false }).total, 0)
    assert.throws(() => run('alternatives', { variantId, max: 100 }), { code: 'NOT_FOUND' })
  }
  for (const variantId of ['b', 'c', 'd', 'e', 'absent']) {
    assert.throws(() => run('item', { seriesId: 's', variantId }), { code: 'NOT_FOUND' })
  }
})

test('D2 · до трёх совместимых замен в бюджете, только при отсутствии точного', () => {
  const stocks = { a: 0, gone: 0 }
  const source = product('a')
  const { run, context } = fixture([
    source, product('gone'), product('costly', { price: 11001 }), product('missing', { attrs: {} }),
    product('different', { attrs: { size: '0.6', color: 'Синий' } }), product('category', { categoryId: 'paper' }),
    product('hidden', { published: false }), product('ok', { attrs: { size: '0.4 мм', color: 'синий' } }),
    product('low', { price: 9000 }), product('mid', { price: 9900 }), product('high', { price: 10000 })
  ], stocks)
  const ids = max => run('alternatives', { variantId: 'a', max }).items.map(p => p.id)
  assert.deepEqual(ids(), [])
  assert.deepEqual(ids(8999), [])
  assert.deepEqual(ids(11000), ['ok', 'high', 'mid'])
  stocks.ok = 0
  assert.deepEqual(ids(11000), ['high', 'mid', 'low'])
  stocks.a = 1
  assert.deepEqual(ids(11000), [])
  stocks.a = 0
  delete source.attrs.size
  assert.deepEqual(ids(11000), [])
  source.attrs.size = '0.4'
  context.config.features.alternatives = false
  assert.deepEqual(ids(11000), [])
})

test('Эквивалентные поиски и ограничения входных данных', () => {
  const { context, run, search } = fixture([])
  const a = normalizeQuery(context, { attrs: { size: ['0,4'], color: ['Ёлка', 'Синий'] },
    sort: 'asc', inStock: true, offset: 2, q: 'Лён' })
  const b = normalizeQuery(context, { attrs: { color: ['синий', 'елка', 'Синий'], size: ['0.4'] },
    q: 'лен', limit: 50 })
  assert.equal(canonical(a), canonical(b))
  assert.notEqual(canonical(a), canonical({ ...b, max: 100 }))
  assert.deepEqual(normalizeQuery(context, { attrs: { size: [] }, brand: '', q: '   ' }), {})
  for (const input of [{ limit: 101 }, { offset: -1 }, { min: 25, max: 24 }, { max: '9' },
    { q: {} }, { attrs: { size: '1' } }, { attrs: { constructor: ['1'] } },
    { inStock: 1 }, { sort: 'fake' }, { brand: 'x'.repeat(201) }]) {
    assert.throws(() => search(input), { code: 'VALIDATION' })
  }
  assert.throws(() => run('cart', { ids: Array(51).fill('a') }), { code: 'VALIDATION' })
})

test('Три страницы в demo через ядро с реальным справочником и журналом остатков', t => {
  const shop = createShop({ file: ':memory:', mode: 'demo', modules: { goods, trade, store } })
  t.after(() => shop.close())
  shop.seed()
  const actor = { id: 'test-buyer', role: 'buyer', channel: 'web' }
  const call = (action, input) => {
    const result = shop.invoke(actor, { action, input })
    assert.ok(result.ok, result.error?.code)
    return result.data
  }
  const first = call('catalog.search', {})
  assert.ok(first.total >= 48)
  assert.equal(first.items.length, 16)
  const items = [0,16,32].flatMap(offset => call('catalog.search', { offset }).items)
  assert.equal(new Set(items.map(item => item.seriesId)).size, 48)
  assert.deepEqual(items, call('catalog.search', { limit: 48 }).items)
  const { seriesId, variant } = items[33]
  const detail = call('catalog.item', { seriesId, variantId: variant.id })
  assert.equal(detail.selectedId, variant.id)
  assert.deepEqual(detail.variants.find(p => p.id === variant.id), variant)
  const c = shop.context(actor)
  assert.equal(variant.free, trade.services.stock(c, variant.id).free)
  assert.deepEqual(call('catalog.cart', { ids: [variant.id] }).items, [variant])
})
