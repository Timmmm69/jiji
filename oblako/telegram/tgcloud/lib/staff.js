import { api,kv } from 'sdk'
import { configuration,post } from './bridge.js'

const desk='https://oblako-shop-mg.moydodyrka-narhoz.workers.dev/staff'
const shop='https://app9258878039.tgcloud.ai/'
export function privateCommand(m){
 if(m?.chat?.type!=='private'||!Number.isSafeInteger(m.from?.id)||m.from.id<=0||
    m.from.id!==m.chat.id||m.from.is_bot!==false||m.forward_origin||m.via_bot||m.sender_chat)return
 if(/^\/start(?:@oblako_shop_mg_bot)?\s+access\s*$/i.test(m.text||''))return 'access'
 return /^\/(start|access|admin)(?:@oblako_shop_mg_bot)?(?:\s|$)/i.exec(m.text||'')?.[1].toLowerCase()
}
export function staffReply(cmd,data){
 if(!data?.enabled){
  if(cmd==='access')return {text:'Попросите владельца указать ваш текущий @username в разделе «Сотрудники». После приглашения отправьте /start.'}
  return null
 }
 return {text:'Облако · Управление магазином',protect_content:true,reply_markup:{inline_keyboard:[
  [{text:'Админка',web_app:{url:desk}}],
  [{text:'Открыть «Облако» · 18+',web_app:{url:shop}}]
 ]}}
}
export async function staffLookup(cmd,m,call,readChat){
 const userId=m.from.id
 const username=m.from.username||''
 const lookup={type:'staff',action:'lookup',userId,username,date:m.date}
 const result=await call(lookup)
 if(!result.ok)return null
 if(!result.data?.invite||cmd==='admin')return staffReply(cmd,result.data)
 const chat=await readChat({chat_id:userId})
 if(chat?.type!=='private'||chat.id!==userId||!chat.username||
    chat.username.toLowerCase()!==username.toLowerCase())return null
 const name=[chat.first_name,chat.last_name].filter(Boolean).join(' ')
 const accepted=await call({...lookup,action:'accept',username:chat.username,name,invite:result.data.invite})
 return accepted.ok?staffReply(cmd,accepted.data):null
}
export async function staffCommand(m,updateId){
 const cmd=privateCommand(m)
 if(!cmd||!Number.isSafeInteger(updateId)||updateId<0)return false
 let reply
 try{
  const cfg=await configuration()
  if(!cfg?.cloud)return false
  reply=await staffLookup(cmd,m,b=>post(cfg,b),p=>api.getChat(p))
  if(!reply)return false
  if(!await kv.add('desk.cmd.'+updateId,1,{ttl:86400}))return true
 }catch{return false}
 try{await api.sendMessage({chat_id:m.chat.id,...reply})}catch{throw Error('DESK_REPLY_FAILED')}
 return true
}
