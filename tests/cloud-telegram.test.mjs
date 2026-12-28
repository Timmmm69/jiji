import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { collect } from '../telegram/build.mjs'
import { bridge, bridgeSchema } from '../cloud/bridge.mjs'
import { createShop } from '../server/core/index.mjs'
import { randomUUID } from 'node:crypto'

// Execute exactly the modules in the cloud distribution. Only the platform
// module is synthetic. Any undeclared dependency makes the import fail.
const files = collect(undefined, { cloud: true })
const sdk = { kv: {}, tasks: {}, api: {}, fetch: (...args) => sdk.http(...args) }
sdk.InputFile=class InputFile{
  constructor(bytes,name,options){Object.assign(this,{bytes,name,options})}
}
globalThis.telegramCloudFixture = sdk
const hooks = registerHooks({
  resolve(id, ctx, next) {
    if (id === 'sdk') return {
      shortCircuit: true, url: 'data:text/javascript,export const {api,kv,tasks,fetch,InputFile}=globalThis.telegramCloudFixture'
    }
    if (id.startsWith('shop:') || ctx.parentURL?.startsWith('shop:')) {
      return { shortCircuit: true, url: new URL(id, ctx.parentURL).href }
    }
    return next(id, ctx)
  },
  load(url, ctx, next) {
    if (!url.startsWith('shop:')) return next(url, ctx)
    const source = files.get(new URL(url).pathname.slice(1))
    assert.ok(source, 'Отсутствующий модуль ' + url)
    return { format: 'module', source, shortCircuit: true }
  }
})
const load = async path => (await import('shop:/tgcloud/' + path + '.js')).default
const endpoint = await load('endpoints/shop')
const message = await load('handlers/message')
const minute = await load('tasks/shop')
const resume = await load('tasks/continueShop')
hooks.deregister()
delete globalThis.telegramCloudFixture

const time = 1800000000
const input = { v: 1 }
const context = (at = time) => ({ task: { name: 'shop', schedule: { name: 'shop-minute', time: at } } })
const buyer = { id: 700000099, is_bot: false, first_name: 'PRIVATE_FIELD' }
const mini = request => endpoint(request, { initData: { user: buyer, auth_date: time } })
const job = (id = 1) => ({
  id: 'notice-' + id, ticket: 'lease-' + id, text: 'Заявка принята', chatId: buyer.id + id,
  route: '#/order/order-' + id, label: 'Мои заявки', validUntil: Date.now() + 60000, more: false
})

