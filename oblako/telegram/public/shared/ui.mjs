
const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const colors = { action: '--action', bg: '--bg', text: '--text', accent: '--accent', onAccent: '--on-accent' }
const hex = /^#[a-f\d]{6}$/i
const rgb = color => color.slice(1).match(/../g).map(part => parseInt(part, 16))

function luminance(channels) {
  const [r, g, b] = channels.map(channel => {
    const value = channel / 255
    return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4
  })
  return .2126 * r + .7152 * g + .0722 * b
}

function applyTheme(theme) {
  const style = globalThis.document?.documentElement?.style
  if (!style) return
  for (const [name, property] of Object.entries(colors)) {
    const color = styleValue(theme?.[name])
    if (color) style.setProperty(property, color)
    else style.removeProperty(property)
  }
  // A valid foreground/background pair need not have enough contrast after blending.
  const bg = rgb(styleValue(theme?.bg, '#f9f7f2'))
  const fg = rgb(styleValue(theme?.text, '#202821'))
  const background = luminance(bg)
  const legible = value => (Math.max(value, background) + .05) / (Math.min(value, background) + .05) >= 4.5
  const muted = fg.map((v, i) => Math.round(v * .77 + bg[i] * .23))
  const accent = rgb(styleValue(theme?.accent, '#235844'))
  style.setProperty('--muted', legible(luminance(muted)) ? 'rgb(' + muted.join(',') + ')' : 'var(--text)')
  style.setProperty('--ink-link', legible(luminance(accent)) ? 'var(--accent)' : 'var(--text)')
  const dark = background < luminance(fg)
  style.setProperty('--paper', dark ? 'black' : 'white')
  style.setProperty('color-scheme', dark ? 'dark' : 'light')
}

function styleValue(value, fallback) {
  return typeof value === 'string' && hex.test(value) ? value : fallback
}

function formatter({ locale }) {
  const options = { minimumFractionDigits: 0, maximumFractionDigits: 2 }
  const format = new Intl.NumberFormat(locale || 'ru-RU', options)
  return minor => {
    if (!Number.isSafeInteger(minor)) return '—'
    // Keep the last cent even at the upper end of the safe integer range.
    const digits = Math.abs(minor).toString().padStart(3, '0')
    return format.format((minor < 0 ? '-' : '') + digits.slice(0, -2) + '.' + digits.slice(-2))
  }
}

export async function createUI({ surface, transport, onRetire }) {
  if (surface !== 'mini') throw new TypeError('surface')
  if (surface === 'mini' && typeof transport !== 'function') throw new TypeError('transport')


  let identity = 0
  let retired = false
  let latest = 0

  const ui = {
    surface, call, refresh, t,
    can: right => ui.actor.rights.includes(right),
    escape: value => String(value ?? '').replace(/[&<>"']/g, char => escapes[char])
  }

  function t(key, vars = {}) {
    const texts = ui.config?.texts
    for (const dict of [texts?.[surface], texts?.common]) {
      if (dict && Object.hasOwn(dict, key) && typeof dict[key] === 'string') {
        return dict[key].replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
          (_, name) => Object.hasOwn(vars, name) ? String(vars[name] ?? '') : '')
      }
    }
    return ''
  }

  function failure(code = 'UNAVAILABLE', details) {
    const message = t('core.error.' + code) || t('core.error.UNAVAILABLE') ||
      (code === 'CHANNEL_CLOSED' ? 'Сервис закрыт.' : 'Не удалось получить ответ. Попробуйте ещё раз.')
    return Object.assign(new Error(message), { code, details })
  }

  async function call(action, input = {}, key = crypto.randomUUID(), signal) {
    if (retired) throw failure('UNAUTHORIZED')
    const expected = identity
    let result
    try {
      result = await transport({ action, input, key },signal)
    } catch {
      throw failure()
    }
    if (retired || (action !== 'session.get' && expected !== identity)) throw failure('UNAUTHORIZED')
    if (result?.ok === false && typeof result.error?.code === 'string') {
      throw failure(result.error.code, result.error.details)
    }
    if (result?.ok !== true || !Object.hasOwn(result, 'data')) throw failure()

    return result.data
  }

  async function refresh({ checkIdentity = false } = {}) {
    const generation = ++latest
    const session = await call('session.get')
    if (generation !== latest) return ui
    const { actor, installId, mode, config } = session ?? {}
    if (!Array.isArray(actor?.rights) || !config) throw failure()
    // The owner id is identical across shops. Never reuse a mounted editor or cart
    // with another shop's session, even if the server address hasn't changed.
    const actorChanged = checkIdentity && ui.actor &&
      (ui.actor.id !== actor.id || ui.actor.role !== actor.role || ui.actor.rights.join() !== actor.rights.join())
    if ((ui.installId !== undefined && ui.installId !== installId) || actorChanged) {
      retired = true

      try { onRetire?.(ui) } finally {
        globalThis.document?.getElementById?.('app')?.replaceChildren()
        globalThis.location?.reload()
      }
      throw failure('UNAUTHORIZED')
    }
    if (actor.id !== ui.actor?.id) identity++

    Object.assign(ui, { actor, installId, mode, config, money: formatter(config) })
    applyTheme(config.theme)
    return ui
  }

  return refresh()
}
