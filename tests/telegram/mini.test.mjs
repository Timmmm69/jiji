import test from 'node:test'
import assert from 'node:assert/strict'
import { createUI } from '../../public/shared/ui.mjs'
import { openRoute, isRoute, bindTelegram } from '../../public/mini/launch.mjs'
import { serverlessTransport } from '../../public/mini/serverless.mjs'
import { demoTransport } from '../../public/mini/demo.mjs'
import { makeUpdate } from '../../public/mini/bot.mjs'
import { message } from '../../telegram/tgcloud/lib/buttons.js'

const startParam = route => Buffer.from(route).toString('base64url')

function windowAt(path) {
  const location = new URL(path, 'https://shop.invalid')
  return {
    location,
    history: {
      state: { previous: '#/help' },
      replaceState(state, _, url) {
        this.state = state
        location.href = new URL(url, location).href
      }
    }
  }
}

test('Mini: бот и приложение одинаково понимают startapp, цель расходуется ровно один раз', () => {
  for (const route of ['#/order/a-5', '#/item/series_7/v6', '#/saved', '#/cart', '#/orders', '#/help', '#/catalog']) {
    const reply = message(1, { text: 'Тест', buttons: [[{ text: 'Открыть', route }]] }, 'test_bot')
    const token = new URL(reply.reply_markup.inline_keyboard[0][0].url).searchParams.get('startapp')
    const win = windowAt('/?tgWebAppStartParam=' + token + '#/help')
    const app = { initDataUnsafe: { start_param: token } }
    assert.equal(openRoute(win, app), route)
    assert.equal(win.location.search, '')
    assert.equal(win.history.state, null)
    win.location.hash = '#/orders?panel'
    assert.equal(openRoute(win, app), '#/orders')
    assert.equal(win.history.state.panel, false)
    assert.equal(openRoute(windowAt('/#tgWebAppData=example'), app), route)
  }
})

test('Mini: навигация закрыта для внешних, исполняемых, вложенных и служебных адресов', () => {
  for (const value of ['https://example.invalid', '#/order/../admin', '#/item/one', '#/help?next=/',
    '#/desk', 'javascript:alert(1)', '#/order/%2e%2e', '#/order/id/sub', '#/order/' + 'a'.repeat(129)]) {
    assert.equal(isRoute(value), false)
    const win = windowAt('/mini/?tgWebAppStartParam=' + startParam(value))
    assert.equal(openRoute(win), '#/catalog')
    assert.equal(win.location.pathname, '/mini/')
  }
  assert.equal(openRoute(windowAt('/?tgWebAppStartParam=a')), '#/catalog')
})

test('Mini: Back закрывает панель, учитывает историю витрины и не выходит с прямой ссылки', () => {
  const win = windowAt('/#/catalog')
  const events = new Map(), native = new Map(), values = {}
  let click, observer, visible, destination, backCount = 0
  win.history.state = null
  win.history.back = () => { backCount++ }
  win.location.replace = route => { destination = route }
  win.addEventListener = (name, fn) => events.set(name, fn)
  win.removeEventListener = name => events.delete(name)
  win.document = { getElementById() {}, documentElement: { style: {
    setProperty(key, value) { values[key] = value }
  } } }
  win.MutationObserver = class {
    constructor(fn) { observer = fn }
    observe() {}
    disconnect() { observer = null }
  }
  const theme = { bg: '#f9f7f2' }
  let header
  const app = {
    safeAreaInset: { top: 24 }, contentSafeAreaInset: { top: 42 }, viewportStableHeight: 610,
    setHeaderColor: color => { header = color },
    isVersionAtLeast: () => true,
    onEvent: (name, fn) => native.set(name, fn), offEvent: name => native.delete(name),
    BackButton: {
      hide() { visible = false }, show() { visible = true },
      onClick(fn) { click = fn }, offClick(fn) { assert.equal(fn, click); click = null }
    }
  }
  for (let i = 0; i < 2; i++) {
    const dispose = bindTelegram(win, app, () => theme)
    assert.equal(header, theme.bg)
    theme.bg = i ? '#f9f7f2' : '#222222'
    native.get('activated')()
    assert.equal(header, theme.bg)
    assert.equal(visible, false)
    assert.match(values['--safe-top'], /24px.*42px/)
    app.viewportStableHeight = 705
    native.get('viewportChanged')()
    assert.equal(values['--mini-height'], '705px')
    win.history.state = { panel: true }
    observer()
    assert.equal(visible, true)
    click()
    win.history.state = { previous: '#/catalog' }
    win.location.hash = '#/help'
    observer()
    click()
    assert.equal(backCount, (i+1)*2)
    win.history.state = null
    win.location.hash = '#/order/one'
    events.get('popstate')()
    click()
    assert.equal(destination, '#/orders')
    win.location.hash = '#/catalog'
    dispose()
    assert.equal(visible, false)
    assert.equal(native.size + events.size, 0)
    assert.equal(observer, null)
    assert.equal(click, null)
  }
})

