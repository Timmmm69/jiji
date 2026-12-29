const catalog = '#/catalog'
const routePattern = /^#\/(?:catalog|saved|cart|orders|help|invite\/[a-f0-9]{32}|order\/[\w-]{1,128}|item\/[\w-]{1,128}\/[\w-]{1,128})$/

export function isRoute(value) {
  return typeof value === 'string' && routePattern.test(value)
}

function decodeStart(value) {
  if (typeof value !== 'string' || !/^[\w-]{1,512}$/.test(value)) return catalog
  try {
    const route = atob(value.replaceAll('-', '+').replaceAll('_', '/'))
    return isRoute(route) ? route : catalog
  } catch {
    return catalog
  }
}

// Only navigation uses untrusted launch parameters. Identity is resolved by the endpoint.
// Consume fresh launch data before mounting, preserving the current route on reload.
export function openRoute(win, app) {
  const url = new URL(win.location.href)
  const start = url.searchParams.get('tgWebAppStartParam')
  const fresh = !url.hash || url.hash.startsWith('#tgWebApp')
  const param = start ?? (fresh ? app?.initDataUnsafe?.start_param : undefined)
  const current = url.hash.replace(/\?panel$/, '')
  const route = param != null ? decodeStart(param) : isRoute(current) ? current : catalog
  if (param != null && route === '#/saved') win.__jijiArrivals = true
  const state = param != null ? null : { ...win.history.state, panel: false }
  win.history.replaceState(state, '', url.pathname + route)
  return route
}

export function bindTelegram(win, app, theme) {
  if (!app) return () => {}
  const style = win.document.documentElement.style
  const use = (version, method, ...args) => {
    try { if (!version || app.isVersionAtLeast?.(version)) app[method]?.(...args) }
    catch { /* Clients without the optional bridge method still have native controls. */ }
  }
  use(null,'expand')
  function layout() {
    for (const side of ['top', 'bottom', 'left', 'right']) {
      const system = app.safeAreaInset?.[side] || 0
      const content = app.contentSafeAreaInset?.[side] || 0
      style.setProperty('--safe-' + side, 'calc(max(env(safe-area-inset-' + side +
        ', 0px), ' + system + 'px) + ' + content + 'px)')
    }
    if (app.viewportStableHeight > 0) style.setProperty('--mini-height', app.viewportStableHeight + 'px')
  }
  function chrome() {
    const palette = typeof theme === 'function' ? theme() : theme
    const bg = palette?.bg
    if (app.isVersionAtLeast?.('6.9') && /^#[a-f\d]{6}$/i.test(bg)) {
      use(null,'setHeaderColor',bg)
      use(null,'setBackgroundColor',bg)
      use('7.10','setBottomBarColor',/^#[a-f\d]{6}$/i.test(palette.surface) ? palette.surface : bg)
    }
  }
  layout()
  chrome()
  const events = { viewportChanged: layout, safeAreaChanged: layout,
    contentSafeAreaChanged: layout, themeChanged: chrome, activated: () => { layout(); chrome() } }
  for (const [name, handler] of Object.entries(events)) app.onEvent?.(name, handler)

  const button = app.isVersionAtLeast?.('6.1') && app.BackButton
  let confirmation = false, locked = false
  function adjust(event) {
    const {dirty=false,swipe=false} = event.detail || {}
    if (confirmation !== dirty) {
      confirmation = dirty
      use('6.2', dirty?'enableClosingConfirmation':'disableClosingConfirmation')
    }
    if (locked !== swipe) {
      locked = swipe
      use('7.7', swipe?'disableVerticalSwipes':'enableVerticalSwipes')
    }
  }
  win.addEventListener('shop:controls',adjust)
  let observer, visible
  function sync() {
    const next = win.location.hash !== catalog || !!win.history.state?.panel
    if (visible === next) return
    visible = next
    if (visible) button.show()
    else button.hide()
  }
  function back() {
    const state = win.history.state
    if (state?.panel || isRoute(state?.previous)) win.history.back()
    else if (win.location.hash !== catalog) {
      win.location.replace(win.location.hash.startsWith('#/order/') ? '#/orders' : catalog)
    }
  }
  if (button) {
    sync()
    button.onClick(back)
    win.addEventListener('popstate', sync)
    win.addEventListener('hashchange', sync)
    // pushState emits neither event. Watch store renders and dialog.open, including iOS WebViews.
    observer = new win.MutationObserver(sync)
    observer.observe(win.document.getElementById('app'), {
      childList: true, subtree: true, attributes: true, attributeFilter: ['open']
    })
  }
  return () => {
    win.removeEventListener('shop:controls',adjust)
    adjust({})
    if (button) {
      observer.disconnect()
      win.removeEventListener('popstate', sync)
      win.removeEventListener('hashchange', sync)
      button.offClick(back)
      button.hide()
    }
    for (const [name, handler] of Object.entries(events)) app.offEvent?.(name, handler)
  }
}
