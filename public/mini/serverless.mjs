import { start } from './app.mjs'

function failed(code) {
  return { ok: false, error: { code } }
}

export function serverlessTransport(app, timeout = 30000) {
  return ({ action, input, key }) => new Promise(resolve => {
    if (!app?.initData || typeof app.Serverless?.call !== 'function') {
      resolve(failed('UNAUTHORIZED'))
      return
    }
    const timer = setTimeout(() => resolve(failed('UNAVAILABLE')), timeout)
    function complete(error, result) {
      clearTimeout(timer)
      if (!error) return resolve(result)
      if (error.type === 'UNAUTHORIZED' || error.status === 401) return resolve(failed('UNAUTHORIZED'))
      if (error.status === 429 || error.type === 'RATE_LIMITED') return resolve(failed('RATE_LIMIT'))
      if (error.type === 'ENDPOINT_ERROR' && typeof error.parameters?.code === 'string') {
        return resolve(failed(error.parameters.code))
      }
      resolve(failed('UNAVAILABLE'))
    }
    try {
      app.Serverless.call('shop', { action, input, key }, complete)
    } catch {
      complete({ type: 'UNAVAILABLE' })
    }
  })
}

if (typeof document !== 'undefined') {
  const app = window.Telegram?.WebApp
  try { app?.ready?.() } catch { /* The endpoint still checks whether this launch is valid. */ }
  start(serverlessTransport(app), app)
}
