import assert from 'node:assert/strict'
import test from 'node:test'
import { createUI } from '../../public/shared/ui.mjs'

function session(role = 'buyer', csrf = 'first') {
  return {
    ok: true,
    data: {
      actor: { id: 'test-' + role, role, rights: { buyer: ['public', 'buyer'], guest: [], seller: ['public', 'desk', 'orders'] }[role] },
      installId: 'test', mode: 'demo', csrf,
      config: {
        locale: 'ru-RU', currency: null,
        theme: { bg: '#f9f7f2', text: '#202821', accent: '#235844', onAccent: '#ffffff' },
        texts: {
          common: { title: 'Общее', hint: '{_n} {suffix}', 'core.error.CONFLICT': 'Изменено' },
          mini: { title: 'Выбрано {n}' }
        }
      }
    }
  }
}

test('Mini uses only its supplied transport, preserves the retry key and exposes structured errors', async () => {
  await assert.rejects(createUI({ surface: 'mini' }), TypeError)
  const calls = []
  const transport = async request => {
    calls.push(request)
    if (request.action === 'session.get') return session()
    if (calls.length === 2) throw new Error('lost response')
    return { ok: false, error: { code: 'CONFLICT', details: { version: 2 } } }
  }
  const ui = await createUI({ surface: 'mini', transport })
  assert.equal(ui.t('title', { n: 0 }), 'Выбрано 0')
  assert.equal(ui.t('hint', { _n: '$&{suffix}' }), '$&{suffix} ')
  assert.equal(ui.t('constructor'), '')
  assert.equal(ui.t('missing'), '')
  assert.equal(ui.escape(`<b title="'">&`), '&lt;b title=&quot;&#39;&quot;&gt;&amp;')
  assert.equal(ui.money(18750), '187,50')
  assert.equal(ui.money(Number.MAX_SAFE_INTEGER).replace(/\s/g, ''), '90071992547409,91')
  assert.equal(ui.can('buyer'), true)
  assert.equal(ui.can('orders'), false)
  assert.deepEqual(Object.keys(calls[0]).sort(), ['action', 'input', 'key'])
  assert.match(calls[0].key, /^[a-f\d-]{36}$/)
  const write = () => ui.call('order.create', { qty: 2 }, 'repeat-key')
  await assert.rejects(write(), { code: 'UNAVAILABLE' })
  await assert.rejects(write(), { code: 'CONFLICT', message: 'Изменено', details: { version: 2 } })
  assert.deepEqual(calls[1], { action: 'order.create', input: { qty: 2 }, key: 'repeat-key' })
  assert.deepEqual(calls[1], calls[2])
})

test('Web and desk have separate routes and CSRF tokens, including after login', async t => {
  const seen = []
  let loggedIn = false
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { headers, method, mode, credentials, cache, body } = options
    assert.deepEqual([method, mode, credentials, cache], ['POST', 'same-origin', 'same-origin', 'no-store'])
    const { action, key } = JSON.parse(body)
    assert.ok(key)
    seen.push([url, action, headers['X-CSRF-Token']])
    if (action === 'auth.login') loggedIn = true
    const data = action !== 'session.get' ? { ok: true, data: { ok: true } } :
      url === '/api' ? session('buyer', 'web') : session(loggedIn ? 'seller' : 'guest', loggedIn ? 'new' : 'guest')
    return Response.json(data)
  })
  const web = await createUI({ surface: 'web' })
  const desk = await createUI({ surface: 'desk' })
  assert.equal(desk.can('public'), false)
  assert.equal(desk.can('desk'), false)
  assert.deepEqual(await desk.call('auth.login'), { ok: true })
  assert.equal(desk.can('desk'), true)
  assert.equal(desk.actor.role, 'seller')
  assert.equal(web.actor.role, 'buyer')
  assert.equal(web.t('title'), 'Общее')
  await desk.call('orders.list')
  await web.call('saved.list')
  assert.deepEqual(seen, [
    ['/api', 'session.get', undefined],
    ['/admin/api', 'session.get', undefined],
    ['/admin/api', 'auth.login', 'guest'],
    ['/admin/api', 'session.get', undefined],
    ['/admin/api', 'orders.list', 'new'],
    ['/api', 'saved.list', 'web']
  ])
})

