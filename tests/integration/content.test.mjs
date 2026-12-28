import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { client } from './client.mjs'
import { demo } from './server.mjs'

async function local(origin, body) {
  const response = await fetch(origin + '/local/telegram', {
    headers: { 'Content-Type': 'application/json', Origin: origin },
    method: 'POST', body: JSON.stringify(body)
  })
  return response.json()
}

test('Опубликованные тексты доходят до сайта, Mini App и бота, восстановление создаёт версию', async t => {
  const { origin, desk } = await demo(t)
  const first = await desk.call('settings.get')
  const config = structuredClone(first.published)
  const web = client(origin)
  const session = () => web.call('session.get')
  const mini = () => local(origin, { type: 'mini', request: { action: 'session.get', input: {}, key: randomUUID() } })
  const start = updateId => local(origin, { type: 'update', update: {
    update_id: updateId, message: {
      message_id: updateId, date: Math.floor(Date.now()/1000),
      chat: { id: 700000001, type: 'private' }, from: { id: 700000001, is_bot: false, first_name: 'Тест' },
      text: '/start', entities: [{ type: 'bot_command', offset: 0, length: 6 }]
    }
  } })
  assert.equal((await session()).config.name, config.name)
  assert.equal((await web.request('settings.get')).ok, false)
  config.name = 'Бумажный сад'
  config.texts.common['telegram.start'] += ' Привет из сада'
  const key = Object.keys(first.registry).find(k => k.startsWith('store.') &&
    first.registry[k].surfaces.includes('web') && first.registry[k].surfaces.includes('mini') &&
    first.registry[k].text === 'Корзина')
  assert.ok(key, 'Подписи навигации должны быть в редакторе')
  config.texts.web[key] = 'Мой набор'
  config.texts.mini[key] = 'К выдаче'
  const bad = structuredClone(config)
  bad.texts.common['telegram.order.created'] = 'Номер {несуществующий}'
  assert.equal((await desk.request('settings.preview', { config: bad })).ok, false)
  const preview = await desk.call('settings.preview', { config })
  assert.equal(preview.config.name, config.name)
  const draft = await desk.call('settings.save', { config, revision: first.revision })
  assert.equal((await session()).config.name, first.published.name)
  assert.doesNotMatch(JSON.stringify(await start(701)), /Привет из сада/)
  assert.equal((await desk.request('settings.save', { config, revision: first.revision })).error?.code, 'CONFLICT')
  const live = await desk.call('settings.publish', { revision: draft.revision, reason: 'Весенняя коллекция' })
  assert.equal((await session()).config.name, config.name)
  const fresh = await client(origin).call('session.get')
  assert.equal(fresh.config.texts.web[key], 'Мой набор')
  const embedded = await mini()
  assert.match(JSON.stringify(embedded), /К выдаче/)
  assert.match(JSON.stringify(await start(702)), /Привет из сада/)
  const restored = await desk.call('settings.restore', {
    version: first.published.version, revision: live.revision, reason: 'Восстановление'
  })
  assert.ok(restored.published.version > live.published.version)
  assert.equal((await session()).config.name, first.published.name)
  assert.doesNotMatch(JSON.stringify(await mini()), /К выдаче/)
  assert.doesNotMatch(JSON.stringify(await start(703)), /Привет из сада/)
})

test('Сотрудник теряет доступ сразу после отзыва. Вторая установка независима', async t => {
  const { origin, desk, password } = await demo(t)
  const other = await demo(t)
  const second = await other.desk.call('session.get')
  const first = await desk.call('session.get')
  assert.notEqual(second.installId, first.installId)
  const login = 'shop_seller'
  const pass = randomUUID() + 'Z0!'
  const { token } = await desk.call('team.invite', { login, role: 'seller', rights: [], password })
  const seller = client(origin, true)
  await seller.call('session.get')
  await seller.call('auth.accept', { login, token, password: pass })
  await seller.login(pass, login)
  await seller.call('order.queue')
  assert.equal((await seller.request('settings.get')).ok, false)
  const { users } = await desk.call('team.list')
  const employee = users.find(u => u.login === login)
  assert.ok(employee)
  assert.equal((await other.desk.call('team.list')).users.some(u => u.login === login), false)
  await desk.call('team.update', { id: employee.id, rights: [], active: false, password })
  assert.equal((await seller.request('order.queue')).ok, false)
})
