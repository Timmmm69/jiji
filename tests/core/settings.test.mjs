import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createShop } from '../../server/core/index.mjs'

const owner = { id: 'owner', role: 'owner', channel: 'desk' }
const editor = { id: 'ed', role: 'editor', channel: 'desk' }
const delegate = { id: 'sales', role: 'seller', channel: 'desk', rights: ['content', 'publish'] }

function fixture(t, modules = {}) {
  const shop = createShop({ file: ':memory:', modules })
  t.after(() => shop.close())
  const invoke = (name, input = {}, actor = owner, key = randomUUID()) =>
    shop.invoke(actor, { action: 'settings.' + name, input, key })
  const call = (...args) => {
    const response = invoke(...args)
    assert.equal(response.ok, true, JSON.stringify(response.error))
    return response.data
  }
  const denied = (code, ...args) => {
    const response = invoke(...args)
    assert.equal(response.error?.code, code, args[0] + ' ' + JSON.stringify(response.error))
    return response.error.details
  }
  return { shop, call, denied }
}

test('draft, surface samples, stale edit, publish retry, immutable history and restore', t => {
  const { shop, call, denied } = fixture(t)
  const other = fixture(t)
  const { published: original, revision, draft } = call('get')
  assert.equal(revision, 1)
  assert.equal(draft, null)
  const config = structuredClone(original)
  config.name = 'Карандаш'
  config.pages.find(p => p.id === 'help').body = 'Сначала выберите цвет.'
  const key = 'core.error.VALIDATION'
  config.texts.common[key] = 'Проверьте значения.'
  config.texts.mini[key] = 'Проверьте данные формы.'
  const preview = call('preview', { config })
  assert.equal(preview.samples['mini:' + key], config.texts.mini[key])
  assert.equal(preview.samples['web:' + key], config.texts.common[key])
  assert.ok(preview.changes.includes('texts.mini.' + key))
  assert.ok(preview.changes.includes('pages.help.body'))
  const saved = call('save', { config, revision })
  assert.equal(saved.revision, 2)
  assert.equal(call('get').draft.name, config.name)
  assert.equal(shop.context(owner).config.name, original.name)
  assert.equal(denied('CONFLICT', 'save', { config, revision }).revision, 2)
  denied('VALIDATION', 'publish', { revision: 2, reason: '  ' })
  const publish = ['publish', { revision: 2, reason: 'Смена названия' }, owner, randomUUID()]
  const result = call(...publish)
  assert.deepEqual(call(...publish), result)
  assert.equal(result.revision, 3)
  assert.equal(result.published.version, 2)
  assert.equal(call('get').draft, null)
  assert.equal(shop.context(owner).text(key, {}, 'mini'), preview.samples['mini:' + key])
  assert.equal(shop.context(owner).text(key, {}, 'web'), preview.samples['web:' + key])
  assert.equal(other.call('get').published.name, original.name)
  denied('CONFLICT', 'save', { config, revision: 3 })
  denied('NOT_FOUND', 'restore', { revision: 3, version: 999, reason: 'Проверка' })
  const restored = call('restore', { revision: 3, version: 1, reason: 'Вернуть название' })
  assert.equal(restored.revision, 4)
  assert.deepEqual(restored.published, { ...original, version: 3 })
  assert.deepEqual(call('version', { version: 2 }).config, result.published)
  const { history } = call('get')
  assert.deepEqual(history.map(h => h.version), [3, 2, 1])
  assert.equal(history[0].actorId, owner.id)
  assert.equal(history[0].reason, 'Вернуть название')
  assert.ok(!Object.hasOwn(history[0], 'config'))
})

test('only an authorized publisher may approve content, owner controls terms and schedule', t => {
  const { call, denied } = fixture(t)
  denied('FORBIDDEN', 'get', {}, { ...delegate, rights: [] })
  const { published: config } = call('get', {}, editor)
  config.name = 'Бумага'
  call('preview', { config }, editor)
  call('save', { config, revision: 1 }, editor)
  const input = { revision: 2, reason: 'Новое имя' }
  denied('FORBIDDEN', 'publish', input, editor)
  denied('FORBIDDEN', 'publish', input, { ...delegate, rights: ['publish'] })
  const key = randomUUID()
  const next = call('publish', input, delegate, key).published
  denied('FORBIDDEN', 'publish', input, { ...delegate, rights: ['publish'] }, key)
  next.pages.find(p => p.id === 'reserve').body = 'Уточните дату получения.'
  next.schedule.open = '09:00'
  denied('FORBIDDEN', 'save', { revision: 3, config: next }, delegate)
  call('save', { revision: 3, config: next })
  denied('FORBIDDEN', 'publish', { ...input, revision: 4 }, delegate)
  const replacement=call('get').published
  replacement.name='Черновик редактора'
  denied('FORBIDDEN','save',{revision:4,config:replacement},editor)
  denied('FORBIDDEN','restore',{revision:4,version:1,reason:'Первая редакция'},delegate)
  assert.equal(call('get').draft.schedule.open,'09:00')
  call('publish', { ...input, revision: 4 })
  denied('FORBIDDEN', 'restore', { ...input, revision: 5, version: 1 }, delegate)
  assert.equal(call('get').revision, 5)
})

test('preview uses the pending shop name and the bot fallback for an oversized greeting',t=>{
  const {call}=fixture(t)
  const config=call('get').published
  config.name='Цветная бумага'
  config.texts.bot['telegram.start']='Добро пожаловать в «{name}»'
  const preview=call('preview',{config})
  assert.equal(preview.samples['bot:telegram.start'],'Добро пожаловать в «Цветная бумага»')
  config.name='Я'.repeat(100)
  config.texts.bot['telegram.start']='{name}'.repeat(42)
  const long=call('preview',{config})
  assert.equal(long.samples['bot:telegram.start'],call('get').registry['telegram.start'].text)
  assert.equal(call('get').draft,null)
})

