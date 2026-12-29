import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { collect } from '../../telegram/build.mjs'
import { createShop } from '../../server/core/index.mjs'
import * as telegram from '../../server/telegram/index.mjs'
import { serverlessTransport } from '../../public/mini/serverless.mjs'

// Load the actual deployment entry points without installing a package or
// contacting either Telegram or a server. Only the SDK boundary is replaced.
const sdk = { api: {}, kv: {}, fetch: (...args) => sdk.send(...args) }
globalThis.shopRuntimeFixture = sdk
const hooks = registerHooks({
  resolve(id, ctx, next) {
    if (id !== 'sdk') return next(id, ctx)
    return {
      shortCircuit: true,
      url: 'data:text/javascript,export const {api,kv,fetch}=globalThis.shopRuntimeFixture'
    }
  }
})
const { default: shopEndpoint } = await import('../../telegram/tgcloud/endpoints/shop.js')
const handlers = {}
for (const name of ['message', 'callback_query', 'channel_post', 'edited_channel_post', 'my_chat_member']) {
  handlers[name] = (await import('../../telegram/tgcloud/handlers/' + name + '.js')).default
}
hooks.deregister()
delete globalThis.shopRuntimeFixture

const session = { action: 'session.get' }
const user = { id: 700000099, is_bot: false, first_name: 'PRIVATE_FIELD' }
const ctx = () => ({ initData: { auth_date: Math.floor(Date.now() / 1000), user } })
const event = id => ({ update: { update_id: id } })
const chat = { id: user.id, type: 'private', username: 'PRIVATE_FIELD' }
const start = { message_id: 42, chat, from: user, date: 1781111111, text: '/start PRIVATE_FIELD' }
const callback = { id: 'cb42', from: user, data: 'help', message: start }

function fixture() {
  const cfg = {
    url: 'https://shop.invalid/bridge', installId: 'install', botId: '12345',
    botUsername: 'StationeryTestBot', secret: 'x'.repeat(40), sources: { '-10019': 4 }
  }
  let counter = 0
  const calls = [], messages = [], answers = []
  sdk.kv.get = async (key, options) => {
    assert.equal(key, 'shop.bridge')
    assert.deepEqual(options, { consistent: true })
    return cfg
  }
  sdk.kv.incr = async key => {
    assert.equal(key, 'shop.nonce')
    return ++counter
  }
  sdk.api.answerCallbackQuery = async ack => answers.push(ack)
  sdk.api.sendMessage = async message => messages.push(message)
  const mock = { cfg, calls, messages, answers, result: () => ({ status: 200, body: { ok: true, data: {} } }) }
  sdk.send = async (url, request) => {
    assert.equal(url, 'https://shop.invalid/bridge')
    assert.equal(request.method, 'POST')
    assert.equal(request.redirect, 'error')
    assert.equal(request.headers.Authorization, 'Bearer ' + cfg.secret)
    assert.equal(request.headers['Content-Type'], 'application/json')
    const body = JSON.parse(request.body)
    assert.equal(body.botId, cfg.botId)
    assert.equal(body.installId, cfg.installId)
    assert.ok(Math.abs(body.ts - Date.now()) < 60000)
    assert.doesNotMatch(request.body, /PRIVATE_FIELD/)
    calls.push(body)
    const result = await mock.result({
      path: '/bridge', body, headers: { authorization: request.headers.Authorization }
    })
    return {
      url, status: result.status, ok: result.status === 200,
      json: async () => result.body
    }
  }
  return mock
}

