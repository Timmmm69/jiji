import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const root = fileURLToPath(new URL('../', import.meta.url))
const modules = [
  'tgcloud.jsonc', 'tgcloud/endpoints/shop.js',
  'tgcloud/lib/access.js', 'tgcloud/lib/cloud-sign.js',
  'tgcloud/lib/bridge.js', 'tgcloud/lib/buttons.js', 'tgcloud/lib/runtime.js',
  'tgcloud/handlers/message.js', 'tgcloud/handlers/callback_query.js',
  'tgcloud/handlers/my_chat_member.js', 'tgcloud/handlers/channel_post.js',
  'tgcloud/handlers/edited_channel_post.js'
]
const jobs = ['tgcloud/lib/jobs.js', 'tgcloud/tasks/shop.js', 'tgcloud/tasks/continueShop.js']
const access = 'tgcloud/lib/cloud-access.js'
const assets = [
  'store/fonts/inter-cyrillic-wght-normal.woff2', 'store/fonts/inter-latin-wght-normal.woff2',
  'store/fonts/OFL.txt', 'store/fonts/SOURCE.txt',
  'mini/serverless.mjs', 'mini/launch.mjs', 'mini/app.mjs', 'mini/phone.mjs', 'store/checkout.css', 'mini/style.css',
  'shared/base.css', 'shared/ui.mjs', 'store/index.mjs', 'store/style.css'
]
const storeModules = new Set([
  './app.mjs', './art.mjs', './components.mjs', './model.mjs', './normalize.mjs',
  './catalog.mjs', './item.mjs', './checkout.mjs', './account.mjs', './gallery.mjs', './filters.mjs', './interaction.mjs',
  './methods.mjs', './fulfillment.mjs', './engagement.mjs'
])
const local = '<script type="module" src="/mini/local.mjs"></script>'
const hosted = '<script src="https://telegram.org/js/telegram-web-app.js?65"></script>\n' +
  '  <script type="module" src="/mini/serverless.mjs"></script>'

function read(path) {
  let file = root
  for (const component of path.split('/')) {
    file = join(file, component)
    if (lstatSync(file).isSymbolicLink()) throw new Error('Ссылка в дереве сборки: ' + path)
  }
  return readFileSync(file, path.endsWith('.woff2') ? null : 'utf8')
}

