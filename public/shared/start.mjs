import { createUI } from './ui.mjs'

const root = document.getElementById('app')
const surface = document.documentElement.dataset.surface
const desk = surface === 'desk'

// A history restore must recheck the active identity and channel before showing old data.
window.addEventListener('pagehide', event => {
  if (event.persisted) root.hidden = true
})
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload()
})

let ui, unmount, clearDrafts
try {
  ui = await createUI({ surface, onRetire(previous) {
    unmount?.()
    clearDrafts?.(previous)
  } })
  document.documentElement.dataset.mode = ui.mode
  if (!desk && ui.mode === 'local') ui.localStore = await import('/store/local.mjs')
  document.getElementById('shop-demo').hidden = ui.mode !== 'demo'
  const title = desk ? [ui.t('core.deskTitle'), ui.config.name] : [ui.config.name]
  document.title = title.filter(Boolean).join(' · ') || document.title
  const { mount } = desk ? await import('/desk/index.mjs') : await import('/store/index.mjs')
  if (desk) clearDrafts = (await import('/desk/products.mjs')).clearProductDrafts
  root.replaceChildren()
  unmount = await mount(root, ui)
  // The storefront checks its own session on resume. The desk must do so even
  // on the sign-in screen or in an idle editor with no periodic requests.
  if (desk) document.addEventListener('visibilitychange', () => {
    if (!document.hidden) ui.refresh({ checkIdentity: true }).catch(() => {
      // A temporary network failure must not discard an unsaved draft.
    })
  })
} catch (error) {
  const closed = error?.code === 'CHANNEL_CLOSED'
  const box = document.createElement('div')
  box.className = 'shop-start'
  const message = document.createElement('p')
  message.role = 'alert'
  message.textContent = closed ? 'Сервис закрыт.' :
    ui?.t('core.error.UNAVAILABLE') || 'Не удалось загрузить страницу. Проверьте подключение к сети.'
  box.append(message)
  if (!closed) {
    const retry = document.createElement('button')
    retry.type = 'button'
    retry.textContent = ui?.t('core.retry') || 'Повторить'
    retry.addEventListener('click', () => location.reload())
    box.append(retry)
  }
  root.replaceChildren(box)
}
