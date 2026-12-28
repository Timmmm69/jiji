import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { sameConsent } from '../../server/telegram/events.mjs'
import { createShop } from '../../server/core/index.mjs'
import { createHttp } from '../../server/core/http.mjs'
import * as goods from '../../server/goods/index.mjs'
import * as store from '../../server/store/index.mjs'
import * as trade from '../../server/trade/index.mjs'
import * as telegram from '../../server/telegram/index.mjs'

const owner = { id: 'owner', role: 'owner', channel: 'desk' }
const job = { id: 'telegram', role: 'system', channel: 'job' }
const chat = { id: 700000001, type: 'private' }
const from = { id: chat.id, is_bot: false }
const ownId = 'tg:' + chat.id
const ok = r => { assert.equal(r.ok, true, JSON.stringify(r.error)); return r.data }
const contact = 'Условный покупатель'

function setup(t, mode = 'demo', pilot = {}) {
  let now = Date.parse('2026-12-28T10:00:00Z'), sequence = 0
  const shop = createShop({ file: ':memory:', mode, now: () => now, modules: { goods, store, trade, telegram },
    pilot: { https: true, market: 'ZZ', termsVersion: 2, currency: 'EUR', telegram: true, categories: ['paper'], ...pilot } })
  t.after(() => shop.close())
  if (mode === 'demo') shop.seed()
  const call = (action, input = {}, actor = owner, key = randomUUID()) => shop.invoke(actor, { action, input, key })
  const local = body => telegram.handle({ shop, path: '/local/telegram', body }).then(r => r.body)
  const mini = (action, input = {}, key = randomUUID()) => local({ type: 'mini', request: { action, input, key } })
  const update = (entry, id = ++sequence) => local({ type: 'update', update: { update_id: id, ...entry } })
  const command = (text, id) => update({ message: { chat, from, text } }, id).then(ok)
  const callback = (data, id = randomUUID()) => update({ callback_query: { id, from, message: { chat }, data } }).then(ok)
  const subscribe = async () => {
    const { reply } = await command('/notify')
    const button = reply.buttons[0][0].data
    assert.match(button, /^allow:/)
    assert.match((await callback(button)).reply.text, /включены/)
    return button
  }
  const purchase = async (key = randomUUID()) => {
    const offer = ok(await mini('catalog.search', { inStock: true, limit: 1 })).items[0].variant
    const lines = [{ variantId: offer.id, qty: 1, price: offer.price, version: offer.version }]
    const input = { lines, termsVersion: shop.context(owner).config.version, contact }
    const { order } = ok(await mini('order.create', input, key))
    return { order, input, key, offer }
  }
  function publish(change) {
    const { published, revision } = ok(call('settings.get'))
    change(published)
    const saved = ok(call('settings.save', { config: published, revision }))
    return ok(call('settings.publish', { revision: saved.revision, reason: 'Проверка шаблона' }))
  }
  const status = () => ok(call('telegram.status'))
  const inbox = () => local({ type: 'inbox' }).then(ok).then(data => data.items)
  function restrict() {
    publish(config => config.categories.push({
      id: 'unverified', title: 'На проверке', kind: 'unknown', active: true, fields: []
    }))
    const { product } = ok(call('goods.save', { product: { title: 'Закрытый образец', categoryId: 'unverified' } }))
    assert.equal(product.kind, 'unknown')
    return product
  }
  return { shop, call, local, mini, update, command, callback, subscribe, purchase, publish, status, inbox,
    advance: ms => { now += ms }, restrict }
}

test('HTTP loopback · no cookie, no external bridge, no cross-origin, only synthetic buyer', async t => {
  const f = setup(t)
  const http = createHttp(f.shop)
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => http.close(resolve)))
  const origin = 'http://127.0.0.1:' + http.address().port
  const post = (from, path = '/local/telegram') => fetch(origin + path, {
    method: 'POST', headers: { origin: from, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'mini', userId: 9, role: 'owner', request: { action: 'session.get' } })
  })
  const res = await post(origin)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('set-cookie'), null)
  const session = ok(await res.json())
  assert.equal('csrf' in session, false)
  assert.equal(session.actor.id, ownId)
  assert.equal(session.actor.role, 'buyer')
  assert.equal(session.actor.channel, 'mini')
  assert.equal('telegram.start' in session.config.texts.common, false)
  assert.equal((await post('https://invalid.example')).status, 403)
  assert.equal((await post(origin, '/bridge')).status, 403)
  for (const path of ['/mini/', '/mini/bot.html']) assert.equal((await fetch(origin + path)).status, 200)
  f.restrict()
  assert.equal((await fetch(origin + '/mini/bot.html')).status, 403)
  assert.equal((await post(origin)).status, 403)
})