test('Mini App → SDK → /bridge → SQLite. Доверенный покупатель, повторы и закрытие канала', async t => {
  const f = fixture()
  let safe = true
  const goods = { schema: '', actions: {}, services: { channelSafe: () => safe,
    all: () => [{ id: 'v', published: true, kind: 'safe', categoryId: 'paper', price: 600, attrs: {} }] } }
  const shop = createShop({
    mode: 'pilot', file: ':memory:', ownerPassword: randomUUID(), modules: { goods, telegram },
    pilot: { market: 'ZZ', currency: 'EUR', termsVersion: 2, https: true, telegram: true, categories: ['paper'] }
  })
  t.after(() => shop.close())
  const owner = { id: 'owner', role: 'owner', channel: 'desk' }
  const config = shop.context(owner).config
  config.currency = 'EUR'
  for (const [action, input] of [
    ['settings.save', { config, revision: 1 }],
    ['settings.publish', { revision: 2, reason: 'Изолированная тестовая установка' }]
  ]) {
    const saved = shop.invoke(owner, { action, input, key: randomUUID() })
    assert.equal(saved.ok, true, JSON.stringify(saved.error))
  }
  f.cfg.installId = shop.installId
  const env = { SHOP_TG_BRIDGE: '1', SHOP_TG_BOT_ID: f.cfg.botId, SHOP_TG_SECRET: f.cfg.secret }
  f.result = req => telegram.handle({ ...req, shop }, env)
  const transport = serverlessTransport({
    initData: 'synthetic',
    Serverless: { call(name, request, done) {
      assert.equal(name, 'shop')
      shopEndpoint(request, ctx()).then(result => done(null, result))
    } }
  })
  const opened = await transport(session)
  assert.equal(opened.ok, true, JSON.stringify(opened.error))
  assert.equal(opened.data.actor.id, 'tg:' + user.id)
  assert.equal(opened.data.actor.channel, 'mini')
  assert.equal(opened.data.actor.role, 'buyer')
  assert.equal('csrf' in opened.data, false)
  const replay = await f.result({
    path: '/bridge', headers: { authorization: 'Bearer ' + f.cfg.secret }, body: f.calls[0]
  })
  assert.equal(replay.body.error.code, 'UNAUTHORIZED')
  await handlers.message(start, event(10))
  await handlers.message(start, event(10))
  assert.equal(f.messages.length, 1)
  assert.equal(f.messages[0].chat_id, user.id)
  const link = new URL(f.messages[0].reply_markup.inline_keyboard[0][0].url)
  assert.equal(link.origin, 'https://t.me')
  assert.equal(link.pathname, '/' + f.cfg.botUsername)
  assert.equal(Buffer.from(link.searchParams.get('startapp'), 'base64url').toString(), '#/catalog')
  // Losing the Bot API response must not lead to a second send on a repeated update.
  const send = sdk.api.sendMessage
  sdk.api.sendMessage = async message => {
    await send(message)
    throw new Error('PRIVATE_FIELD')
  }
  await assert.rejects(handlers.message(start, event(12)), { message: 'UPDATE_UNAVAILABLE' })
  await handlers.message(start, event(12))
  assert.equal(f.messages.length, 2)
  sdk.api.sendMessage = send
  // A real SDK error is reported without forwarding text, user profile, or description.
  await handlers.message({ ...start, text: '/notify' }, event(20))
  const data = f.messages.at(-1).reply_markup.inline_keyboard[0][0].callback_data
  await handlers.callback_query({ ...callback, id: 'yes', data }, event(21))
  const subscribed = () => shop.db.prepare('SELECT enabled FROM telegram_consent WHERE user_id=?').get('tg:' + user.id).enabled
  assert.equal(subscribed(), 1)
  sdk.api.sendMessage = async () => { throw { code: 403, description: 'PRIVATE_FIELD' } }
  await assert.rejects(handlers.message(start, event(22)), { message: 'UPDATE_UNAVAILABLE' })
  assert.equal(f.calls.at(-1).type, 'replyFailure')
  assert.equal(subscribed(), 0)
  sdk.api.sendMessage = async () => { throw { code: 429, parameters: { retry_after: 24 } } }
  const before = shop.now()
  await assert.rejects(handlers.message(start, event(23)), { message: 'UPDATE_RATE_LIMITED' })
  const resume = shop.db.prepare('SELECT resume_at FROM telegram_delivery').get().resume_at
  assert.ok(resume >= before + 24000)
  sdk.api.sendMessage = send
  const sent = f.messages.length
  await handlers.message(start, event(24))
  assert.equal(f.messages.length, sent)
  f.answers.length = 0
  safe = false
  assert.equal((await transport(session)).error.code, 'CHANNEL_CLOSED')
  await handlers.callback_query(callback, event(11))
  assert.equal(f.messages.length, sent)
  assert.deepEqual(f.answers, [{ callback_query_id: callback.id }])
  assert.equal(new Set(f.calls.map(x => x.nonce)).size, f.calls.length)
})

test('Telegram Serverless принимает время входа в секундах как строку цифр', async () => {
  const f = fixture()
  const { initData } = ctx()
  await shopEndpoint(session, { initData: { ...initData, auth_date: String(initData.auth_date) } })
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].userId, user.id)
})

