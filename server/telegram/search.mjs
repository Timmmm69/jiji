// Resolve local hours via Intl at the actual delivery date, including DST changes.
export function searchDue(now,cadence,timezone) {
  if(!['daily','daytime'].includes(cadence))return now
  const clock=new Intl.DateTimeFormat('en-GB',{timeZone:timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
  const minute=t=>{const [h,m]=clock.format(new Date(t)).split(':').map(Number);return h*60+m}
  const at=minute(now)
  if(cadence==='daytime'&&at>=540&&at<1260)return now
  const target=cadence==='daily'?1080:540
  let next=now-now%60000+((target-at+1440)%1440||1440)*60000
  for(let pass=0;pass<3;pass++){
    const correction=target-minute(next)
    if(!correction)break
    next+=correction*60000
  }
  return Math.max(now,next)
}

function searches(c,row) {
  return c.db.prepare(`SELECT r.search_id,p.revision,p.once_only,p.cadence FROM store_reasons r
    JOIN store_searches s ON s.id=r.search_id JOIN store_prefs p ON p.search_id=r.search_id
    WHERE r.version=? AND s.user_id=? AND r.subscribed=1 AND s.notify=1 AND s.paused=0`)
    .all(row.version,row.user_id)
}

export function dailyBatch(c,row,current) {
  if(row.type!=='saved.match'||JSON.parse(row.payload).cadence!=='daily')return
  const rows=c.db.prepare(`SELECT * FROM telegram_outbox WHERE state='pending' AND type='saved.match'
    AND user_id=? AND due<=? AND json_extract(payload,'$.cadence')='daily' ORDER BY due,rowid LIMIT 19`)
    .all(row.user_id,c.now)
  for(const next of rows)if(current(c,next)){
    c.db.prepare(`UPDATE telegram_outbox SET state='sending',ticket=?,attempts=attempts+1,retries=retries+1,at=? WHERE id=?`)
      .run(row.ticket,c.now,next.id)
  }
}

export function markDelivered(c,row){
  if(row.type!=='saved.match')return
  for(const search of searches(c,row)){
    if(!search.once_only)continue
    c.db.prepare('UPDATE store_searches SET paused=1,updated=? WHERE id=?').run(c.now,search.search_id)
    c.db.prepare('UPDATE store_prefs SET revision=revision+1 WHERE search_id=?').run(search.search_id)
    // Keep delivered reasons visible in Saved, suppress all other pending notifications.
    c.db.prepare(`UPDATE store_reasons SET subscribed=0 WHERE search_id=? AND version NOT IN
      (SELECT version FROM telegram_outbox WHERE ticket=? AND user_id=? AND type='saved.match' AND state='sending')`)
      .run(search.search_id,row.ticket,row.user_id)
  }
}

export function matchMessage(c,row,text){
  const product=c.s.goods.get(c,row.entity)
  if(!product||!c.visible(product))return {text:'',route:'#/saved'}
  const price=p=>new Intl.NumberFormat('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2,
    ...(c.config.currency?{style:'currency',currency:c.config.currency}:{})}).format(p.price/100)
  const ticket=c.db.prepare("SELECT ticket FROM telegram_outbox WHERE id=? AND state='sending'").get(row.id)?.ticket
  const peers=ticket?c.db.prepare("SELECT entity FROM telegram_outbox WHERE ticket=? AND user_id=? AND state='sending' AND id<>?").all(ticket,row.user_id,row.id):[]
  const items=[product,...peers.map(p=>c.s.goods.get(c,p.entity)).filter(p=>p&&c.visible(p))]
  const lines=items.map(p=>[p.title,p.label,price(p)].filter(Boolean).join(' · '))
  const extra=items.length===1?[product.label,price(product)].filter(Boolean).join(' · '):lines.slice(0,7).join('\n')
  const content=items.length===1?text+'\n'+extra:'Подборка за день · '+items.length+'\n'+extra+(items.length>7?'\nЕщё '+(items.length-7)+' в магазине':'')
  const reasons=searches(c,row)
  const buttons=[]
  if(items.length===1&&reasons.length===1&&!reasons[0].once_only){
    const r=reasons[0],suffix=r.search_id+':'+r.revision
    buttons.push([{text:'Пауза',data:'hunt:p:'+suffix},...(r.cadence==='daily'?[]:[{text:'Раз в день',data:'hunt:d:'+suffix}])])
  }
  return {text:content.length<=4096?content:text,route:'#/saved',...(buttons.length?{buttons}:{}),
    ...(product.thumb?{thumb:product.thumb}:{})}
}