test('Telegram users cannot elevate rights, accept an arbitrary sender or read a foreign order', async t => {
  const f = setup(t)
  for (const action of ['auth.login','auth.recovery','telegram.status','telegram.claim','telegram.receive',
    'goods.list','stock.sell','team.list','settings.get','constructor','__proto__','order.change']) {
    assert.equal((await f.mini(action, { action: 'complete' })).error.code, 'FORBIDDEN', action)
  }
  for (const message of [{ chat, from: { id: 7 } }, { chat: { id: 7, type: 'private' }, from: { id: 7 } },
    { chat: { ...chat, type: 'group' }, from }, { chat, from: { ...from, is_bot: true } }]) {
    assert.equal((await f.update({ message })).ok, false)
  }
  const { order, input, key } = await f.purchase()
  assert.equal(ok(await f.mini('order.create', input, key)).order.id, order.id)
  const receipt = ok(await f.mini('order.recover', { abandon: false }, key))
  assert.deepEqual(receipt.order, { id: order.id, number: order.number, status: order.status })
  const foreign = { id: 'tg:2', role: 'buyer', channel: 'mini' }
  assert.deepEqual(ok(f.call('order.recover', {}, foreign, key)), { order: null, closed: false })
  const unused = randomUUID()
  assert.deepEqual(ok(await f.mini('order.recover', { abandon: true }, unused)), { order: null, closed: true })
  assert.equal((await f.mini('order.create', input, unused)).error.code, 'KEY_REUSED')
  const other = ok(f.call('order.create', input, { id: 'tg:2', role: 'buyer', channel: 'mini' })).order
  assert.equal((await f.mini('order.get', { id: other.id })).error.code, 'NOT_FOUND')
  const reply = (await f.command('/orders')).reply
  assert.ok(reply.text.includes(order.number))
  assert.ok(!JSON.stringify(reply).includes(other.id))
  assert.ok(!JSON.stringify(reply).includes(contact))
  assert.equal(ok(await f.mini('order.mine')).orders.length, 1)
  assert.equal(f.status().items.length, 0)
})

test('Private commands, callback deduplication, challenges and revocation', async t => {
  const f = setup(t)
  assert.match((await f.command('/start', 900)).reply.text, /Добро/)
  assert.deepEqual(await f.command('/help', 900), { duplicate: true, reply: null })
  assert.match((await f.command('/help')).reply.text, /корзину/)
  assert.match((await f.command('/contact')).reply.text, /Стойка/)
  assert.match((await f.command('личный текст')).reply.text, /команды/)
  assert.equal((await f.command('/saved')).reply.buttons[0][0].route, '#/saved')
  assert.equal((await f.command('/search')).reply.buttons[0][0].route, '#/catalog')
  assert.match((await f.callback('unknown:7')).reply.text, /устарела/)
  const data = (await f.command('/notify')).reply.buttons[0][0].data
  f.advance(600001)
  assert.match((await f.callback(data)).reply.text, /устарела/)
  const button = await f.subscribe()
  assert.match((await f.callback(button)).reply.text, /устарела/)
  assert.match((await f.callback('stop', 'stop-1')).reply.text, /отключены/)
  assert.equal((await f.callback('stop', 'stop-1')).duplicate, true)
  await f.purchase()
  assert.equal(f.status().pending, 0)
})

test('Publication changes bot and notifications, preserves queued revision, repeated sale is idempotent', async t => {
  const f = setup(t)
  await f.subscribe()
  const { order } = await f.purchase()
  f.publish(config => {
    config.texts.bot['telegram.start'] = 'Начнём с выбора'
    config.texts.bot['telegram.order.created'] = 'Ваш номер {number}, ждём до {expiresAt}. Сумма {total}.'
  })
  assert.equal((await f.command('/start')).reply.text, 'Начнём с выбора')
  const second = (await f.purchase()).order
  const inbox = await f.inbox()
  assert.equal(inbox.length, 2)
  assert.match(inbox[0].text, /принята/)
  assert.match(inbox[1].text, /Ваш номер .*Сумма/)
  assert.equal(inbox[1].route, '#/order/' + second.id)
  assert.ok(!JSON.stringify(inbox).includes(contact))
  assert.equal(await telegram.pump(f.shop), 0)
  const agreed = ok(f.call('order.change', { id: order.id, version: 1, action: 'agree',
    agreedAt: '2026-12-28T15:00:00Z' })).order
  assert.match((await f.command('/orders')).reply.text, /Согласована/)
  const input = { id: order.id, version: agreed.version, action: 'complete', consent: true }
  const key = randomUUID()
  const sale = ok(f.call('order.change', input, owner, key)).order
  assert.equal(ok(f.call('order.change', input, owner, key)).order.saleId, sale.saleId)
  assert.equal(await telegram.pump(f.shop), 1)
  assert.equal(f.status().items.filter(x => x.type === 'order.sold').length, 1)
  assert.equal(f.status().items.find(x => x.type === 'order.agreed').state, 'skipped')
  assert.ok(!JSON.stringify(f.status()).includes(ownId))
})

