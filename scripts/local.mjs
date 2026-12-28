// Private, loopback-only entry point. Not an entry point for any release bundle.
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer, createConnection } from 'node:net'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { createHttp } from '../server/core/http.mjs'
import { ensurePrivate } from '../server/core/install.mjs'
import { createMetrics } from '../server/core/metrics.mjs'
import { openLocal } from '../server/local.mjs'

const { values: args } = parseArgs({ options: {
  'test-dir': {type:'string'}, port: {type:'string'}, open: {type:'boolean'},
  new: {type:'boolean'}, stop: {type:'boolean'}
} })
const data = fileURLToPath(new URL('../.data/', import.meta.url))
const invoice = join(data,'source','invoice.xlsx')
const covers = join(data,'source','covers')
const requested = args.port === undefined ? undefined : Number(args.port)
if (requested !== undefined && (!Number.isInteger(requested) || requested < 0 || requested > 65535))
  throw Error('Укажите порт от 0 до 65535.')
if (args.new && (args.stop || args['test-dir'])) throw Error('Выберите один режим запуска.')
const runs = join(data,'replays')
if (args.new) ensurePrivate(runs)
const dir = args.new ? mkdtempSync(join(runs,'test-')) : resolve(args['test-dir'] || join(data,'local'))
const passwordFile = join(dir,'owner.txt')
const portFile = join(dir,'port.txt')
const dbFile = join(dir,'shop.sqlite')

function secret() {
  if (!existsSync(passwordFile)) {
    if (existsSync(dbFile)) throw Error('У действующей базы нет файла пароля. Пароль не изменён.')
    try {
      writeFileSync(passwordFile,randomBytes(18).toString('base64url'),{mode:0o600,flag:'wx'})
    } catch (err) { if (err.code !== 'EEXIST') throw err }
  }
  return readFileSync(passwordFile,'utf8').trim()
}

function ready(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Проверьте порт магазина.')
  const url = 'http://127.0.0.1:' + port
  console.log('Витрина  ' + url + '/\nПродавец ' + url + '/admin')
  console.log('Логин    owner\nПароль   ' + passwordFile)
  if (args.open && process.platform === 'win32') {
    execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      "Start-Process '" + url + "/'"],{windowsHide:true},error=>{
        if (error) console.warn('Откройте адрес витрины в браузере.')
      })
  }
}

// One instance per data directory. No control actions or passwords over HTTP.
// Windows cleans up named pipes on process exit, even after a console is closed.
async function control(path, stop) {
  const client = createConnection(path)
  client.setTimeout(10000,()=>client.destroy(Error('Запуск ещё не завершён. Повторите чуть позже.')))
  try {
    await once(client,'connect')
    client.write(stop ? 'stop' : 'port')
    const [answer] = await once(client,'data')
    return answer.toString()
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ECONNREFUSED') return null
    throw err
  } finally { client.destroy() }
}

async function run() {
  if (args.stop && !existsSync(passwordFile)) return console.log('Магазин уже остановлен.')
  ensurePrivate(dir)
  const ownerPassword = secret()
  const key = createHash('sha256').update(realpathSync(dir)).update(ownerPassword).digest('hex')
  const pipe = process.platform === 'win32' ? '\\\\.\\pipe\\shop-' + key : '\0shop-' + key
  const previous = await control(pipe,args.stop)
  if (args.stop) return console.log(previous === 'closed' ? 'Магазин остановлен.' : 'Магазин уже остановлен.')
  if (previous) return ready(Number(previous))

  let shop, server, timer, closing
  const started = Promise.withResolvers()
  function close() {
    closing ??= new Promise(resolve=>{
      clearInterval(timer)
      const finish = () => {
        shop?.close()
        if (lock.listening) lock.close()
        resolve()
      }
      if (!server?.listening) return finish()
      // Chromium may have a preconnected socket which has never sent headers.
      // Finish pending requests first, then release unused connections as well.
      server.close(()=>{ clearTimeout(drain); finish() })
      const drain = setTimeout(()=>server.closeAllConnections(),1500)
      drain.unref()
    })
    return closing
  }
  const lock = createServer(socket=>{
    socket.on('error',()=>socket.destroy())
    socket.setTimeout(10000,()=>socket.destroy())
    socket.once('data',async command=>{
      const port = await started.promise
      if (command.toString() === 'stop') {
        await close()
        socket.end('closed')
      } else socket.end(closing ? 'closed' : String(port))
    })
  })
  try {
    lock.listen(pipe)
    await once(lock,'listening')
    shop = await openLocal({dir,invoice,covers,ownerPassword})
    if (shop.mode !== 'local') throw Error('Для проверки нужна отдельная локальная установка.')
    const metrics = createMetrics(dbFile)
    shop.metrics = metrics
    function tick() {
      metrics.job()
      const result = shop.invoke({id:'clock',role:'system',channel:'job'},{action:'trade.tick',key:randomUUID()})
      if (!result.ok) throw Error('Проверка сроков заявок не выполнена.')
    }
    tick()
    server = createHttp(shop,{metrics})
    const saved = existsSync(portFile) ? Number(readFileSync(portFile,'utf8')) : 0
    const port = requested ?? (Number.isInteger(saved) && saved>0 && saved<=65535 ? saved : 0)
    const listen = port => { server.listen(port,'127.0.0.1'); return once(server,'listening') }
    try { await listen(port) } catch (err) {
      if (err.code !== 'EADDRINUSE' || requested !== undefined) throw err
      await listen(0)
    }
    const bound = server.address().port
    writeFileSync(portFile,String(bound))
    timer = setInterval(()=>{ try { tick() } catch (err) { console.error(err.message) } },60000)
    process.once('SIGINT',()=>close())
    process.once('SIGTERM',()=>close())
    started.resolve(bound)
    ready(bound)
    console.log('Локальная проверка. Для остановки нажмите Ctrl+C.')
  } catch (error) {
    started.resolve(null)
    await close()
    if (error.code !== 'EADDRINUSE' || server) throw error
    const port = await control(pipe,false)
    if (!port) throw error
    ready(Number(port))
  }
}
await run()