test('Неверные контексты, чужие роли и команды отсекаются до вызова ядра', async () => {
  const f = fixture()
  const now = ctx().initData.auth_date
  for (const initData of [null, { user }, { user, auth_date: now - 3602 }, { user, auth_date: now + 120 },
    { user, auth_date: String(now - 3602) }, { user, auth_date: String(now + 120) },
    { user, auth_date: String(now) + 'x' }, { user, auth_date: [now] },
    { user: { id: '1' }, auth_date: now }, { user: { id: 1, is_bot: true }, auth_date: now }]) {
    assert.equal((await shopEndpoint(session, { initData })).error.code, 'UNAUTHORIZED')
  }
  for (const action of ['auth.login', 'order.queue', 'order.change', 'telegram.receive', 'constructor', 'settings.get']) {
    assert.equal((await shopEndpoint({ action, input: { action: 'agree' } }, ctx())).error.code, 'FORBIDDEN')
  }
  await handlers.message(start, {})
  await handlers.message({ ...start, chat: { ...chat, type: 'group' } }, event(10))
  await handlers.message({ ...start, from: { ...user, id: 22 } }, event(10))
  assert.equal(f.calls.length, 0)
  await shopEndpoint({ ...session, botId: '2', userId: 1, role: 'owner', url: 'https://other.invalid' }, ctx())
  assert.equal(f.calls[0].userId, user.id)
  assert.deepEqual(f.calls[0].request, { action: 'session.get', input: {} })
  const receipt = { action: 'order.recover', key: 'synthetic-creation-key', input: { abandon: false } }
  await shopEndpoint({ ...receipt, userId: 1 }, ctx())
  assert.equal(f.calls[1].userId, user.id)
  assert.deepEqual(f.calls[1].request, receipt)
})

test('При отказе KV, ошибке сети или подмене URL нет обходного вызова и вывода секрета', async () => {
  const f = fixture()
  for (const cfg of [null, { ...f.cfg, secret: '' }, { ...f.cfg, url: 'http://shop.invalid/bridge' },
    { ...f.cfg, url: 'https://shop.invalid/bridge?url=bad' }, { ...f.cfg, botUsername: 'x/otherbot' }]) {
    sdk.kv.get = async () => cfg
    assert.equal((await shopEndpoint(session, ctx())).error.code, 'CHANNEL_CLOSED')
  }
  assert.equal(f.calls.length, 0)
  sdk.kv.get = async () => { throw Object.assign(new Error(), { type: 'RATE_LIMITED', parameters: { retry_after: 12 } }) }
  assert.deepEqual((await shopEndpoint(session, ctx())).error, { code: 'RATE_LIMIT', details: { retryAfter: 12 } })
  await assert.rejects(handlers.message(start, event(10)), { message: 'UPDATE_RATE_LIMITED' })
  sdk.kv.get = async () => { throw Object.assign(new Error(), { type: 'LIMIT_EXCEEDED' }) }
  await assert.rejects(handlers.message(start, event(10)), { message: 'UPDATE_LIMIT_EXCEEDED' })
  assert.equal((await shopEndpoint(session, ctx())).error.code, 'UNAVAILABLE')
  sdk.kv.get = async () => f.cfg
  sdk.send = async () => { throw new Error(f.cfg.secret) }
  assert.deepEqual(await shopEndpoint(session, ctx()), { ok: false, error: { code: 'UNAVAILABLE' } })
  await assert.rejects(handlers.callback_query(callback, event(9)), { message: 'UPDATE_UNAVAILABLE' })
  assert.deepEqual(f.answers, [{ callback_query_id: callback.id }])
  assert.equal(f.messages.length, 0)
})

test('Разрешённые альбомы, правки и блокировка без данных профиля и идентификаторов загрузки', async () => {
  const f = fixture()
  const post = {
    message_id: 1, date: start.date, media_group_id: '88', caption: 'Блокнот',
    chat: { id: -10019, type: 'channel', title: 'PRIVATE_FIELD' },
    photo: [{ file_id: 'PRIVATE_FIELD' }], from: user
  }
  await handlers.channel_post({ ...post, chat: { ...post.chat, id: -10020 } }, event(21))
  await handlers.channel_post(post, event(22))
  await handlers.edited_channel_post({ ...post, edit_date: start.date + 1 }, event(23))
  await handlers.my_chat_member({ chat, from: user, new_chat_member: { status: 'kicked', user: { id: 12345, is_bot: true } } }, event(24))
  await handlers.my_chat_member({ chat, new_chat_member: { status: 'kicked', user } }, event(25))
  await handlers.channel_post({ ...post, caption: '', photo: undefined, pinned_message: {} }, event(26))
  await handlers.message({ ...start, text: '/stop@AnotherBot' }, event(27))
  await handlers.my_chat_member({ chat, from: user, new_chat_member: { status: 'kicked', user: { id: 88, is_bot: true } } }, event(28))
  assert.equal(f.calls.length, 3)
  assert.equal(f.calls[0].generation, 4)
  assert.equal(f.calls[0].update.channel_post.media_group_id, '88')
  assert.deepEqual(f.calls[0].update.channel_post.photo, [{ id: 'photo-1' }])
  assert.equal(f.calls[1].update.edited_channel_post.edit_date, start.date + 1)
  assert.deepEqual(f.calls[2].update.my_chat_member.new_chat_member, { status: 'kicked' })
  assert.equal(f.messages.length, 0)
})