test('Authorized channel albums, late additions, duplicate updates, edits, generation and no stock writes', async t => {
  const f = setup(t)
  const source = { sourceId: '-10099', categoryId: 'paper', generation: 0, enabled: true }
  const before = ok(f.call('goods.list')).total
  const post = (id, message_id, caption, edit_date, generation = 1) => f.local({
    type: 'update', generation, update: { update_id: id, [edit_date ? 'edited_channel_post' : 'channel_post']: {
      chat: { id: -10099, type: 'channel' }, message_id, date: 1800000000, edit_date,
      media_group_id: '545', caption, photo: [{ file_id: 'private-media' }]
    } }
  }).then(ok)
  assert.equal((await post(1, 1, 'Блокнот')).imported, false)
  ok(f.call('channel.source', source))
  assert.equal((await post(2, 1, 'Блокнот')).imported, true)
  assert.equal((await post(2, 1, 'Блокнот')).duplicate, true)
  await post(3, 2, '')
  await post(4, 1, 'Зелёный блокнот', 1800000050)
  assert.equal((await post(5, 1, 'Ранняя версия', 1800000020)).imported, false)
  const { drafts } = ok(f.call('channel.list'))
  assert.equal(drafts.length, 1)
  const draft = ok(f.call('channel.get', { draftId: drafts[0].draftId }))
  assert.equal(draft.attachments.length, 2)
  assert.equal(draft.messages.length, 2)
  assert.match(JSON.stringify(draft), /Зелёный блокнот/)
  assert.doesNotMatch(JSON.stringify(draft), /private-media|Ранняя версия/)
  ok(f.call('channel.source', { ...source, generation: 1, enabled: false }))
  assert.equal((await post(6, 3, 'Лишний')).imported, false)
  ok(f.call('channel.source', { ...source, generation: 2 }))
  assert.equal((await post(7, 3, 'Лишний')).imported, false)
  assert.equal(ok(f.call('goods.list')).total, before)
})

test('Обновление схемы 1.0 сохраняет актуальную очередь и отсекает уведомления до согласия', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(telegram.schema)
  db.exec(telegram.migrations[0])
  db.exec(`
    INSERT INTO telegram_consent(user_id,enabled,at) VALUES('tg:1',1,10),('tg:2',0,10);
    INSERT INTO telegram_outbox(id,user_id,type,entity,version,payload,template,revision,created,due,expires,at)
      VALUES ('a','tg:1','order.created','a',1,'{}','a',1,5,5,100,5),
             ('b','tg:1','order.created','b',1,'{}','b',1,15,15,100,15),
             ('c','tg:2','order.created','c',1,'{}','c',1,15,15,100,15);
  `)
  for (const migration of telegram.migrations.slice(1)) db.exec(migration)
  const rows = db.prepare('SELECT * FROM telegram_outbox ORDER BY id').all()
  assert.deepEqual(rows.map(row => sameConsent({ db }, row)), [false, true, false])
  assert.ok(rows.every(row => row.state === 'pending' && row.attempts === 0))
})

test('Первый пост одобренного источника создаёт черновик без открытия пустой витрины', async t => {
  const f = setup(t, 'pilot')
  f.publish(config => { config.currency = 'EUR' })
  ok(f.call('channel.source', { sourceId: '-10099', categoryId: 'paper', generation: 0, enabled: true }))
  const env = { SHOP_TG_BRIDGE: '1', SHOP_TG_BOT_ID: '1234', SHOP_TG_SECRET: randomUUID() }
  const request = async data => (await telegram.handle({ shop: f.shop, path: '/bridge',
    body: { ...data, installId: f.shop.installId, botId: env.SHOP_TG_BOT_ID, nonce: randomUUID(), ts: f.shop.now() },
    headers: { authorization: 'Bearer ' + env.SHOP_TG_SECRET } }, env)).body
  const post = (id, fields, generation = 1) => request({ type: 'update', generation, update: { update_id: id,
    channel_post: { chat: { id: -10099, type: 'channel' }, date: 1800000000, message_id: id, ...fields } } })
  assert.equal(ok(await post(1, { text: 'Блокнот' })).imported, true)
  assert.equal(ok(await post(1, { text: 'Блокнот' })).duplicate, true)
  assert.equal(ok(await post(2, { text: 'Книга' }, 2)).imported, false)
  assert.equal(ok(await post(3, { pinned_message: {} })).imported, false)
  assert.equal(ok(f.call('channel.list')).drafts.length, 1)
  assert.equal(ok(f.call('goods.list')).total, 0)
  assert.equal((await request({ type: 'mini', userId: chat.id, request: { action: 'session.get' } })).error.code, 'CHANNEL_CLOSED')
  assert.equal((await request({ type: 'update', update: { update_id: 4, message: { chat, from, text: '/start' } } })).error.code, 'CHANNEL_CLOSED')
})

