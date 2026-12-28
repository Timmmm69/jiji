// The web page and Mini App use the same controller and their own trusted transport.
export async function mount(root, ui) {
  const { start } = await import('./app.mjs')
  return start(root, ui)
}