function fixture(t) {
  let clock = time * 1000 + 1500
  t.mock.method(Date, 'now', () => clock)
  const cfg = { cloud: true, installId: 'shop-test', botId: '12345', botUsername: 'StationeryTestBot',
    url: 'https://shop.invalid/bridge', secret: 'x'.repeat(43), taskSecret: 'y'.repeat(43) }
  const calls = [], sends = [], queued = [], faults = []
  const counters = new Map(), nonces = new Set(), accepted = new Set()
  const mock = {
    cfg, calls, sends, queued, counters, tick: { more: false, delivery: true },
    advance: ms => { clock += ms },
    next: () => job(), finish: body => ({ state: body.outcome }),
    other: () => ({}),
    resume: async queue => {
      clock += queue.delay * 1000
      await resume(queue.input, { task: { name: queue.name, run_at: Math.floor(clock / 1000) } })
    }
  }
  const verify = (ok, message) => { if (!ok) faults.push(message) }
  t.after(() => assert.deepEqual(faults, []))
  const holds = new Map()
  sdk.kv.set = async (key, value) => holds.set(key, value)
  sdk.kv.compareAndSwap = async (key, expected, value) => {
    if (holds.get(key) === expected) holds.set(key, value)
  }
  sdk.kv.get = async (key, options) => {
    if (key.startsWith('shop.hold.')) return holds.get(key) ?? null
    verify(key === 'shop.bridge' && options.consistent === true, 'конфигурация')
    return cfg
  }
  sdk.kv.incr = async (key, size, options) => {
    verify(/^shop\.day\.\d+$/.test(key) && options.ttl === 172800, 'счётчик')
    const n = (counters.get(key) ?? 0) + size
    counters.set(key, n)
    return n
  }
  sdk.kv.add = async (key, value, options) => {
    verify(/^shop\.once\.minute-\d+\.[0-3]$/.test(key) && value === 1 && options.ttl === 180, 'повтор этапа')
    if (accepted.has(key)) return false
    accepted.add(key)
    return true
  }
  sdk.api.sendMessage = async msg => {
    sends.push(msg)
    return { message_id: sends.length, chat: { id: msg.chat_id } }
  }
  sdk.api.sendPhoto=sdk.api.sendMessage
  sdk.tasks.enqueue = async (name, input, { delay }) => queued.push({ name, input, delay })
  sdk.http = async (url, request) => {
    const { method, headers, body: raw, redirect } = request
    const body = JSON.parse(raw)
    calls.push(body)
    const task = body.type === 'task'
    const signature = createHmac('sha256', task ? cfg.taskSecret : cfg.secret)
      .update('shop-v1\nPOST\n' + cfg.url + '\n' + raw).digest('hex')
    verify(method === 'POST' && redirect === 'error' && url === cfg.url, 'адрес')
    verify(headers['X-Shop-Signature'] === signature && !headers.Authorization, 'подпись')
    verify(![cfg.secret, cfg.taskSecret, 'PRIVATE_FIELD'].some(s => JSON.stringify(request).includes(s)), 'утечка')
    verify(body.installId === cfg.installId && body.botId === cfg.botId && body.ts === Date.now(), 'привязка')
    verify(!nonces.has(body.nonce), 'nonce')
    nonces.add(body.nonce)
    if (task) {
      verify(body.startedAt === time * 1000 && body.runId === 'minute-' + time, 'время')
      verify(Number.isInteger(body.step) && body.step >= 0 && body.step <= 32, 'этап')
    }
    const data = !task ? mock.other(body) : body.action === 'tick' ? mock.tick :
      body.action === 'next' ? mock.next(body) : mock.finish(body)
    return { url, status: 200, ok: true, json: async () => ({ ok: true, data }) }
  }
  return mock
}

test('Сборки Telegram разделяют расписания, авторизацию и клиент', () => {
  const original = collect()
  assert.equal(JSON.parse(original.get('tgcloud.jsonc')).schedules, undefined)
  assert.deepEqual(JSON.parse(files.get('tgcloud.jsonc')).schedules, {
    'shop-minute': { task: 'shop', cron: '* * * * *', input, enabled: false }
  })
  for (const [path, source] of files) {
    if (path.startsWith('public/')) {
      assert.deepEqual(source, original.get(path))
      if (path.endsWith('.woff2')) {
        assert.ok(Buffer.isBuffer(source))
        assert.equal(source.toString('ascii',0,4),'wOF2')
        assert.deepEqual(source, readFileSync(new URL('../'+path,import.meta.url)))
      }
      assert.doesNotMatch(String(source), /shop\.bridge|taskSecret|X-Shop-Signature|\/bridge\b/)
    } else assert.doesNotMatch(source, /Bearer|allow_paid_broadcast|api\.telegram\.org|node:/)
    if (path.startsWith('tgcloud/tasks/')) assert.equal(original.has(path), false)
  }
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
  assert.throws(() => collect(path => read(path) + (path.endsWith('cloud-access.js') ? 'Bearer' : ''),
    { cloud: true }), /операция/)
  assert.throws(() => collect(path => path.endsWith('.jsonc') ? '{}' : read(path),
    { cloud: true }), /расписание/)
})

test('Сборка отклоняет самозапуск и любые изменения единственного расписания', () => {
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
  const source = 'telegram/tgcloud.jsonc'
  const config = JSON.parse(read(source))
  const minute = config.schedules['shop-minute']
  const changes = [{ enabled: true }, { enabled: undefined }, { enabled: 'false' },
    { enabled: 0 }, { enabled: null }, { cron: '0 * * * *' }, { task: 'continueShop' },
    { input: { v: 1, extra: true } }, { extra: true }]
  const invalid = changes.map(change => ({ 'shop-minute': { ...minute, ...change } }))
  invalid.push({ 'shop-minute': minute, second: minute })
  for (const schedules of invalid) {
    const modified = path => path === source ? JSON.stringify({ ...config, schedules }) : read(path)
    assert.throws(() => collect(modified, { cloud: true }), /расписание/)
  }
})