test('Повторная подписка не возвращает прежние sent, unknown или отправку с запоздалым 429', async t => {
  const f = setup(t)
  await f.subscribe()
  await f.purchase()
  assert.equal((await f.inbox()).length, 1)
  await f.purchase()
  await telegram.pump(f.shop, { send: async () => { throw Error('lost') } })
  const id = f.status().items.find(row => row.state === 'unknown').id
  await f.purchase()
  await telegram.pump(f.shop, { send: async () => {
    await f.command('/stop')
    await f.subscribe()
    return { ok: false, error_code: 429, parameters: { retry_after: 1 } }
  } })
  f.advance(1100)
  assert.equal(f.status().unknown, 1)
  assert.equal(f.call('telegram.retry', { id, reason: 'Сверено', expectedState: 'unknown', expectedAttempts: 1 }).error?.code, 'INVALID_STATE')
  assert.equal(await telegram.pump(f.shop), 0)
  assert.deepEqual(await f.inbox(), [])
  await f.purchase()
  assert.equal((await f.inbox()).length, 1)
})

test('Поздний ответ 403 от старой подписки не отзывает новое согласие', async t => {
  const f = setup(t)
  await f.subscribe()
  await f.purchase()
  await telegram.pump(f.shop, { send: async () => {
    await f.command('/stop')
    await f.subscribe()
    return { ok: false, error_code: 403 }
  } })
  await f.purchase()
  assert.equal(await telegram.pump(f.shop), 1)
})

test('Неполный ответ транспорта не разрешает автоматический повтор или отзыв согласия', async t => {
  const f = setup(t)
  await f.subscribe()
  for (const error_code of [429, 403]) {
    await f.purchase()
    await telegram.pump(f.shop, { send: async () => ({ error_code }) })
  }
  assert.equal(f.status().unknown, 2)
  f.advance(61000)
  assert.equal(await telegram.pump(f.shop), 0)
  await f.purchase()
  assert.equal(await telegram.pump(f.shop), 1)
})

test('Длинные подстановки и несколько заявок не лишают покупателя ответа и кнопок', async t => {
  const f = setup(t)
  f.publish(c => {
    c.name = 'Л'.repeat(90)
    c.texts.bot['telegram.start'] = '{name}'.repeat(100)
    c.texts.bot['telegram.orderLine'] = 'А'.repeat(2150) + ' {number} {status}'
  })
  const greeting = (await f.command('/start')).reply
  assert.ok(greeting.text.length > 0 && greeting.text.length <= 4096)
  assert.equal(greeting.buttons[0][0].route, '#/catalog')
  const orders = [(await f.purchase()).order, (await f.purchase()).order]
  const reply = (await f.command('/orders')).reply
  assert.ok(reply.text.length <= 4096)
  for (const order of orders) assert.ok(reply.text.includes(order.number))
  assert.equal(reply.buttons.length, 3)
})

test('Two pumps, flood timer, bounded attempts, blocked users and manual reconciliation', async t => {
  const f = setup(t)
  await f.subscribe()
  await f.purchase()
  let calls = 0
  const limited = { send: async () => { calls++; return { ok: false, error_code: 429, parameters: { retry_after: 45 } } } }
  await Promise.all([telegram.pump(f.shop, limited), telegram.pump(f.shop, limited)])
  assert.equal(calls, 1)
  f.advance(44999)
  await telegram.pump(f.shop, limited)
  assert.equal(calls, 1)
  f.advance(1)
  for (let i = 0; i < 3; i++) {
    await telegram.pump(f.shop, limited)
    f.advance(45000)
  }
  assert.equal(f.status().failed, 1)
  assert.equal(calls, 4)
  const { id, attempts } = f.status().items[0]
  assert.equal(attempts, 4)
  const retry = { id, reason: 'Сверили журнал', expectedState: 'failed', expectedAttempts: attempts }
  assert.equal(f.call('telegram.retry', retry, { ...owner, role: 'seller', id: 'seller' }).error.code, 'FORBIDDEN')
  assert.equal(f.call('telegram.retry', { id, reason: '' }).error.code, 'VALIDATION')
  ok(f.call('telegram.retry', retry))
  await telegram.pump(f.shop, { send: async () => { throw Error('lost response') } })
  assert.equal(f.status().unknown, 1)
  assert.equal(await telegram.pump(f.shop), 0)
  assert.equal(f.status().items[0].attempts, 5)
  // An old tab still shows a definite failure. It never saw the duplicate warning.
  for (const stale of [retry, {id, reason: retry.reason}, {...retry, expectedState: 'unknown'},
    {...retry, expectedAttempts: 5}]) {
    assert.equal(f.call('telegram.retry', stale).error?.code, 'CONFLICT')
    assert.equal(f.status().unknown, 1)
    assert.equal(await telegram.pump(f.shop), 0)
  }
  ok(f.call('telegram.retry', {...retry, expectedState: 'unknown', expectedAttempts: 5}))
  await telegram.pump(f.shop, { send: async () => ({ ok: false, error_code: 403 }) })
  assert.equal(f.status().items[0].state, 'blocked')
  assert.equal(f.call('telegram.retry', retry).error.code, 'INVALID_STATE')
  await f.purchase()
  assert.equal(f.status().pending, 0)
  assert.equal(f.shop.db.prepare('SELECT count(*) n FROM telegram_attempts').get().n, 6)
})