test('Refresh updates the same UI, applies only known colors and ignores an older pending session', async t => {
  const vars = new Map()
  const style = { setProperty: (k, v) => vars.set(k, v), removeProperty: k => vars.delete(k) }
  globalThis.document = { documentElement: { style } }
  t.after(() => { delete globalThis.document })
  const pending = Promise.withResolvers()
  const next = session('seller')
  next.data.config.currency = 'EUR'
  next.data.config.theme = { bg: '#111111', text: '#eeeeee', accent: 'url(unsafe)' }
  const replies = [session(), pending.promise, next]
  const ui = await createUI({ surface: 'desk', transport: async () => replies.shift() })
  assert.equal(vars.get('--accent'), '#235844')
  assert.equal(vars.get('color-scheme'), 'light')
  const earlier = ui.refresh()
  assert.equal(await ui.refresh(), ui)
  pending.resolve(session())
  await earlier
  assert.equal(ui.can('orders'), true)
  assert.equal(ui.can('buyer'), false)
  assert.match(ui.money(100), /1,00\s*€/)
  assert.equal(vars.get('color-scheme'), 'dark')
  assert.equal(vars.has('--accent'), false)
  assert.equal(vars.get('--ink-link'), 'var(--text)')
  const lowContrast = session()
  lowContrast.data.config.theme = { text: '#767676', bg: '#ffffff', accent: '#ffffff' }
  replies.push(lowContrast)
  await ui.refresh()
  assert.equal(vars.get('--muted'), 'var(--text)')
})

test('A closed channel never returns an initialized UI', async () => {
  const transport = async () => ({ ok: false, error: { code: 'CHANNEL_CLOSED' } })
  await assert.rejects(createUI({ surface: 'mini', transport }), { code: 'CHANNEL_CLOSED' })
})

test('a different installation on the same origin requires a fresh mount even for the same owner', async t => {
  const reload=t.mock.fn()
  globalThis.location={reload}
  t.after(()=>{delete globalThis.location})
  const other=session('seller','other')
  other.data.installId='another'
  const replies=[session('seller'),other]
  const ui=await createUI({surface:'desk',transport:async()=>replies.shift()})
  await assert.rejects(ui.refresh(),{code:'UNAUTHORIZED'})
  assert.equal(ui.installId,'test')
  assert.equal(reload.mock.callCount(),1)
  await assert.rejects(ui.call('order.queue'),{code:'UNAUTHORIZED'})
})

test('a late response cannot reappear in the next session',async()=>{
  const pending=Promise.withResolvers()
  const replies=[session('seller'),pending.promise,{ok:true,data:{ok:true}},session('guest','new')]
  const ui=await createUI({surface:'desk',transport:async()=>replies.shift()})
  const read=ui.call('order.queue')
  await ui.call('auth.logout')
  pending.resolve({ok:true,data:{orders:[]}})
  await assert.rejects(read,{code:'UNAUTHORIZED'})
  assert.equal(ui.actor.role,'guest')
})

test('an external staff change retires the old editor, but sign-in in this tab stays mounted',async t=>{
  const retire=t.mock.fn()
  const replies=[session('guest'),{ok:true,data:{ok:true}},session('seller','logged-in'),session('guest','expired')]
  const ui=await createUI({surface:'desk',transport:async()=>replies.shift(),onRetire:retire})
  await ui.call('auth.login')
  assert.equal(retire.mock.callCount(),0)
  await assert.rejects(ui.refresh({checkIdentity:true}),{code:'UNAUTHORIZED'})
  assert.equal(retire.mock.callCount(),1)
  assert.equal(retire.mock.calls[0].arguments[0].actor.id,'test-seller')
  await assert.rejects(ui.call('order.queue'),{code:'UNAUTHORIZED'})
})
