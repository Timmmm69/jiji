import {createUI} from '/shared/ui.mjs'
import {mount} from '/desk/index.mjs'
import {clearProductDrafts} from '/desk/products.mjs'

const root=document.querySelector('#app')
let raw=new URLSearchParams(location.hash.slice(1)).get('tgWebAppData')
history.replaceState(null,'',location.pathname)
let session,csrf,ui,stop,ended=false
function sendEvent(name){
 try{
  if(window.TelegramWebviewProxy?.postEvent)window.TelegramWebviewProxy.postEvent(name,'{}')
  else if(window.parent!==window)window.parent.postMessage(JSON.stringify({eventType:name,eventData:{}}),'https://web.telegram.org')
  else window.external?.notify?.(JSON.stringify({eventType:name,eventData:{}}))
 }catch{}
}
function finish(text){
 if(ended)return
 ended=true
 session=csrf=raw=null
 stop?.()
 if(ui)clearProductDrafts(ui)
 const box=document.createElement('div')
 box.className='shop-start'
 const msg=document.createElement('p')
 msg.setAttribute('role','status')
 msg.textContent=text
 const a=document.createElement('a')
 a.href='https://t.me/oblako_shop_mg_bot'
 a.textContent='Открыть бота'
 box.append(msg,a)
 root.replaceChildren(box)
}
async function request(path,body,signal){
 const headers={'Content-Type':'application/json'}
 if(session){
  headers['X-Desk-Session']=session
  headers['X-CSRF-Token']=csrf
 }
 const res=await fetch('/staff/'+path,{method:'POST',mode:'same-origin',credentials:'omit',
  cache:'no-store',redirect:'error',headers,body:JSON.stringify(body),signal:signal||AbortSignal.timeout(45000)})
 return res.json()
}
async function transport(body,signal){
 if(ended)throw Error()
 const res=await request('api',body,signal)
 if(res.error?.code==='UNAUTHORIZED')finish('Сеанс завершён. Откройте кабинет заново из чата с ботом.')
 if(body.action==='auth.logout'&&res.ok){
  finish('Вы вышли из кабинета.')
  sendEvent('web_app_close')
  throw Error()
 }
 return res
}
sendEvent('web_app_ready')
sendEvent('web_app_expand')
async function start(){
 if(!raw)return finish('Откройте «Админку» в личном чате с ботом «Облако».')
 const r=await request('open',{initData:raw})
 raw=null
 if(!r.ok)return finish(r.error?.code==='FORBIDDEN'?'У этого аккаунта нет доступа. Попросите владельца добавить ваш @username, затем отправьте боту /start.':'Сеанс недействителен. Снова нажмите «Админка» в боте.')
 session=r.data.session
 csrf=r.data.csrf
 ui=await createUI({surface:'desk',transport,onRetire:()=>finish('Права изменились. Откройте кабинет заново.')})
 if(!ui.can('desk'))return finish('Доступ закрыт.')
 if(r.data.type==='admin'){
  const translate=ui.t
  ui.t=(key,...args)=>key==='desk.seller'?'Администратор':translate(key,...args)
 }
 document.documentElement.dataset.mode=ui.mode
 document.title='Админка · '+ui.config.name
 root.replaceChildren()
 stop=await mount(root,ui)
 const check=()=>{if(!ended&&!document.hidden)ui.refresh({checkIdentity:true}).catch(()=>{})}
 document.addEventListener('visibilitychange',check)
 window.addEventListener('pageshow',check)
 window.addEventListener('pagehide',()=>finish('Откройте «Админку» в боте повторно.'))
}
start().catch(()=>finish('Не удалось открыть кабинет. Нажмите «Админка» в чате с ботом ещё раз.'))