test('Lost claim is safe to reclaim. Lost send is unknown and requires reconciliation', async t => {
  const f = setup(t)
  await f.subscribe()
  await f.purchase()
  const lost = ok(f.call('telegram.claim', {}, job))
  assert.ok(lost.id)
  assert.equal(ok(f.call('telegram.claim', {}, job)).id, undefined)
  f.advance(61000)
  const next = ok(f.call('telegram.claim', {}, job))
  assert.equal(next.id, lost.id)
  assert.notEqual(next.ticket, lost.ticket)
  assert.equal(ok(f.call('telegram.start', { ...lost, permitted: true }, job)).ready, false)
  assert.equal(ok(f.call('telegram.start', { ...next, permitted: true }, job)).ready, true)
  f.advance(61000)
  assert.equal(await telegram.pump(f.shop), 0)
  assert.equal(f.status().unknown, 1)
  assert.equal(ok(f.call('telegram.finish', { ...next, outcome: 'sent' }, job)).stale, true)
  assert.equal(f.status().unknown, 1)
})

test('Доступный повтор остаётся первым после сотни ошибок по отменённым броням', async t => {
  const f = setup(t)
  await f.subscribe()
  const fail = { send:async()=>({ok:false,error_code:400}) }
  await f.purchase()
  await telegram.pump(f.shop,fail)
  const first = f.status().items[0]
  for(let i=0;i<100;i++) {
    f.advance(1000)
    const {order} = await f.purchase()
    await telegram.pump(f.shop,fail)
    ok(f.call('order.change',{id:order.id,version:1,action:'cancel',reason:'Отмена'}))
    await telegram.pump(f.shop,{send:async()=>({ok:true})})
  }
  const summary = ok(f.call('telegram.status',{summaryOnly:true}))
  assert.deepEqual([summary.failed,summary.retryable,summary.items.length],[101,1,0])
  const pages = [0,100,200].map(offset=>ok(f.call('telegram.status',{offset})).items)
  assert.deepEqual(pages.map(items=>items.length),[100,100,1])
  assert.equal(new Set(pages.flat().map(item=>item.id)).size,201)
  assert.deepEqual(pages.flat().filter(item=>item.retryable),[first])
  assert.equal(pages[0][0].id,first.id)
  const request = {id:first.id,expectedAttempts:first.attempts,expectedState:first.state,reason:'Сверено'}
  ok(f.call('telegram.retry',request))
  assert.equal(f.call('telegram.retry',request).error.code,'INVALID_STATE')
})

test('An inventory correction, repricing and republishing do not create a new arrival', async t => {
  const f = setup(t)
  await f.subscribe()
  ok(await f.mini('saved.save',{query:{q:'Справочник'},notify:true}))
  let {product} = ok(f.call('goods.save',{product:{title:'Справочник',categoryId:'paper'}}))
  const change = (action,input) => {
    product=ok(f.call(action,{id:product.id,version:product.version,...input})).product
  }
  change('goods.price',{price:1000})
  change('goods.publish',{published:true})
  ok(f.call('stock.adjust',{variantId:product.id,action:'count',qty:2,reason:'Пересчёт'}))
  change('goods.price',{price:1100})
  change('goods.publish',{published:false})
  change('goods.publish',{published:true})
  assert.equal(f.status().pending,0)
  assert.deepEqual(ok(await f.mini('saved.list')).arrivals,[])
})

test('A cancelled order keeps its delivery history but cannot offer a manual retry', async t => {
  const f = setup(t)
  await f.subscribe()
  const { order } = await f.purchase()
  await telegram.pump(f.shop, {send:async()=>{throw Error('lost response')}})
  const old = f.status().items.find(row=>row.state==='unknown')
  assert.equal(old.retryable, true)
  ok(await f.mini('order.change',{id:order.id,version:order.version,action:'cancel',reason:'Отмена'}))
  const stale = f.status().items.find(row=>row.id===old.id)
  assert.equal(stale.state,'unknown')
  assert.equal(stale.retryable,false)
  assert.equal(stale.orderNumber,order.number)
  assert.deepEqual(Object.keys(stale).sort(),['at','attempts','id','orderNumber','retryable','state','type'])
  const input={id:old.id,expectedState:old.state,expectedAttempts:old.attempts,reason:'Сверка'}
  assert.equal(f.call('telegram.retry',input).error.code,'INVALID_STATE')
})

test('Cancel before a reminder, then revoke consent and do not resurrect old messages', async t => {
  const f = setup(t)
  await f.subscribe()
  const { order } = await f.purchase()
  f.advance(4 * 3600000)
  assert.equal(ok(f.call('trade.tick', {}, job)).reminded, 1)
  ok(await f.mini('order.change', { id: order.id, version: order.version, action: 'cancel', reason: 'Отмена' }))
  const items = await f.inbox()
  assert.equal(items.length, 1)
  assert.match(items[0].text, /отменена/)
  assert.equal(f.status().items.find(x => x.type === 'order.reminder').state, 'skipped')
  await f.purchase()
  await f.command('/stop')
  await f.subscribe()
  assert.equal(await telegram.pump(f.shop), 0)
  await f.purchase()
  ok(await f.update({ my_chat_member: { chat, new_chat_member: { status: 'kicked' } } }))
  assert.equal(await telegram.pump(f.shop), 0)
  assert.deepEqual(await f.inbox(), [])
})

