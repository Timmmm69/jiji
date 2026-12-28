import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { directory,openInstall } from './core/install.mjs'
import { createHttp } from './core/http.mjs'
import { createMetrics } from './core/metrics.mjs'

const env=process.env
const dir=directory()
const port=Number(env.PORT??3000)
if (!Number.isInteger(port)||port<0||port>65535) throw Error('Проверьте PORT.')
const shop=openInstall(dir)
const pilot=shop.mode==='pilot'
const metrics=createMetrics(join(dir,'shop.sqlite'),Number(env.SHOP_REQUEST_BUDGET)||0)
shop.metrics=metrics
const server=createHttp(shop,{metrics,bridge:pilot&&env.SHOP_TG_BRIDGE==='1',
  tls:pilot?{key:readFileSync(env.SHOP_TLS_KEY),cert:readFileSync(env.SHOP_TLS_CERT)}:undefined,
  origin:pilot?env.SHOP_ORIGIN:undefined})
let running,stopping=false
async function tick() {
  metrics.job()
  const reply=shop.invoke({id:'clock',role:'system',channel:'job'},{action:'trade.tick',key:randomUUID()})
  if (!reply.ok) throw Error('trade.tick: '+reply.error.code)
  try { await shop.adapter.pump(shop) }
  catch { console.error('Доставка временно недоступна.') }
}
await tick()
const timer=setInterval(()=>{
  if (running||stopping) return
  running=tick().catch(()=>console.error('Проверка сроков не завершена.')).finally(()=>{running=null})
  console.info(JSON.stringify(metrics.read()))
},60000)
timer.unref()
server.listen(port,pilot?env.SHOP_HOST??'127.0.0.1':'127.0.0.1',()=>{
  const base=pilot?env.SHOP_ORIGIN:'http://127.0.0.1:'+server.address().port
  console.log('Shop · '+shop.mode+' · '+base+'/admin')
  if (shop.mode==='demo') console.log(base+'/  '+base+'/mini/  '+base+'/mini/bot.html')
})
function stop() {
  if (stopping) return
  stopping=true
  clearInterval(timer)
  server.close(async()=>{await running;shop.close()})
}
process.on('SIGINT',stop)
process.on('SIGTERM',stop)