test('Облачная Mini App требует отдельные ключи и исключает подмену покупателя, ролей и задач', async t => {
  const f = fixture(t)
  const request = { action: 'session.get' }
  const settings = { ...f.cfg }
  for (const bad of [{ cloud: false }, { cloud: undefined }, { taskSecret: f.cfg.secret },
    { taskSecret: '' }, { secret: 'x'.repeat(42) }, { dailyLimit: 50001 }, { url: 'https://shop.invalid/bridge?' }]) {
    Object.assign(f.cfg, settings, { dailyLimit: undefined }, bad)
    assert.equal((await mini(request)).error.code, 'CHANNEL_CLOSED')
  }
  Object.assign(f.cfg, settings)
  for (const action of ['task', 'telegram.claim', 'telegram.finish', 'settings.get', 'auth.login', 'order.queue']) {
    assert.equal((await mini({ action })).error.code, 'FORBIDDEN')
  }
  assert.equal((await mini({ action: 'catalog.search', input: { q: 'я'.repeat(65536) } })).error.code, 'VALIDATION')
  assert.equal(f.calls.length, 0)
  assert.equal((await mini({ ...request, userId: 1, role: 'owner', type: 'task', url: 'PRIVATE_FIELD' })).ok, true)
  assert.equal(f.calls[0].userId, buyer.id)
  assert.equal(f.calls[0].type, 'mini')
  assert.deepEqual(f.calls[0].request, { action: 'session.get', input: {} })
})

test('Перенаправление или чрезмерный ответ не разрешают выдачу и отправку', async t => {
  const f = fixture(t)
  const http = sdk.http
  for (const change of [{ status: 307 }, { url: 'https://shop.invalid/other' },
    { headers: { get: () => '2097153' } }]) {
    sdk.http = async (...args) => ({ ...await http(...args), ...change })
    assert.equal((await mini({ action: 'session.get' })).error.code, 'UNAVAILABLE')
  }
  sdk.http = async (...args) => ({ ...await http(...args), status: 307 })
  await assert.rejects(message({ chat: { id: buyer.id, type: 'private' }, from: buyer,
    text: '/start', message_id: 7, date: time }, { update: { update_id: 17 } }), { message: 'UPDATE_UNAVAILABLE' })
  assert.equal(f.calls.length, 4)
  sdk.http = http
  f.next = () => ({ ...job(), text: 'я'.repeat(16500) })
  await assert.rejects(minute(input, context()), { message: 'TASK_UNAVAILABLE' })
  assert.equal(f.sends.length, 0)
})

test('Отписка переживает разрыв до записи. Повтор отчёта о 403 не повторяет прямой ответ', async t => {
  const f = fixture(t)
  const blocked = { chat: { id: buyer.id, type: 'private' }, from: buyer,
    text: '/stop PRIVATE_FIELD', message_id: 7, date: time }
  f.other = body => {
    if ([1, 3].includes(f.calls.length)) throw new Error('PRIVATE_FIELD')
    if (body.type === 'update') return { reply: { text: 'Уведомления отключены' }, generation: 6 }
    return { ok: true }
  }
  sdk.api.sendMessage = async msg => { f.sends.push(msg); throw { code: 403, description: 'PRIVATE_FIELD' } }
  await assert.rejects(message(blocked, { update: { update_id: 17 } }), { message: 'UPDATE_UNAVAILABLE' })
  assert.deepEqual(f.calls.map(b => b.type), ['update', 'update', 'replyFailure', 'replyFailure'])
  assert.deepEqual(f.calls[0].update, f.calls[1].update)
  assert.equal(f.calls[0].update.message.text, '/stop')
  assert.equal(f.calls[3].code, 403)
  assert.equal(f.sends.length, 1)
})

