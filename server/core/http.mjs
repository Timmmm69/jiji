import { createServer } from 'node:http'
import { createServer as secureServer } from 'node:https'
import { readFile,realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { extname,resolve,sep } from 'node:path'
import { dispatch, headers, statuses } from './api.mjs'
import { fail, Failure, allowChannel } from './access.mjs'

const root=fileURLToPath(new URL('../../public/',import.meta.url))
const types={'.html':'text/html','.mjs':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}
const storeFonts=/^\/store\/fonts\/(?:inter-(?:cyrillic|latin)-wght-normal\.woff2|OFL\.txt|SOURCE\.txt)$/
const kb=1024
const job={id:'clock',role:'system',channel:'job'}
function json(res,body,status=body.ok?200:statuses[body.error?.code]??500) {
  const bytes=JSON.stringify(body)
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
  res.end(bytes)
}
async function readBody(req,desk) {
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(req.headers['content-type']||'')||req.headers['content-encoding']) fail('VALIDATION')
  const limit=desk?6144*kb:512*kb
  if (Number(req.headers['content-length'])>limit) fail('VALIDATION',{field:'body',reason:'size'})
  const parts=[]
  let size=0
  for await (const data of req.iterator({destroyOnReturn:false})) {
    size+=data.length
    if (size>limit) fail('VALIDATION',{field:'body',reason:'size'})
    parts.push(data)
  }
  let body
  try { body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts))) }
  catch { fail('VALIDATION',{field:'body',reason:'json'}) }
  if (body===null||Array.isArray(body)||typeof body!=='object') fail('VALIDATION')
  if (size>512*kb&&body.action!=='receipt.preview') fail('VALIDATION',{field:'body',reason:'size'})
  return body
}
function localOpen(shop) {
  return shop.mode==='demo'&&allowChannel(shop.context(job))
}
async function asset(shop,path,req,res) {
  // Only validated images loaded by openLocal, never a filesystem route into private data.
  if (shop.mode==='local' && shop.covers?.has(path)) {
    const data=shop.covers.get(path)
    res.writeHead(200,{'Content-Type':'image/png','Content-Length':data.length})
    return res.end(req.method==='HEAD'?undefined:data)
  }
  const routes=new Map([['/','/index.html'],['/admin','/admin.html'],['/admin/','/admin.html'],
    ['/mini','/mini/index.html'],['/mini/','/mini/index.html']])
  path=routes.get(path)??path
  if (path.startsWith('/mini/')&&(shop.mode!=='demo'||!shop.context(job).channelOpen())) fail('CHANNEL_CLOSED')
  if (!storeFonts.test(path) && !/^\/(?:index\.html|admin\.html|(?:store|desk|intake|shared|mini)\/(?:[\w-]+\/)*[\w-]+\.(?:mjs|css|svg|html))$/.test(path)) fail('NOT_FOUND')
  try {
    const file=await realpath(resolve(root,'.'+path))
    if (!file.startsWith(resolve(root)+sep)) fail('NOT_FOUND')
    const data=await readFile(file)
    const type=path.endsWith('.woff2')?'font/woff2':(types[extname(path)]||'text/plain')+'; charset=utf-8'
    res.writeHead(200,{'Content-Type':type,'Content-Length':data.length})
    res.end(req.method==='HEAD'?undefined:data)
  } catch { fail('NOT_FOUND') }
}
export function createHttp(shop,{tls,origin,bridge=false,metrics}={}) {
  if (shop.mode==='local' && (tls||origin||bridge)) throw Error('Локальный режим работает только на этом компьютере.')
  if (shop.mode==='pilot'&&(!tls||!origin||new URL(origin).origin!==origin||!origin.startsWith('https://')))
    throw Error('Пилот требует HTTPS и точного origin')
  let attempts=[]
  const throttle={
    blocked(){attempts=attempts.filter(t=>shop.now()-t<60000);return attempts.length>=10},
    add(){attempts.push(shop.now())}
  }
  async function serve(req,res) {
    for (const [key,value] of Object.entries(headers)) res.setHeader(key,value)
    if (metrics?.reduce()) res.setHeader('X-Shop-Reduce','1')
    const begin=performance.now()
    res.once('finish',()=>metrics?.http(res.statusCode,performance.now()-begin))
    try {
      const path=req.url.split('?')[0]
      const local=req.socket.remoteAddress==='127.0.0.1' || req.socket.remoteAddress==='::1'
      if (shop.mode==='local' && !['127.0.0.1','::1'].includes(req.socket.localAddress)) fail('FORBIDDEN')
      const site=shop.mode==='pilot'?origin:'http://'+req.headers.host
      if (shop.mode==='pilot'?req.headers.host!==new URL(origin).host:
        !local||!['127.0.0.1','localhost','[::1]'].some(h=>req.headers.host===h+':'+req.socket.localPort)) fail('FORBIDDEN')
      if (path==='/favicon.ico' && (req.method==='GET'||req.method==='HEAD')) {
        res.writeHead(204)
        return res.end()
      }
      if (req.method==='GET'||req.method==='HEAD') return await asset(shop,path,req,res)
      if (req.method!=='POST'||!['/api','/admin/api','/local/telegram','/bridge'].includes(path)) fail('NOT_FOUND')
      if (path==='/bridge') {
        if (!bridge||shop.mode!=='pilot'||req.headers.origin) fail('CHANNEL_CLOSED')
      } else if (req.headers.origin!==site) fail('FORBIDDEN')
      if (path==='/local/telegram'&&(!local||!localOpen(shop))) fail('CHANNEL_CLOSED')
      const desk=path==='/admin/api'
      const body=await readBody(req,desk)
      if (path==='/api'||desk) {
        const {result,cookie}=dispatch(shop,req,body,desk,throttle)
        if (cookie) res.setHeader('Set-Cookie',cookie)
        return json(res,result)
      }
      const reply=await shop.adapter.handle({shop,path,headers:req.headers,body})
      json(res,reply.body,reply.status)
    } catch(e) {
      if (!req.complete) req.resume()
      const code=e instanceof Failure?e.code:'INTERNAL'
      if (!res.headersSent) json(res,{ok:false,error:{code,details:e instanceof Failure?e.details:{}}})
      else res.end()
    }
  }
  const opts={requestTimeout:30000,headersTimeout:10000,maxHeaderSize:16384}
  return tls?secureServer({...opts,...tls},serve):createServer(opts,serve)
}