test('Mini: общий UI принимает конверт endpoint shop и не передаёт личность или данные входа', async () => {
  const sent = []
  const session = {
    actor: { id: 'tg:7', role: 'buyer', rights: ['buyer'], channel: 'mini' }, mode: 'pilot',
    installId: 'sample', config: { locale: 'ru-RU', texts: { mini: { title: 'Витрина' } } }
  }
  const transport = serverlessTransport({
    initData: 'synthetic',
    initDataUnsafe: { user: { id: 5 } },
    Serverless: { call(endpoint, request, complete) {
      sent.push([endpoint, request])
      complete(null, { ok: true, data: request.action === 'session.get' ? session : { ok: true } })
    } }
  })
  const ui = await createUI({ surface: 'mini', transport })
  assert.equal(ui.t('title'), 'Витрина')
  assert.equal(ui.actor.id, 'tg:7')
  const request = { action: 'order.change', input: { action: 'cancel' }, key: 'same-intent' }
  await ui.call(request.action, request.input, request.key)
  await transport({ ...request, actor: 'owner', initData: 'ignored', userId: 9 })
  assert.equal(sent[0][1].action, 'session.get')
  assert.deepEqual(sent.slice(1), [['shop', request], ['shop', request]])
})

test('Mini: нет SDK, нет проверенного входа, отказ платформы и таймаут без повтора', async () => {
  const request = { action: 'session.get' }
  const code = async app => (await serverlessTransport(app, 10)(request)).error.code
  assert.equal(await code(null), 'UNAUTHORIZED')
  assert.equal(await code({ initData: 'sample' }), 'UNAUTHORIZED')
  let calls = 0
  const app = { initData: '', Serverless: { call() { calls++ } } }
  assert.equal(await code(app), 'UNAUTHORIZED')
  assert.equal(calls, 0)
  app.initData = 'sample'
  assert.equal(await code(app), 'UNAVAILABLE')
  assert.equal(calls, 1)
  for (const [error, expected] of [
    [{ type: 'UNAUTHORIZED' }, 'UNAUTHORIZED'], [{ status: 429 }, 'RATE_LIMIT'], [{ type: 'RATE_LIMITED' }, 'RATE_LIMIT'],
    [{ type: 'ENDPOINT_ERROR', parameters: { code: 'CHANNEL_CLOSED' } }, 'CHANNEL_CLOSED'],
    [{ message: 'internal' }, 'UNAVAILABLE']
  ]) {
    app.Serverless.call = (_, __, complete) => complete(error)
    assert.equal(await code(app), expected)
  }
})

test('Демо: транспорт изолирован от cookie сайта, сообщения и callback используют одну личность', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({ json: async () => ({ ok: true }) }))
  const request = { action: 'session.get' }
  await demoTransport(request)
  const [path, options] = fetch.mock.calls[0].arguments
  assert.equal(path, '/local/telegram')
  assert.equal(options.credentials, 'omit')
  assert.equal(options.redirect, 'error')
  assert.equal(options.mode, 'same-origin')
  assert.deepEqual(JSON.parse(options.body), { type: 'mini', request })
  const { message } = makeUpdate('/start')
  const { callback_query: callback } = makeUpdate('Помощь', 'help')
  assert.equal(message.from.id, 700000001)
  assert.equal(callback.data, 'help')
  assert.equal(callback.from.id, message.from.id)
  assert.deepEqual(callback.message.chat, message.chat)
})