test('Старые, будущие и чужие команды, ручные контексты и ранние продолжения игнорируются', async t => {
  const f = fixture(t)
  for (const ctx of [undefined, {}, { task: { name: 'shop' } }, context(time - 120), context(time + 60),
    context(time - 1), { task: { name: 'shop', schedule: { name: 'other', time } } }]) {
    await minute(input, ctx)
  }
  await minute({ v: 2 }, context())
  for (const part of [1, -1, 0, 4, '2']) {
    await resume({ v: 1, time, part }, { task: { name: 'continueShop', run_at: part === 1 ? time + 15 : time } })
  }
  assert.equal(f.calls.length, 0)
  assert.equal(f.queued.length, 0)
  assert.equal(f.counters.size, 0)
})

test('Два совпавших запуска выбирают просроченную работу один раз. Пустая очередь обходится одним вызовом', async t => {
  const f = fixture(t)
  f.tick = { more: true, delivery: false }
  await Promise.all([minute(input, context()), minute(input, context())])
  assert.deepEqual(f.calls.map(b => b.action), ['tick'])
  assert.deepEqual(f.queued, [{ name: 'continueShop', input: { v: 1, time, part: 1 }, delay: 2 }])
  f.tick.more = false
  await f.resume(f.queued[0])
  await f.resume(f.queued[0])
  assert.deepEqual(f.calls.map(b => b.step), [0, 8])
  assert.equal(f.queued.length, 1)
})

test('Очередь разбита на короткие этапы. В SDK не передаются произвольные адреса, данные заявки и платные флаги', async t => {
  const f = fixture(t)
  let next = 0
  f.next = () => ({ ...job(++next), more: true, contact: 'PRIVATE_FIELD', allow_paid_broadcast: true })
  await minute(input, context())
  for (let i = 0; i < 3; i++) {
    assert.equal(f.sends.length, (i + 1) * 3)
    assert.deepEqual(f.queued[i], { name: 'continueShop', input: { v: 1, time, part: i + 1 }, delay: 2 })
    await f.resume(f.queued[i])
  }
  assert.equal(f.queued.length, 3)
  assert.equal(f.sends.length, 12)
  assert.equal(f.calls.length, 28)
  assert.equal(new Set(f.calls.map(b => b.step)).size, 28)
  assert.ok(f.calls.filter(b => b.action === 'finish').every(b => b.outcome === 'sent'))
  assert.doesNotMatch(JSON.stringify(f.sends), /PRIVATE_FIELD|contact|allow_paid_broadcast|ticket/)
  const first = f.sends[0]
  assert.equal(first.chat_id, buyer.id + 1)
  assert.equal(first.link_preview_options.is_disabled, true)
  const url = new URL(first.reply_markup.inline_keyboard[0][0].url)
  assert.equal(url.origin + url.pathname, 'https://t.me/' + f.cfg.botUsername)
  assert.equal(Buffer.from(url.searchParams.get('startapp'), 'base64url').toString(), '#/order/order-1')
})

const previewBytes=Buffer.from([255,216,255,...Array(80).fill(1),255,217])
const preview='data:image/jpeg;base64,'+previewBytes.toString('base64')

