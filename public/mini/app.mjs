import { createUI } from '../shared/ui.mjs'
import { bindTelegram, openRoute } from './launch.mjs'

export function blocked(code) {
  return code === 'CHANNEL_CLOSED' || code === 'UNAUTHORIZED' || code === 'FORBIDDEN'
}

export function unavailable(error, ui) {
  const closed = blocked(error?.code)
  const box = document.createElement('div')
  box.className = 'shop-start'
  const title = document.createElement('h1')
  title.textContent = closed ? (error.code === 'UNAUTHORIZED' ? 'Нужен новый вход' : 'Сервис закрыт.')
    : ui?.t('telegram.mini.offline') || 'Нет ответа от магазина'
  const message = document.createElement('p')
  message.role = 'alert'
  message.textContent = closed
    ? (error.code === 'UNAUTHORIZED' ? 'Откройте приложение заново в актуальной версии Telegram.' : 'Можно закрыть это окно.')
    : error?.code === 'RATE_LIMIT' ? 'Слишком много запросов. Подождите немного и попробуйте снова.'
      : ui?.t('core.error.UNAVAILABLE') || 'Проверьте подключение к сети и попробуйте снова.'
  box.append(title, message)
  if (!closed) {
    const retry = document.createElement('button')
    retry.type = 'button'
    retry.textContent = ui?.t('telegram.mini.retry') || 'Повторить'
    retry.addEventListener('click', () => location.reload())
    box.append(retry)
  }
  document.title = 'Магазин'
  // Detach the old tree so that even a late render cannot display stale products.
  const root = document.createElement('main')
  root.id = 'app'
  root.append(box)
  document.body.replaceChildren(root)
  title.tabIndex = -1
  title.focus()
}

export function guardCache() {
  window.addEventListener('pagehide', event => {
    if (event.persisted) document.body.hidden = true
  })
  window.addEventListener('pageshow', event => {
    if (event.persisted) location.reload()
  })
}

export async function start(send, app) {
  guardCache()
  let ui, unbind, unmount, stopped = false
  function stop(error) {
    if (stopped) return
    stopped = true
    document.removeEventListener('visibilitychange', verifyDialog)
    unavailable(error, ui)
    unbind?.()
    unmount?.()
  }
  // The shared storefront refreshes on return unless a modal is open.
  // Never keep a modal with old offers over a revoked or expired session.
  async function verifyDialog() {
    if (document.hidden || !document.querySelector('#app dialog[open]')) return
    try { await ui.refresh({ checkIdentity: true }) } catch (error) { stop(error) }
  }
  async function transport(request,signal) {
    if (stopped) return { ok: false, error: { code: 'CHANNEL_CLOSED' } }
    const result = await send(request,signal)
    if (blocked(result?.error?.code)) stop(result.error)
    return result
  }
  try {
    openRoute(window, app)
    ui = await createUI({ surface: 'mini', transport })
    if (app?.requestContact && app.isVersionAtLeast?.('6.9') !== false) {
      ui.requestPhone=async()=>{
        const {requestPhone}=await import('./phone.mjs')
        return requestPhone(ui,app)
      }
    }
    ui.haptic = kind => {
      if (!app?.isVersionAtLeast?.('6.1')) return
      try {
        if (kind === 'success') app.HapticFeedback?.notificationOccurred?.('success')
        else app.HapticFeedback?.selectionChanged?.()
      } catch { /* Feedback is optional. */ }
    }
    unbind = bindTelegram(window, app, () => ui.config.theme)
    document.addEventListener('visibilitychange', verifyDialog)
    document.title = ui.config.name
    const badge = document.getElementById('shop-demo')
    badge.hidden = ui.mode !== 'demo'
    if (!badge.hidden) badge.textContent = ui.t('store.demo')
    const { mount } = await import('../store/index.mjs')
    const root = document.getElementById('app')
    root.replaceChildren()
    unmount = await mount(root, ui)
    if (stopped) unmount?.()
  } catch (error) {
    stop(error)
  }
}
