import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
import {gzipSync} from 'node:zlib'
process.chdir(import.meta.dirname)
const project=path.resolve('..')
await import('../cloud/build.mjs')
const {build}=createRequire(path.join(project,'cloud/package.json'))('esbuild')
const bootstrap=process.argv.includes('--test')
const root=path.resolve('../server')
const assets=path.join(project,'dist/cloudflare/assets')
fs.mkdirSync('assets',{recursive:true})
for(const f of ['admin.html','_headers','shared','desk','store','intake']){
 fs.cpSync(path.join(assets,f),path.join('assets',f),{recursive:true})
}
function replace(source,needle,value){
 if(!source.includes(needle))throw Error('Unexpected source: '+needle)
 return source.replace(needle,value)
}
fs.copyFileSync('web/staff.mjs','assets/desk/telegram.mjs')
fs.copyFileSync('web/team.mjs','assets/desk/telegram-team.mjs')
const staff=replace(fs.readFileSync('assets/admin.html','utf8'),'/shared/start.mjs','/desk/telegram.mjs')
fs.writeFileSync('assets/staff.html',staff)
const manage='assets/desk/management.mjs'
let team=fs.readFileSync(manage,'utf8')
team=replace(team,'  root.append(heading(ctx),invite)',"  root.append(heading(ctx))\n  const telegram=await telegramTeam(ctx)\n  root.append(invite)")
team=replace(team,'  for(const user of users) {','  for(const user of users) {\n    if(telegram.has(user.id))continue')
team=replace(team,"h('summary',null,t('invite'))","h('summary',null,'Приглашение по логину и паролю')")
fs.writeFileSync(manage,"import {telegramTeam} from './telegram-team.mjs'\n"+team)
const moneyFile='assets/shared/ui.mjs'
let money=fs.readFileSync(moneyFile,'utf8')
money=replace(money,'function formatter({ locale, currency })','function formatter({ locale })')
money=replace(money,'minimumFractionDigits: 2','minimumFractionDigits: 0')
money=replace(money,"  if (currency) Object.assign(options, { style: 'currency', currency })","")
fs.writeFileSync(moneyFile,money)
const settings='assets/desk/settings.mjs'
fs.writeFileSync(settings,replace(fs.readFileSync(settings,'utf8'),'const pause=closure(config.fulfillment)',
 "const pause=[closure(config.fulfillment),'После публикации приём заявок приостановится до подтверждения новой версии и её контрольной суммы в Cloudflare. Для изменения цен и остатков используйте раздел «Склад».'].filter(Boolean).join(' ')"))
// Specialize only the dedicated MG installation. Keep the general-purpose
// distribution, other markets, the local process and its permissions intact.
const plugin={name:'oblako-mg',setup(b){
 b.onLoad({filter:/[\\/]server[\\/](core[\\/]runtime|goods[\\/]catalog|telegram[\\/](events|search))\.mjs$/},({path:file})=>{
  if(!file.startsWith(root+path.sep))throw Error('Wrong server')
  let src=fs.readFileSync(file,'utf8')
  if(file.endsWith('events.mjs')||file.endsWith('search.mjs')){
   const currencySpread=/\.\.\.\(c\.config\.currency\s*\?\s*\{\s*style:\s*'currency',\s*currency:\s*c\.config\.currency\s*\}\s*:\s*\{\}\)/
   if(!currencySpread.test(src))throw Error('Unexpected Telegram formatter')
   src=src.replace(currencySpread,'').replace(/minimumFractionDigits:\s*2/,'minimumFractionDigits:0')
  }else if(file.endsWith('runtime.mjs')){
   src=replace(src,"const permitted=!cloud && liquidPilot(mode,pilot) ? ['liquid'] : ['paper','tools']",
    "if (!cloud || cloud.botId!=='9258878039'||!liquidPilot(mode,pilot)||pilot.currency!=='MGA'||!pilot.telegram) throw Error('MG only')\n  const permitted=['liquid']")
  }else{
   src=replace(src,"categoryId NOT IN ('paper','tools')","categoryId!='liquid'")
   src=replace(src,"return ['paper','tools'].every","return ['liquid'].every")
  }
  return {contents:src,loader:'js'}
 })
}}
const {outputFiles}=await build({entryPoints:['worker.mjs'],plugins:[plugin],bundle:true,platform:'browser',format:'esm',
 external:['node:*','cloudflare:workers'],target:'es2022',write:false,charset:'utf8',minifySyntax:true,
 define:{BOOTSTRAP:String(bootstrap),SHOP_REQUEST_ONLY:'true'},banner:{js:"import {Buffer} from 'node:buffer';"}})
const output=outputFiles[0].text
if(/node:(?:sqlite|fs|http)|SHOP_TG_TOKEN|api\.telegram\.org|-----BEGIN .*PRIVATE KEY/.test(output)||(!bootstrap&&/MG_IMPORT_SECRET|\/bootstrap|IMPORT_HASH/.test(output)))throw Error('Unexpected release contents')
fs.writeFileSync(bootstrap?'bundle-test.mjs':'bundle.mjs',output)
console.log('Облако',bootstrap?'эмулятор':'рабочая сборка',gzipSync(output).length)