test('Expired order before tick and unsupported event version are never sent', async t => {
  const f = setup(t)
  await f.subscribe()
  const { order } = await f.purchase()
  f.advance(86400001)
  assert.equal(await telegram.pump(f.shop), 0)
  assert.equal(f.status().items[0].state, 'skipped')
  assert.equal(ok(f.call('trade.tick', {}, job)).expired, 1)
  assert.equal((await f.inbox())[0].route, '#/order/' + order.id)
  assert.equal(f.status().items.filter(x => x.type === 'order.expired').length, 1)
  const ctx = f.shop.context(job)
  const record = { userId: ownId, type: 'order.changed', entityId: order.id, version: 100, data: { number: order.number } }
  assert.equal(telegram.enqueue(ctx, record), true)
  assert.equal(telegram.enqueue(ctx, record), false)
  assert.equal(telegram.enqueue(ctx, { ...record, type: 'order.unrecognized' }), false)
  assert.equal(await telegram.pump(f.shop), 0)
})

test('Saved search needs both consents. Pausing after the match suppresses delivery', async t => {
  const f = setup(t)
  await f.subscribe()
  const { search } = ok(await f.mini('saved.save', { query: { q: 'тетрадь' }, notify: true }))
  function stock(title) {
    const product = ok(f.call('goods.save', { product: { title, categoryId: 'paper', attrs: { format: 'A5' } } })).product
    const { id } = product
    ok(f.call('stock.adjust', { variantId: id, action: 'count', qty: 1, reason: 'Проверка наличия' }))
    const priced = ok(f.call('goods.price', { id, version: product.version, price: 1200 })).product
    ok(f.call('goods.publish', { id, version: priced.version, published: true }))
  }
  stock('Тетрадь в клетку')
  assert.equal(f.status().pending, 1)
  ok(await f.mini('saved.update', { id: search.id, paused: true }))
  assert.equal(await telegram.pump(f.shop), 0)
  ok(await f.mini('saved.update', { id: search.id, paused: false }))
  stock('Тетрадь в точку')
  const items = await f.inbox()
  assert.equal(items.length, 1)
  assert.match(items[0].text, /Тетрадь в точку/)
  assert.equal(items[0].route, '#/saved')
})

test('Policy change denies prior keys, direct routes, imports, deliveries, help and previous inbox', async t => {
  const f = setup(t)
  await f.subscribe()
  const { order, input, key, offer } = await f.purchase()
  assert.equal((await f.inbox()).length, 1)
  await f.purchase()
  const hidden = f.restrict()
  const denied = r => assert.deepEqual(r, { ok: false, error: { code: 'CHANNEL_CLOSED', details: {} } })
  denied(await f.mini('catalog.item', { seriesId: hidden.seriesId, variantId: hidden.id }))
  for (const action of ['session.get','catalog.search','catalog.item','catalog.alternatives','catalog.cart',
    'order.mine','order.get','saved.list','saved.save']) {
    denied(await f.mini(action, { id: order.id, variantId: offer.id, seriesId: offer.seriesId }))
  }
  denied(await f.mini('order.create', input, key))
  denied(await f.mini('order.recover', {}, key))
  denied(await f.mini('order.create', { ...input, lines: [...input.lines, { ...input.lines[0], variantId: hidden.id }] }))
  for (const text of ['/start','/help','/contact','/orders','/saved']) denied(await f.update({ message: { chat, from, text } }))
  denied(await f.update({ channel_post: { chat: { id: -10001, type: 'channel' }, text: 'Не импортировать' } }))
  denied(await f.local({ type: 'inbox' }))
  assert.equal(await telegram.pump(f.shop), 0)
  assert.equal(f.status().enabled, false)
  assert.equal(f.status().pending, 0)
  assert.equal(f.status().items.length, 2)
  assert.equal(ok(f.call('order.queue')).orders.length, 2)
  denied(await f.update({ message: { chat, from, text: '/stop' } }))
  assert.equal(f.shop.db.prepare('SELECT enabled FROM telegram_consent WHERE user_id=?').get(ownId).enabled, 0)
  const closed = setup(t, 'closed')
  denied(await closed.mini('session.get'))
})

test('MG · liquid requires a dedicated pilot and explicit Telegram opt-in', t => {
  const pilot = { https: true, market: 'MG', currency: 'MGA', termsVersion: 2, telegram: true, categories: ['liquid'] }
  for (const change of [{ market: 'ZZ' }, { categories: ['paper','liquid'] }, { categories: ['device'] }]) {
    assert.throws(() => setup(t, 'pilot', { ...pilot, ...change }), /категории пилота/)
  }
  assert.throws(() => createShop({ file: ':memory:', mode: 'pilot', pilot, cloud: {} }), /категории пилота/)
  for (const change of [{ telegram: false }, { categories: ['paper'] }]) {
    const f = setup(t, 'pilot', { ...pilot, ...change })
    assert.ok(!f.shop.context(owner).config.categories.some(cat => cat.id === 'liquid'))
  }
})

