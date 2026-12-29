import {kv,api} from 'sdk'
const key=id=>'adult.'+id
export async function eligible(id){
 return Number.isSafeInteger(id)&&id>0&&await kv.get(key(id),{consistent:true})===true
}
export async function age(input,ctx,mini){
 const init=ctx?.initData
 const id=init?.user?.id
 const now=Math.floor(Date.now()/1000)
 const t=Number(init?.auth_date)
 if(!Number.isSafeInteger(id)||id<=0||init.user.is_bot||!Number.isSafeInteger(t)||t>now+60||t<now-3600)
  return {ok:false,error:{code:'UNAUTHORIZED'}}
 if(input?.action==='age.confirm'&&input?.input?.adult===true){
  await kv.set(key(id),true,{ttl:86400})
  return {ok:true,data:{adult:true}}
 }
 const adult=await eligible(id)
 if(input?.action==='age.status')return {ok:true,data:{adult}}
 if(!adult)return {ok:false,error:{code:'FORBIDDEN'}}
 return mini(input,init)
}
export async function prompt(m){
 if(!m?.from?.id||m.chat?.type!=='private'||m.chat.id!==m.from.id||m.from.is_bot)return false
 if(/^\/stop(?:@oblako_shop_mg_bot)?$/i.test(m.text)||await eligible(m.from.id))return true
 await api.sendMessage({chat_id:m.chat.id,text:'Добро пожаловать в «Облако»!\n\nМагазин для покупателей от 18 лет на Мадагаскаре. Подтвердите возраст в приложении, чтобы открыть каталог.',reply_markup:{inline_keyboard:[[{text:'Открыть «Облако» · 18+',web_app:{url:'https://app9258878039.tgcloud.ai/'}}]]}})
 return false
}