test('old template variables fall back without changing history or accepting invalid new input',t=>{
  const {shop,call,denied}=fixture(t)
  const config=call('get').published, key='telegram.order.created'
  const original=config.texts.common[key]
  config.texts.common[key]='Заявка № {number}'
  config.texts.bot[key]='Принято {legacy}'
  config.texts.web['store.cart']='Мои покупки'
  const raw=JSON.stringify(config)
  shop.db.prepare('UPDATE core_versions SET config=? WHERE version=1').run(raw)
  shop.db.prepare('UPDATE core_settings SET draft=? WHERE id=1').run(raw)
  const {published,draft}=call('get')
  for(const current of [published,draft,call('version',{version:1}).config]) {
    assert.equal(current.texts.common[key],original)
    assert.equal(current.texts.bot[key],undefined)
    assert.equal(current.texts.web['store.cart'],'Мои покупки')
  }
  denied('VALIDATION','save',{config,revision:1})
  const restored=call('restore',{version:1,revision:1,reason:'Проверка истории'})
  assert.equal(restored.published.version,2)
  assert.equal(shop.db.prepare('SELECT config FROM core_versions WHERE version=1').get().config,raw)
})

test('invalid templates, markup, URLs, schema, contrast and broken calendars never change a draft', t => {
  const { call, denied } = fixture(t)
  const { published } = call('get')
  const key = 'telegram.order.created'
  const invalid = [
    c => { c.texts.bot[key] = 'Заявка {number}' },
    c => { c.texts.bot[key] = '{number} {expiresAt} {password}' },
    c => { c.texts.bot[key] = '{{number}} {expiresAt}' },
    c => { c.texts.bot[key] = '{number} {expiresAt}' + 'а'.repeat(4076) },
    c => { c.texts.web[key] = '{number} {expiresAt}' },
    c => { c.texts.common['core.retry'] = ' \u200b' },
    c => { c.texts.common['other.key'] = 'Строка' },
    c => { c.logo = '../icon.svg' },
    c => { c.contact = 'javascript:go()' },
    c => { c.name = 'https://example.org/' },
    c => { c.contact = 'Сообщение через t.me/example' },
    c => { c.pages[0].body = 'body { color: red }' },
    c => { c.pages[0].body = '<script>run()</script>' },
    c => { c.pages.pop() },
    c => { c.theme.text = c.theme.bg },
    c => { c.theme.accent = 'var(--x)' },
    c => { c.features.telegram = true },
    c => { c.currency = 'XYZ' },
    c => { c.timezone = 'Nowhere/Nowhere' },
    c => { c.schedule.days = [0, 7] },
    c => { c.schedule.closed = ['2025-02-29'] },
    c => { c.schedule.remindHours = c.schedule.expireHours },
    c => { c.schedule.open = '24:00' },
    c => { c.categories[0].kind = 'regulated' },
    c => { c.categories.at(-1).kind = 'safe' },
    c => { c.categories[0].fields[0].id = 'constructor' },
    c => { c.categories[0].fields[0].aliases = ['Цвет'] },
    c => { c.categories[0].fields[0].values = ['A5', ' a5 '] }
  ]
  for (const mutate of invalid) {
    const config = structuredClone(published)
    mutate(config)
    const error = denied('VALIDATION', 'save', { revision: 1, config })
    assert.ok(error.field && error.reason)
  }
  const { draft, revision } = call('get')
  assert.equal(draft, null)
  assert.equal(revision, 1)
  published.categories.push({ id: 'new', title: 'Новинки', active: true, fields: [] })
  published.texts.bot[key] = 'Бронь № {number} до {expiresAt}, сумма {total}'
  const preview = call('preview', { config: published })
  assert.match(preview.samples[key], /^Бронь № Л-000123 до 28\.12\.2026 18:00, сумма 10 200,00$/)
  assert.equal(preview.config.categories.at(-1).kind, 'unknown')
})

test('type and unit changes recheck catalog usage at publish and restore, including affected count', t => {
  const products = []
  const { call, denied } = fixture(t, { goods: { schema: '', actions: {}, services: { all: () => products } } })
  const config = call('get').published
  config.categories[0].fields[0].unit = 'мм'
  config.currency = 'RUB'
  call('save', { config, revision: 1 })
  products.push({ categoryId: 'paper', attrs: { format: '12' }, price: 100 })
  products.push({ categoryId: 'paper', attrs: { format: '16' }, price: 120 })
  const reason = 'Добавить единицу'
  assert.equal(denied('VALIDATION', 'publish', { revision: 2, reason }).affected, 2)
  products.length = 0
  const published = call('publish', { revision: 2, reason }).published
  products.push({ categoryId: 'paper', attrs: { format: '12' }, price: 100 })
  const error = denied('VALIDATION', 'restore', { revision: 3, version: 1, reason })
  assert.equal(error.field, 'currency')
  published.categories[0].fields[0].type = 'number'
  assert.equal(denied('VALIDATION', 'preview', { config: published }).affected, 1)
  published.categories[0].fields.shift()
  assert.equal(denied('VALIDATION', 'preview', { config: published }).affected, 1)
  assert.equal(call('get').revision, 3)
  // Currency is still unassigned in v1. Remove the price to expose the incompatible unit on restore.
  products[0].price = null
  assert.equal(denied('VALIDATION', 'restore', { revision: 3, version: 1, reason }).affected, 1)
})