test('MG · bot and Mini App share orders for liquids with and without nicotine', async t => {
  const f = setup(t, 'pilot', { market: 'MG', currency: 'MGA', categories: ['liquid'] })
  const env = { SHOP_TG_BRIDGE: '1', SHOP_TG_BOT_ID: '7654321', SHOP_TG_SECRET: randomUUID() }
  const bridge = async data => (await telegram.handle({ shop: f.shop, path: '/bridge',
    body: { ...data, installId: f.shop.installId, botId: env.SHOP_TG_BOT_ID, nonce: randomUUID(), ts: f.shop.now() },
    headers: { authorization: 'Bearer ' + env.SHOP_TG_SECRET } }, env)).body
  const mini = (action, input = {}) => bridge({ type: 'mini', userId: chat.id, request: { action, input, key: randomUUID() } })
  for (const strength of ['0 мг', '20 мг']) {
    const { id } = ok(f.call('goods.save', { product: { categoryId: 'liquid', title: 'Образец ' + strength,
      attrs: { flavor: 'Яблоко', volume: '30 мл', strength } } })).product
    ok(f.call('stock.adjust', { variantId: id, action: 'count', qty: 2, reason: 'Проверка' }))
    ok(f.call('goods.price', { id, version: 1, price: 10000 }))
    ok(f.call('goods.publish', { id, version: 2, published: true }))
  }
  assert.equal((await mini('session.get')).error.code, 'CHANNEL_CLOSED')
  f.publish(config => { config.currency = 'MGA' })
  const { config } = ok(await mini('session.get'))
  assert.deepEqual(config.categories.map(cat => cat.id), ['liquid'])
  const command = async (text, id) => ok(await bridge({ type: 'update', update: { update_id: id, message: { chat, from, text } } })).reply
  assert.equal((await command('/start', 1)).buttons[0][0].route, '#/catalog')
  const { items } = ok(await mini('catalog.search', { inStock: true }))
  assert.deepEqual(items.map(item => item.variant.attrs.strength).sort(), ['0 мг', '20 мг'])
  const lines = items.map(({ variant: v }) => ({ variantId: v.id, price: v.price, version: v.version, qty: 1 }))
  const { order } = ok(await mini('order.create', { termsVersion: 2, contact, lines }))
  assert.ok((await command('/orders', 2)).text.includes(order.number))
  f.publish(config => { config.name = 'Новая редакция' })
  assert.equal((await mini('catalog.search')).error.code, 'CHANNEL_CLOSED')
})

test('Bridge requires a configured bot, service header, install, expiry and unique nonce', async t => {
  const f = setup(t, 'pilot')
  f.publish(config => { config.currency = 'EUR' })
  const env = { SHOP_TG_BRIDGE: '1', SHOP_TG_BOT_ID: '7654321', SHOP_TG_SECRET: randomUUID() }
  const body = { type: 'mini', botId: env.SHOP_TG_BOT_ID, userId: 912, nonce: 'tgcloud-212',
    ts: f.shop.now(), installId: f.shop.installId, request: { action: 'session.get' } }
  const bridge = (change = {}, secret = env.SHOP_TG_SECRET, cfg = env) => telegram.handle({ shop: f.shop,
    path: '/bridge', body: { ...body, ...change }, headers: { authorization: 'Bearer ' + secret } }, cfg)
  for (const change of [{ ts: body.ts - 60001 }, { ts: body.ts + 60001 }, { botId: '99' },
    { installId: 'unknown' }, { nonce: '' }]) assert.equal((await bridge(change)).status, 401)
  assert.equal((await bridge({}, randomUUID())).status, 401)
  assert.equal((await bridge({}, '', {})).status, 401)
  assert.equal((await bridge({ nonce: 'tgcloud-200' })).status, 403)
  const { id } = ok(f.call('goods.save', { product: { title: 'Дневник', categoryId: 'paper' } })).product
  ok(f.call('goods.price', { id, version: 1, price: 8500 }))
  ok(f.call('goods.publish', { id, version: 2, published: true }))
  assert.equal((await bridge()).status, 200)
  assert.equal((await bridge({ nonce: 'tgcloud-234', botId: '4321' }, env.SHOP_TG_SECRET,
    { ...env, SHOP_TG_BOT_ID: '4321' })).status, 401)
  assert.equal((await bridge()).status, 401)
  assert.equal((await bridge({ nonce: 'tgcloud-213', userId: -9 })).status, 401)
  assert.equal((await bridge({ nonce: 'tgcloud-214', type: 'inbox' })).status, 400)
  assert.equal((await f.mini('session.get')).error.code, 'CHANNEL_CLOSED')
})

