import { createUI } from '../shared/ui.mjs'
import { demoTransport, local } from './demo.mjs'
import { blocked, guardCache, unavailable } from './app.mjs'
import { isRoute } from './launch.mjs'
import { icon, logo } from '../store/art.mjs'

const from = { id: 700000001, is_bot: false, first_name: 'Демо' }
const chat = { id: from.id, type: 'private' }

function nextId() {
  return (crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff) || 1
}

export function makeUpdate(text, data) {
  const update_id = nextId()
  const meta = { chat, message_id: nextId(), date: Math.floor(Date.now() / 1000) }
  if (data != null) {
    return { update_id, callback_query: {
      id: String(update_id), from, data, chat_instance: String(chat.id),
      message: { ...meta, from: { id: 1, is_bot: true, first_name: 'Бот' }, text }
    } }
  }
  return { update_id, message: { ...meta, from, text } }
}

function element(tag, text, className) {
  const el = document.createElement(tag)
  if (text) el.textContent = text
  if (className) el.className = className
  return el
}

async function boot() {
  guardCache()
  const ui = await createUI({ surface: 'mini', transport: demoTransport })
  if (ui.mode !== 'demo') throw { code: 'CHANNEL_CLOSED' }
  const t = name => ui.t('telegram.mini.chat' + name)
  const root = document.querySelector('.chat')
  const find = selector => root.querySelector(selector)
  const form = find('form'), input = find('input')
  const status = find('[role=status]'), log = find('[role=log]'), repeat = find('#repeat')
  const list = find('#list'), menu = find('#menu'), refresh = find('#refresh')
  const submit = form.querySelector('button')
  const mobile = matchMedia('(max-width: 767px)')
  const seen = new Set()
  let previous, retry, busy = false
  document.title = t('Title') + ' · ' + ui.config.name
  find('h1').textContent = ui.config.name
  // logo and icon return local SVG from a fixed set. All editable text uses textContent.
  find('.mark').innerHTML = logo(ui.config.logo)
  for (const el of root.querySelectorAll('[data-label]')) el.textContent = t(el.dataset.label)
  menu.insertAdjacentHTML('afterbegin', icon('menu'))
  refresh.insertAdjacentHTML('afterbegin', `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M20 10a8 8 0 1 0-1 6M20 4v6h-6"/></svg>`)
  function toggle(open) {
    root.classList.toggle('choosing', open)
    menu.setAttribute('aria-expanded', String(open))
    log.inert = open
    if (open) list.querySelector('button')?.focus()
    else if (mobile.matches) menu.focus()
  }
  menu.addEventListener('click', () => toggle(!root.classList.contains('choosing')))
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && root.classList.contains('choosing')) toggle(false)
  })
  mobile.addEventListener('change', () => {
    if (root.classList.contains('choosing')) toggle(false)
  })
  find('nav').setAttribute('aria-label', t('Commands'))
  input.placeholder = t('Input')
  input.setAttribute('aria-label', t('Input'))
  log.setAttribute('aria-label', t('History'))
  const commands = { Start: 'catalog', Orders: 'orders', Search: 'search', Saved: 'saved',
    Help: 'help', Contact: 'paper', Notify: 'watch', Stop: 'minus' }
  for (const [name, glyph] of Object.entries(commands)) {
    if (name === 'Saved' && !ui.config.features.saved) continue
    const command = '/' + name.toLowerCase()
    const action = element('button', t(name))
    action.insertAdjacentHTML('afterbegin', icon(glyph))
    action.append(element('code', command))
    action.addEventListener('click', () => {
      if (busy) return
      if (mobile.matches) toggle(false)
      send(command)
    })
    list.append(action)
  }

  function show(text, rows = [], own = false, thumb) {
    const bubble = element('div', null, own ? 'outgoing' : 'incoming')
    if(typeof thumb==='string'&&thumb.startsWith('data:image/jpeg;base64,')){
      const img=document.createElement('img')
      img.src=thumb;img.alt='Фото товара';img.width=96
      bubble.append(img)
    }
    bubble.append(element('p', text))
    for (const row of rows) {
      const actions = element('div', null, 'actions')
      for (const button of row) {
        if (isRoute(button.route)) {
          const link = element('a', button.text)
          link.href = '/mini/' + button.route
          link.target = '_blank'
          link.rel = 'noopener noreferrer'
          link.title = t('NewTab')
          link.insertAdjacentHTML('beforeend', icon('next'))
          actions.append(link)
        } else if (button.data) {
          const action = element('button', button.text)
          action.addEventListener('click', () => send(button.text, button.data))
          actions.append(action)
        }
      }
      if (actions.childElementCount) bubble.append(actions)
    }
    log.append(bubble)
    log.scrollTop = Math.min(log.scrollHeight, bubble.offsetTop - 12)
  }

  function controls() {
    submit.disabled = busy || !input.value.trim()
    repeat.disabled = busy || (!previous && !retry)
    repeat.textContent = t(retry ? 'Retry' : 'Repeat')
    refresh.disabled = busy
    for (const button of root.querySelectorAll('#list button, .actions button'))
      button.setAttribute('aria-disabled', String(busy))
    log.setAttribute('aria-busy', String(busy))
  }
  input.addEventListener('input', () => { submit.disabled = busy || !input.value.trim() })
  async function dispatch(body) {
    if (busy || !body) return
    if (root.classList.contains('choosing')) toggle(false)
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 4
    const last = log.lastElementChild
    busy = true
    retry = null
    controls()
    status.classList.remove('failure')
    status.textContent = t('Pending')
    try {
      const result = await local(body)
      if (!result?.ok) throw result?.error
      const { duplicate, reply, answer, items } = result.data
      status.textContent = duplicate ? t('Duplicate') : answer || ''
      if (reply && !duplicate) show(reply.text, reply.buttons)
      if (items) {
        const unread = items.filter(item => !seen.has(item.id))
        if (!unread.length) status.textContent = t('Empty')
        for (const item of unread) {
          seen.add(item.id)
          show(item.text, [[{ text: t('Open'), route: item.route }],...(item.buttons||[])],false,item.thumb)
        }
      }
    } catch (error) {
      if (blocked(error?.code)) return unavailable(error)
      status.classList.add('failure')
      if (!error?.code || ['UNAVAILABLE','RATE_LIMIT','INTERNAL'].includes(error.code)) retry = body
      status.textContent = !error?.code || error.code === 'UNAVAILABLE' ? t('RetryInfo')
        : ui.t('core.error.' + error.code) || ui.t('core.error.UNAVAILABLE')
    } finally {
      busy = false
      controls()
      if (atBottom && last === log.lastElementChild) log.scrollTop = log.scrollHeight
    }
  }

  function send(text, data) {
    if (busy || !text) return
    show(text, [], true)
    previous = { type: 'update', update: makeUpdate(text, data) }
    return dispatch(previous)
  }
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (busy || !input.value.trim()) return
    send(input.value.trim())
    input.value = ''
    input.focus()
  })
  repeat.addEventListener('click', () => dispatch(retry || previous))
  refresh.addEventListener('click', () => dispatch({ type: 'inbox' }))
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden || !root.isConnected) return
    const version = ui.config.version
    try {
      await ui.refresh({ checkIdentity: true })
      if (version !== ui.config.version) location.reload()
    } catch (error) { unavailable(error, ui) }
  })
  document.querySelector('.shop-start').remove()
  root.hidden = false
  await send('/start')
}

if (typeof document !== 'undefined') boot().catch(error => unavailable(error))
