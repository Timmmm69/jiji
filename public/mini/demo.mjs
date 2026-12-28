export async function local(body) {
  const response = await fetch('/local/telegram', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error',
    body: JSON.stringify(body), signal: AbortSignal.timeout?.(30000)
  })
  return response.json()
}

export function demoTransport(request) {
  return local({ type: 'mini', request })
}