test('SDK отвечает в исходный чат и допускает только собственные маршруты и короткие callback', async () => {
  const f = fixture()
  f.result = () => ({ status: 200, body: { ok: true, data: {
    answer: 'Открыто', reply: { text: 'Заявки', chat_id: 4, buttons: [[
      { text: 'Смотреть', route: '#/order/uuid_1' }, { text: 'Справка', data: 'help' },
      { text: 'Вне приложения', route: 'https://outside.invalid' }, { text: 'Лишнее', data: 'a'.repeat(65) }
    ]] }
  } } })
  await handlers.callback_query(callback, event(30))
  assert.deepEqual(f.answers, [{ callback_query_id: callback.id, text: 'Открыто' }])
  assert.equal(f.messages[0].chat_id, user.id)
  assert.deepEqual(f.messages[0].reply_markup.inline_keyboard, [[
    { text: 'Смотреть', url: 'https://t.me/' + f.cfg.botUsername + '?startapp=' + Buffer.from('#/order/uuid_1').toString('base64url') },
    { text: 'Справка', callback_data: 'help' }
  ]])
})

test('Подтверждение callback уходит до окончания отправки, отказ подтверждения не теряет ответ', async () => {
  const f = fixture()
  const events = []
  f.result = () => ({ status: 200, body: { ok: true, data: { reply: { text: 'Принято' } } } })
  sdk.api.answerCallbackQuery = async () => { events.push('ack'); throw Error('expired') }
  sdk.api.sendMessage = async () => events.push('send')
  await handlers.callback_query(callback, event(32))
  assert.deepEqual(events, ['ack', 'send'])
})

test('Сборка включает только нужные клиентские модули и закрытый набор обработчиков', async () => {
  const source = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
  const build = collect()
  const shared = build.get('public/shared/ui.mjs')
  assert.doesNotMatch(shared, /admin|desk|csrf|order\.queue|fetch\(/i)
  for (const path of ['public/store/account.mjs', 'public/store/checkout.mjs']) {
    assert.doesNotMatch(build.get(path), /auth\.|recovery|issueCode|copyCode/)
  }
  const encoded = Buffer.from(shared).toString('base64')
  const { createUI } = await import('data:text/javascript;base64,' + encoded)
  await assert.rejects(createUI({ surface: 'web' }), TypeError)
  await assert.rejects(createUI({ surface: 'mini' }), TypeError)
  const ui = await createUI({ surface: 'mini', transport: async ({ action }) => ({
    ok: true, data: action === 'session.get' ? { actor: { rights: ['buyer'] }, config: {} } : { action }
  }) })
  assert.equal((await ui.call('catalog.search')).action, 'catalog.search')
  await ui.refresh()
  assert.throws(() => collect(path => source(path) + (path === 'public/shared/ui.mjs' ? '\nvoid csrf' : '')),
    /веб-сессии/)
  assert.equal(JSON.parse(build.get('tgcloud.jsonc')).static.source, 'public')
  assert.match(build.get('public/index.html'), /telegram-web-app\.js\?65/)
  assert.match(build.get('public/index.html'), /\/mini\/serverless\.mjs/)
  assert.equal(build.has('public/store/app.mjs'), true)
  assert.equal(build.has('tgcloud/endpoints/shop.js'), true)
  for (const name of Object.keys(handlers)) assert.equal(build.has('tgcloud/handlers/' + name + '.js'), true)
  for (const path of build.keys()) assert.doesNotMatch(path, /local|demo|admin|desk|intake|fixtures|\.env/)
  for (const bad of ["import '../desk/index.mjs'", "import './other.mjs'", "import './demo.mjs'", "'/local/telegram'"]) {
    assert.throws(() => collect(path => path === 'public/store/index.mjs' ? bad : source(path)))
  }
})