// Keep the shared client and controller, but cut the independent website's
// cookie transport and account recovery out of the hosted artifact. If the
// shared boundaries change, the check below fails rather than shipping them.
function client(path, source) {
  if (path === 'shared/ui.mjs') {
    return source
      .replace(/^const identityChanges = .+$/m, '')
      .replace(/^  if \(!\['web'.+$/m, "  if (surface !== 'mini') throw new TypeError('surface')")
      .replace(/^  (?:const endpoint = .+|let csrf|let lastQueue = .+)$/gm, '')
      .replace(/  async function send\(request(?:, signal)?\) \{[\s\S]*?(?=  async function call\()/, '')
      .replace('(transport ?? send)', 'transport')
      .replace(' || csrf !== session.csrf', '')
      .replace(/^ +(?:if \(identityChanges\.has\(action\)\) await refresh\(\)|csrf = (?:session\.csrf|undefined))$/gm, '')
  }
  if (path === 'store/account.mjs') {
    source = source.replace(/  s\.actions\.recovery=[\s\S]*?(?=  s\.copy=)/, '')
      .replace(/^  s\.actions\.copyCode=.*$/m, '')
  }
  if (path === 'store/engagement.mjs') {
    return source.replace("ui.mode==='demo'?external('/mini/bot.html','Открыть демо-бота'):''", "''")
  }
  if (path === 'store/account.mjs' || path === 'store/checkout.mjs') {
    // Remove the web-only recovery controls as well as their handlers.
    return source.replace(/\$\{(?:web|(?:s\.)?ui\.surface==='web')(?:&&!s\.local)?\?(?:s\.)?button\('recovery',[^\n}]+:''\}/g, '')
  }
  return source
}

// Explicit entry points only. Follow the store's local .mjs imports instead
// of copying a directory (it may also contain fixtures and unreferenced files).
export function collect(source = read, { cloud = false } = {}) {
  const files = new Map()
  for (const path of [...modules, ...(cloud ? jobs : [access])]) {
    const file = cloud && path === 'tgcloud/lib/access.js' ? access : path
    files.set(path, source('telegram/' + file))
  }
  const settings = JSON.parse(files.get('tgcloud.jsonc'))
  if (!cloud) {
    delete settings.schedules
  } else {
    if (!isDeepStrictEqual(settings.schedules, {
      'shop-minute': { task: 'shop', cron: '* * * * *', input: { v: 1 }, enabled: false }
    })) {
      throw new Error('Неизвестное расписание Telegram')
    }
    for (const [path, body] of files) {
      if (/\bBearer\b|api\.telegram\.org|allow_paid_broadcast|SHOP_TG_TOKEN|\bset(?:Interval|Timeout)\s*\(/i.test(body)) {
        throw new Error('Запрещённая операция в ' + path)
      }
    }
  }
  // Emit only the validated values, even if the input contained duplicate JSON keys.
  files.set('tgcloud.jsonc', JSON.stringify(settings, null, 2) + '\n')
  const html = source('public/mini/index.html')
  if (html.split(local).length !== 2) throw new Error('Неизвестная точка входа Mini App')
  files.set('public/index.html', html.replace(local, hosted))

  const paths = new Set(assets)
  for (const path of paths) {
    const body = client(path, source('public/' + path))
    if (path === 'shared/ui.mjs' && /\b(?:csrf|desk|admin|identityChanges|send|fetch)\b|\/api\b/i.test(body)) {
      throw new Error('В клиенте Mini App осталась зависимость от веб-сессии')
    }
    if (path.startsWith('store/') && /\b(?:recovery|issueCode|copyCode)\b/.test(body)) {
      throw new Error('В сборке Mini App осталось восстановление веб-сессии')
    }
    files.set('public/' + path, body)
    if (!path.endsWith('.mjs')) continue
    for (const [, specifier] of body.matchAll(/\b(?:from\s+|import\s*(?:\(\s*)?)['"]([^'"]+)['"]/g)) {
      const file = posix.join(posix.dirname(path), specifier)
      if (paths.has(file)) continue
      if (!path.startsWith('store/') || !storeModules.has(specifier)) {
        throw new Error('Неподдерживаемый импорт в ' + path)
      }
      paths.add(file)
    }
  }
  for (const [path, body] of files) {
    if (path.startsWith('public/') &&
        /\/local\/telegram|\/mini\/(?:demo|local|bot)\.|\/(?:desk|admin|intake)\/|auth\.(?:login|recovery|restore)|order\.queue|shop\.bridge|SHOP_TG_|TGCLOUD_TOKEN|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(body)) {
      throw new Error('Закрытые данные или локальный код в ' + path)
    }
  }
  return files
}

function ensureDirectory(path) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) mkdirSync(path)
  else if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Небезопасный каталог сборки')
}

// Refuse stale files instead of merging with a previous CLI checkout. In
// particular never read, copy, overwrite or delete the CLI's .tgcloud state.
function checkTree(dir, files, prefix = '') {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const key = prefix + entry.name
    const file = join(dir, entry.name)
    if (entry.isDirectory() && Array.from(files.keys()).some(path => path.startsWith(key + '/'))) {
      checkTree(file, files, key + '/')
    } else if (!entry.isFile() || !files.has(key) || lstatSync(file).nlink !== 1) {
      throw new Error('В dist/telegram есть посторонние файлы. Выберите чистую папку сборки.')
    }
  }
}

export function build(dir = join(root, 'dist', 'telegram'), source = read, options) {
  const files = collect(source, options)
  ensureDirectory(dirname(dir))
  ensureDirectory(dir)
  checkTree(dir, files)
  for (const [path, body] of files) {
    const file = join(dir, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, body, 'utf8')
  }
  return files.size
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log('dist/telegram — файлов: ' + build())
  console.log('dist/telegram-cloud — файлов: ' +
    build(join(root, 'dist', 'telegram-cloud'), read, { cloud: true }))
}
