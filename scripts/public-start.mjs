// The two distributable web entry points cannot open a private installation.
// Keep their module graphs independent of the optional local renderer.
export function publicStart(source) {
  const line = "  if (!desk && ui.mode === 'local') ui.localStore = await import('/store/local.mjs')"
  const result = source.replace(line, '')
  if (result === source || result.includes('/store/local.mjs')) {
    throw Error('Проверьте отделение локальной витрины от общей сборки.')
  }
  return result
}