test('Pilot transport uses the bound bot and buyer, never follows redirects or sends a contact', async t => {
  const f = setup(t, 'pilot')
  f.publish(config => { config.currency = 'EUR' })
  const { id } = ok(f.call('goods.save', { product: { title: 'Блокнот', categoryId: 'paper' } })).product
  ok(f.call('stock.adjust', { variantId: id, action: 'count', qty: 5, reason: 'Проверка' }))
  ok(f.call('goods.price', { id, version: 1, price: 13500 }))
  ok(f.call('goods.publish', { id, version: 2, published: true }))
  const env = { SHOP_TG_BRIDGE: '1', SHOP_TG_BOT_ID: '1234', SHOP_TG_SECRET: randomUUID(),
    SHOP_TG_TOKEN: '1234:' + randomUUID(), SHOP_TG_USERNAME: 'ExampleTestBot', SHOP_TG_DELIVERY: '1' }
  const bridge = async data => ok((await telegram.handle({ shop: f.shop, path: '/bridge',
    body: { ...data, installId: f.shop.installId, botId: env.SHOP_TG_BOT_ID, nonce: randomUUID(), ts: f.shop.now() },
    headers: { authorization: 'Bearer ' + env.SHOP_TG_SECRET } }, env)).body)
  const opt = await bridge({ type: 'update', update: { update_id: 1, message: { chat, from, text: '/notify' } } })
  await bridge({ type: 'update', update: { update_id: 2, callback_query: { id: 'consent', from,
    message: { chat }, data: opt.reply.buttons[0][0].data } } })
  const { order } = await bridge({ type: 'mini', userId: chat.id, request: { action: 'order.create',
    key: randomUUID(), input: { termsVersion: 2, contact, lines: [{ variantId: id, version: 3, qty: 1, price: 13500 }] } } })
  const sent = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    sent.push({ url, ...options })
    return { ok: true, json: async () => ({ ok: true, result: { message_id: 10 } }) }
  })
  for (const config of [{}, { ...env, SHOP_TG_DELIVERY: '0' }, { ...env, SHOP_TG_TOKEN: '5678:' + randomUUID() }]) {
    assert.equal(await telegram.pump(f.shop, { env: config }), 0)
  }
  assert.equal(sent.length, 0)
  assert.equal(await telegram.pump(f.shop, { env }), 1)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].url, 'https://api.telegram.org/bot' + env.SHOP_TG_TOKEN + '/sendMessage')
  assert.equal(sent[0].redirect, 'error')
  assert.equal(sent[0].body.includes(contact), false)
  const payload = JSON.parse(sent[0].body)
  assert.equal(payload.chat_id, chat.id)
  const link = new URL(payload.reply_markup.inline_keyboard[0][0].url)
  assert.equal(link.hostname, 't.me')
  assert.equal(Buffer.from(link.searchParams.get('startapp'), 'base64url').toString(), '#/order/' + order.id)
  const buy = () => bridge({ type: 'mini', userId: chat.id, request: { action: 'order.create',
    key: randomUUID(), input: { termsVersion: 2, contact, lines: [{ variantId: id, version: 3, qty: 1, price: 13500 }] } } })
  f.advance(1100)
  await buy()
  await buy()
  const next = ok(f.call('telegram.claim', {}, job))
  assert.ok(next.id)
  assert.equal(ok(f.call('telegram.claim', {}, job)).id, undefined)
  assert.equal(ok(f.call('telegram.start', { ...next, permitted: true }, job)).ready, true)
  f.advance(61000)
  assert.equal(await telegram.pump(f.shop, { env: {} }), 0)
  assert.equal(f.status().unknown, 1)
  assert.equal(f.status().pending, 1)
  assert.equal(sent.length, 1)
  f.advance(1100)
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: false, status: 502, json: async () => ({ ok: false, error_code: 429 })
  }))
  assert.equal(await telegram.pump(f.shop, { env }), 0)
  assert.equal(f.status().unknown, 2)
  assert.equal(f.status().pending, 0)
})

test('Reminder, amendment, agreement, dispatch and completion follow the same order and current version', async t => {
  const f = setup(t)
  await f.subscribe()
  const { order, input } = await f.purchase()
  const check = async type => {
    const sent = []
    const count = await telegram.pump(f.shop, { send: async msg => { sent.push(msg); return { ok: true } } })
    assert.equal(count, 1, type)
    assert.equal(sent[0].route, '#/order/' + order.id)
    assert.ok(sent[0].text.includes(order.number))
    assert.doesNotMatch(sent[0].text, /undefined|null|\{\w+\}/)
    assert.equal(f.status().items.find(row => row.type === type).state, 'sent')
  }
  await check('order.created')
  f.advance(4 * 3600000)
  ok(f.call('trade.tick', {}, job))
  await check('order.reminder')
  let version = order.version
  for (const [action, type, fields] of [
    ['amend', 'order.changed', { lines: [{ ...input.lines[0], qty: 2 }], consent: true, reason: 'Подтверждено' }],
    ['agree', 'order.agreed', { agreedAt: '2026-12-28T17:00:00Z' }],
    ['dispatch', 'order.dispatched', {}],
    ['complete', 'order.sold', { consent: true }]
  ]) {
    const next = ok(f.call('order.change', { id: order.id, version, action, ...fields })).order
    version = next.version
    await check(type)
  }
  assert.equal(f.status().items.length, 6)
})
