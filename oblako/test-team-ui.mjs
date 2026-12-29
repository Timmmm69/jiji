// Loopback-only component test. No database, Telegram, external scripts or network API.
import http from 'node:http'
import fs from 'node:fs'
import {fileURLToPath} from 'node:url'
const component=async()=>{
 const {telegramTeam}=await import('/desk/telegram-team.mjs')
 const {ask}=await import('/desk/ui.mjs')
 const root=document.querySelector('#root')
 let pending=[],writes=0
 const check=ok=>{if(!ok)throw Error('Form test failed')}
 const ctx={
  root,notify:()=>{},run:fn=>fn(),
  confirm:(...args)=>ask(root,()=> 'Отмена',...args),
  redraw:async()=>{root.replaceChildren();await telegramTeam(ctx)},
  async call(action,p){
   if(action==='team.telegramList')return {members:[],pending}
   if(action==='team.telegramInvite'){
    check(p.username==='example_worker'&&p.type==='editor')
    pending=[{...p,id:'local',expires:Date.now()+86400000}]
   }else if(action==='team.telegramCancel'){check(p.id==='local');pending=[]}
   else throw Error('Unexpected action')
   writes++
  }
 }
 const settle=()=>new Promise(r=>setTimeout(r,90))
 const click=async selector=>{root.querySelector(selector).click();await settle()}
 await ctx.redraw()
 const input=root.querySelector('input'), role=root.querySelector('select')
 input.value='@Example_Worker'
 role.value='editor'
 role.dispatchEvent(new Event('change'))
 const open=async()=>{
  await click('button[type=submit]')
  const popup=root.querySelector('dialog[open]')
  check(popup&&popup.innerText.includes('@example_worker')&&popup.innerText.includes('Редактор'))
  check(popup.scrollWidth<=popup.clientWidth)
 }
 await open()
 await click('dialog button.quiet')
 check(!writes&&!root.querySelector('dialog'))
 await open()
 await click('dialog button.primary')
 check(writes===1&&root.innerText.includes('Ожидают входа'))
 await click('button.quiet')
 await click('dialog button.danger')
 check(writes===2&&!pending.length&&!root.innerText.includes('Ожидают входа'))
 await openAgain()
 async function openAgain(){
  root.querySelector('input').value='@Example_Worker'
  const next=root.querySelector('select')
  next.value='editor'
  next.dispatchEvent(new Event('change'))
  await open()
 }
 document.title='PASS'
}
const script='('+component.toString()+')().catch(()=>document.title="FAIL")'
const html='<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/shared/base.css"><link rel="stylesheet" href="/desk/style.css"><body><main class="desk"><section id="root" class="d-body d-stack"></section></main><script type="module" src="/test.mjs"></script>'
const allowed=['/desk/telegram-team.mjs','/desk/ui.mjs','/shared/base.css','/desk/style.css']
const server=http.createServer((req,res)=>{
 const f=req.url
 if(req.method!=='GET'||req.headers.host!=='127.0.0.1:'+server.address().port||(!allowed.includes(f)&&f!=='/'&&f!=='/test.mjs')){res.writeHead(404);res.end();return}
 res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; form-action 'none'")
 res.setHeader('content-type',f==='/'?'text/html; charset=utf-8':f.endsWith('.css')?'text/css':'text/javascript')
 res.end(f==='/'?html:f==='/test.mjs'?script:fs.readFileSync(fileURLToPath(new URL('./assets'+f,import.meta.url))))
})
server.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port+'/'))
setTimeout(()=>server.close(),90000)
