// Telegram reports a boolean here. The number comes separately via the authenticated bot update.
export async function requestPhone(ui,app){
  if(!app?.requestContact||ui.surface!=='mini')return null
  let challenge
  try{
    challenge=(await ui.call('account.phoneBegin')).challenge
    const granted=await new Promise(resolve=>{
      const timeout=setTimeout(()=>resolve(false),60000)
      app.requestContact(ok=>{clearTimeout(timeout);resolve(ok===true)})
    })
    if(granted)for(let n=0;n<6;n++){
      const result=await ui.call('account.phoneRead',{challenge})
      if(result.phone)return result.phone
      if(result.closed)return null
      await new Promise(resolve=>setTimeout(resolve,400+n*180))
    }
  }catch{/* A declined, expired or unsupported request can always be replaced by manual input. */}
  if(challenge)await ui.call('account.phoneRead',{challenge,discard:true}).catch(()=>{})
  return null
}
