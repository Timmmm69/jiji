import {runFunction} from './node_modules/@tgcloud/cli/src/api/endpoints.js'
import fs from 'node:fs'
import path from 'node:path'
process.chdir(import.meta.dirname)
const home=process.env.OBLAKO_HOME??path.join(process.env.LOCALAPPDATA,'OblakoMG')
const owner=Number(JSON.parse(fs.readFileSync(path.join(home,'desk-secrets.json'))).SHOP_DESK_OWNER)
const src={}
for(const file of ['access','cloud-access','cloud-sign','staff','bridge'])src['lib/'+file]=fs.readFileSync('telegram/tgcloud/lib/'+file+'.js','utf8')
src['endpoints/check']=`import {api} from 'sdk'
import {post,configuration} from '../lib/bridge.js'
import {privateCommand,staffLookup} from '../lib/staff.js'
export default async function(input){
 const me=await api.getMe()
 if(me.id!==9258878039)throw Error()
 const cfg=await configuration()
 async function check(id,username){
  const status=await post(cfg,{type:'staff',userId:id,action:'status'})
  if(!status.ok||status.data.enabled!==(id===input.owner))throw Error()
  const msg={chat:{type:'private',id},from:{id,is_bot:false,username},text:'/start',date:Math.floor(Date.now()/1000)}
  const reply=await staffLookup(privateCommand(msg),msg,async body=>{
   if(body.action!=='lookup')throw Error()
   const health=await post(cfg,body)
   if(!health.ok)throw Error()
   return health
  },()=>{throw Error()})
  return reply?.reply_markup?.inline_keyboard[0][0]?.text==='Админка'
 }
 const priv=await api.getChatMenuButton({chat_id:input.owner})
 const pub=await api.getChatMenuButton({})
 const user=await api.getChat({chat_id:input.owner})
 if(user.type!=='private'||user.id!==input.owner)throw Error()
 return {ownerButton:await check(input.owner,user.username),publicButton:await check(101),menu:priv.text==='Админка'&&priv.web_app.url==='https://oblako-shop-mg.moydodyrka-narhoz.workers.dev/staff',shop:pub.web_app.url==='https://app9258878039.tgcloud.ai/'}
}`
try{
 const {result}=await runFunction(process.env.TGCLOUD_TOKEN,'endpoints/check',src,{owner},{})
 if(!result||!result.ownerButton||result.publicButton||!result.menu||!result.shop)throw Error()
 console.log('Verified in Telegram Serverless: private owner menu, owner /start, customer /start, public storefront')
}catch{console.log('Could not verify Telegram menus');process.exitCode=1}