test('Облако передаёт в SDK только миниатюру совпадения, подпись и безопасные кнопки, повтор не выдаёт фото',async t=>{
  const f=fixture(t)
  const shop=createShop({file:':memory:',mode:'demo',now:Date.now})
  t.after(()=>shop.close())
  shop.seed()
  const owner={role:'owner',channel:'desk',id:'owner'}
  const c=shop.context(owner)
  c.db.exec(bridgeSchema)
  const cloud={context:actor=>({...shop.context(actor),cloud:{delivery:true,categories:['paper','tools']}})}
  const call=(action,input,actor=owner)=>{
    const result=shop.invoke(actor,{action,input,key:randomUUID()})
    assert.equal(result.ok,true,action)
    return result.data
  }
  const user={id:'tg:'+buyer.id,role:'buyer',channel:'mini'}
  c.db.prepare('INSERT INTO telegram_consent (user_id,enabled,at) VALUES(?,1,?)').run(user.id,c.now)
  call('saved.save',{query:{categoryId:'paper'},notify:true},user)
  const p=call('goods.save',{product:{title:'Заметки',categoryId:'paper',attrs:{format:'A5'}}}).product
  call('stock.adjust',{variantId:p.id,qty:3,action:'count',reason:'Пересчёт'})
  const {version}=call('goods.changeMedia',{id:p.id,version:p.version,scope:'variant',frames:[{image:preview,thumb:preview}],extras:[]})
  const price=call('goods.price',{id:p.id,version,price:100}).product
  call('goods.publish',{id:p.id,version:price.version,published:true})
  let claim
  const run=request=>bridge(cloud,{...request,nonce:randomUUID(),installId:c.installId,botId:f.cfg.botId,ts:c.now}).data
  f.next=request=>{claim=request;return run(request)}
  f.finish=run
  await minute(input,context())
  assert.equal(f.sends.length,1)
  const [msg]=f.sends
  assert.deepEqual(Object.keys(msg).sort(),['caption','chat_id','photo','reply_markup'])
  assert.ok(msg.photo instanceof sdk.InputFile)
  assert.deepEqual(Buffer.from(msg.photo.bytes),previewBytes)
  assert.equal(msg.photo.options.type,'image/jpeg')
  assert.match(msg.caption,/Заметки/)
  assert.equal(msg.chat_id,buyer.id)
  assert.match(msg.reply_markup.inline_keyboard[1][0].callback_data,/^hunt:p:/)
  assert.equal(f.calls.at(-1).outcome,'sent')
  assert.deepEqual(run(claim),{more:false,duplicate:true})
  assert.doesNotMatch(JSON.stringify(f.calls),/data:image|preview.jpg/)
})

test('Внешний URL, лишний размер, длинная подпись и чужой маршрут оставляют обычную текстовую отправку',async t=>{
  const f=fixture(t)
  const values=[{thumb:'https://outside.invalid/1.jpg'},{thumb:preview+'b'.repeat(4500)},
    {text:'Я'.repeat(1025)},{route:'#/order/o1'},{thumb:'data:image/jpeg;base64,/9j/invalid'}]
  f.next=()=>({...job(values.length),route:'#/saved',thumb:preview,...values.shift(),more:values.length>0})
  await minute(input,context())
  await f.resume(f.queued[0])
  assert.equal(f.sends.length,5)
  assert.ok(f.sends.every(msg=>msg.text&&!msg.photo&&!msg.thumb))
})

test('При 429 и потере ответа от sendPhoto нет немедленного повтора через sendMessage',async t=>{
  const f=fixture(t)
  f.next=()=>({...job(),attempt:1,route:'#/saved',thumb:preview})
  f.finish=body=>({state:body.outcome==='limited'?'pending':'unknown'})
  let attempts=0
  sdk.api.sendPhoto=async()=>{
    if(++attempts===1)throw {code:429,parameters:{retry_after:9}}
    throw new Error('timeout')
  }
  await minute(input,context())
  assert.equal(f.calls.at(-1).outcome,'limited')
  assert.equal(f.queued[0].delay,9)
  await f.resume(f.queued[0])
  assert.equal(f.calls.at(-1).outcome,'unknown')
  assert.equal(attempts,2)
  assert.equal(f.sends.length,0)
})

test('В окружении без метода sendPhoto сообщение отправляется текстом',async t=>{
  const f=fixture(t)
  delete sdk.api.sendPhoto
  f.next=()=>({...job(),route:'#/saved',thumb:preview})
  await minute(input,context())
  assert.equal(f.sends[0].text,job().text)
  assert.equal(f.calls.at(-1).outcome,'sent')
})

test('Пропущенная запись, истёкший срок, неверный чат и лишний маршрут не приводят к отправке', async t => {
  const f = fixture(t)
  const variants = [{ more: true }, { ...job(2), validUntil: Date.now(), more: true },
    { ...job(3), chatId: -12, more: true }, { ...job(4), route: 'https://other.invalid' }]
  f.next = () => variants.shift()
  await minute(input, context())
  await f.resume(f.queued[0])
  assert.equal(f.sends.length, 0)
  assert.deepEqual(f.calls.filter(b => b.action === 'finish').map(b => b.outcome), ['failed', 'failed', 'failed'])
})

