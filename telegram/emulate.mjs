// One process and a fresh in-memory demo. No credentials, no public interface.
import { createShop } from '../server/core/index.mjs'
import { createHttp } from '../server/core/http.mjs'
import { pump } from '../server/telegram/index.mjs'

const port = Number(process.env.PORT ?? 0)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('Укажите свободный порт от 1 до 65535 либо 0.')
const shop = createShop({ file: ':memory:', mode: 'demo' })
shop.seed()
const server = createHttp(shop)
let running, timer
function processDue() {
  if (running) return
  const tick = shop.invoke({ id: 'clock', role: 'system', channel: 'job' },
    { action: 'trade.tick', key: crypto.randomUUID() })
  if (!tick.ok) console.warn('Не удалось проверить сроки заявок.')
  running = pump(shop).catch(() => console.warn('Не удалось проверить сообщения.')).finally(() => { running = null })
}
server.listen(port, '127.0.0.1', () => {
  const origin = 'http://127.0.0.1:' + server.address().port
  console.log('Демо · Данные хранятся до остановки процесса.')
  console.log('Бот', origin + '/mini/bot.html')
  console.log('Mini App', origin + '/mini/')
  timer = setInterval(processDue, 60000)
})
function close() {
  clearInterval(timer)
  server.close(async () => { await running; shop.close() })
}
process.once('SIGINT', close)
process.once('SIGTERM', close)
