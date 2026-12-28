export async function local(body,signal) {
  const response = await fetch('/local/telegram', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error',
    body: JSON.stringify(body), signal: signal && AbortSignal.any && AbortSignal.timeout ?
      AbortSignal.any([signal,AbortSignal.timeout(30000)]) : signal || AbortSignal.timeout?.(30000)
  })
  return response.json()
}

export function demoTransport(request,signal) {
  return local({ type: 'mini', request },signal)
}