test('После потери подтверждения повторяется только finish с прежним билетом и новым nonce', async t => {
  const f = fixture(t)
  let first = true
  f.finish = () => {
    if (!first) return { stale: true }
    first = false
    throw new Error('PRIVATE_FIELD')
  }
  await minute(input, context())
  await minute(input, context())
  assert.deepEqual(f.calls.map(b => b.action), ['tick', 'next', 'finish', 'finish'])
  const [a, b] = f.calls.slice(-2)
  assert.deepEqual({ ...a, nonce: b.nonce }, b)
  assert.equal(a.outcome, 'sent')
  assert.equal(f.sends.length, 1)
})

test('Сбой после выдачи билета не запускает вторую сетевую попытку и не печатает данные', async t => {
  const f = fixture(t)
  f.finish = () => { throw new Error('PRIVATE_FIELD') }
  await assert.rejects(minute(input, context()), { message: 'TASK_UNAVAILABLE' })
  await minute(input, context())
  assert.equal(f.sends.length, 1)
  assert.equal(f.calls.length, 4)
  assert.equal(f.queued.length, 0)
})

test('SDK отделяет блокировку и известный отказ от потери ответа, 5xx и несовпадения получателя', async t => {
  const f = fixture(t)
  let index = 0
  const failures = [403, 400, 408, 500, 'wrong', 'timeout']
  f.next = () => ({ ...job(++index), more: index < failures.length })
  sdk.api.sendMessage = async () => {
    const code = failures[index - 1]
    if (code === 'wrong') return { message_id: 16, chat: { id: 100 } }
    if (code === 'timeout') throw new Error('PRIVATE_FIELD')
    throw { code, description: 'PRIVATE_FIELD' }
  }
  await minute(input, context())
  await f.resume(f.queued[0])
  assert.deepEqual(f.calls.filter(b => b.action === 'finish').map(b => b.outcome),
    ['blocked', 'failed', 'unknown', 'unknown', 'unknown', 'unknown'])
})

test('429 останавливает выдачу. Короткая пауза создаёт один отложенный проход, длинная ждёт расписания', async t => {
  const f = fixture(t)
  let seconds = 9
  f.next = () => ({ ...job(seconds), more: true })
  sdk.api.sendMessage = async () => { throw { code: 429, parameters: { retry_after: seconds } } }
  f.finish = () => ({ state: 'pending' })
  await minute(input, context())
  assert.equal(f.calls.at(-1).outcome, 'limited')
  assert.equal(f.calls.at(-1).retryAfter, 9)
  assert.equal(f.queued[0].delay, 9)
  seconds = 100000
  await f.resume(f.queued[0])
  assert.equal(f.calls.at(-1).retryAfter, seconds)
  assert.equal(f.queued.length, 1)
  assert.equal(f.calls.length, 6)
})

test('Нехватка бюджета отключает выдачу до аренды, отказ KV не открывает запасной путь', async t => {
  const f = fixture(t)
  f.cfg.dailyLimit = 3
  await assert.rejects(minute(input, context()), { message: 'TASK_RATE_LIMITED' })
  assert.deepEqual(f.calls.map(b => b.action), ['tick'])
  assert.equal((await mini({ action: 'session.get' })).error.code, 'RATE_LIMIT')
  sdk.kv.get = async () => { throw { type: 'LIMIT_EXCEEDED', description: 'PRIVATE_FIELD' } }
  await assert.rejects(minute(input, context()), { message: 'TASK_LIMIT_EXCEEDED' })
  assert.equal(f.calls.length, 1)
  assert.equal(f.sends.length, 0)
})

test('При задержке SDK текущий этап прекращает выборку. Через две минуты старые задачи не отправляют', async t => {
  const f = fixture(t)
  const original = sdk.http
  sdk.http = async (...args) => {
    const response = await original(...args)
    f.advance(13000)
    return response
  }
  await minute(input, context())
  assert.deepEqual(f.calls.map(b => b.action), ['tick'])
  assert.equal(f.queued.length, 1)
  f.advance(120000)
  await f.resume(f.queued[0])
  assert.equal(f.calls.length, 1)
  assert.equal(f.sends.length, 0)
})
