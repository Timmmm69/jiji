// Private account data lives outside the command journal. Every read rechecks the channel.
import { consent, stop } from '../telegram/policy.mjs'
import { offers, normalizeQuery, matches } from './search.mjs'

export const personalSchema=`
CREATE TABLE store_prefs (
  search_id TEXT PRIMARY KEY REFERENCES store_searches(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1, once_only INTEGER NOT NULL DEFAULT 0,
  cadence TEXT NOT NULL DEFAULT 'instant'
) STRICT;
CREATE TABLE store_personal (
  user_id TEXT PRIMARY KEY, profile TEXT, analytics INTEGER NOT NULL DEFAULT 0,
  deletion TEXT, asked INTEGER NOT NULL DEFAULT 0, watermark INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE store_campaign(id INTEGER PRIMARY KEY CHECK(id=1),amount INTEGER NOT NULL) STRICT;
CREATE TABLE store_invites(token TEXT PRIMARY KEY, owner TEXT NOT NULL, variants TEXT NOT NULL,
 created INTEGER NOT NULL, bonus INTEGER NOT NULL) STRICT;
CREATE TABLE store_pairs(friend TEXT PRIMARY KEY,token TEXT NOT NULL REFERENCES store_invites(token),accepted INTEGER NOT NULL) STRICT;
CREATE TABLE store_rewards(id TEXT PRIMARY KEY,user_id TEXT NOT NULL,friend TEXT NOT NULL,amount INTEGER NOT NULL,
 created INTEGER NOT NULL,order_id TEXT UNIQUE,used INTEGER,UNIQUE(user_id,friend)) STRICT;
CREATE INDEX store_rewards_by_actor ON store_rewards(user_id,created);
`
const invalid=(c,field)=>c.fail('VALIDATION',{field})
const days=86400000
const mini=(run,write=false)=>({access:'buyer',write,run(c,p){
  if(c.actor.channel!=='mini'||!['pilot','demo'].includes(c.mode)||!c.channelOpen()) c.fail('FORBIDDEN')
  return run(c,p)
}})
const personal=c=>c.db.prepare('SELECT * FROM store_personal WHERE user_id=?').get(c.actor.id)
const ensure=c=>c.db.prepare('INSERT OR IGNORE INTO store_personal(user_id) VALUES(?)').run(c.actor.id)
const campaign=c=>c.db.prepare('SELECT amount FROM store_campaign WHERE id=1').get()?.amount??0

// Only events from orders still visible to this buyer can be read or acknowledged.
function events(c,after) {
  const orders=new Map(c.s.trade.own(c,c.actor.id).map(o=>[o.id,o.number]))
  if(!orders.size)return []
  const rows=c.db.prepare(`SELECT r.rowid AS seq,r.orderId,r.type,r.at FROM trade_revisions r
    JOIN trade_orders o ON o.id=r.orderId WHERE o.userId=? AND r.type NOT IN ('order.receiveBack','order.internal')
    ORDER BY r.rowid DESC LIMIT 100`).all(c.actor.id)
  return rows.filter(r=>orders.has(r.orderId)).map(r=>({...r,number:orders.get(r.orderId),unread:r.seq>after}))
}

function status(c,{detail=false}){
  const row=personal(c),bot=consent(c,c.actor.id)
  const timeline=events(c,row?.watermark??0)
  return { enabled:!!bot?.enabled,blocked:!!bot?.blocked,asked:!!row?.asked,
    analytics:!!row?.analytics,deletion:row?.deletion||null,bonus:campaign(c),
    hasWallet:!!c.db.prepare('SELECT 1 FROM store_rewards WHERE user_id=? LIMIT 1').get(c.actor.id),
    unread:timeline.some(e=>e.unread), ...(detail?{events:timeline}: {}) }
}

function settings(c,p) {
  ensure(c)
  const id=c.actor.id
  switch(p.action) {
    case 'read':{
      if(!Number.isSafeInteger(p.seq)||!events(c,0).some(e=>e.seq===p.seq)) invalid(c,'seq')
      c.db.prepare('UPDATE store_personal SET watermark=max(watermark,?) WHERE user_id=?').run(p.seq,id)
      break
    }
    case 'stop': stop(c,id); break
    case 'skip': c.db.prepare('UPDATE store_personal SET asked=1 WHERE user_id=?').run(id); break
    case 'stats':
      if(typeof p.active!=='boolean'||(p.active&&(!c.config.features.analytics||c.reduce)))invalid(c,'active')
      c.db.prepare('UPDATE store_personal SET analytics=? WHERE user_id=?').run(Number(p.active),id)
      break
    case 'delete':
      c.db.prepare("UPDATE store_personal SET deletion='pending',analytics=0 WHERE user_id=?").run(id)
      c.audit('account.deletion','request',{status:'pending'})
      break
    default: invalid(c,'action')
  }
  return {ok:true}
}

function saveProfile(c,{profile}) {
  if(!c.config.features.saved)c.fail('NOT_FOUND')
  let data=null
  if(profile!==null){
    if(!Array.isArray(profile?.queries)||!profile.queries.length||profile.queries.length>12) invalid(c,'profile')
    const queries=profile.queries.map(input=>{
      const q=normalizeQuery(c,input)
      const cat=c.config.categories.find(x=>x.id===q.categoryId&&x.active&&x.kind==='safe'&&c.allowedCategories.includes(x.id))
      if(!cat||q.variantId||q.sort||q.offset||q.limit||q.inStock===false) invalid(c,'categoryId')
      if(Object.keys(q.attrs??{}).some(key=>!cat.fields.some(f=>f.filter&&f.id===key)))invalid(c,'attrs')
      return q
    })
    if(new Set(queries.map(q=>q.categoryId)).size!==queries.length)invalid(c,'profile')
    const excluded=profile.excluded??[]
    if(!Array.isArray(excluded)||excluded.length>20||excluded.some(s=>typeof s!=='string'||s.length>90||!s.trim()))invalid(c,'excluded')
    data=JSON.stringify({queries,excluded:[...new Set(excluded.map(x=>x.trim()))]})
    if(data.length>16000)invalid(c,'profile')
  }
  ensure(c)
  c.db.prepare('UPDATE store_personal SET profile=? WHERE user_id=?').run(data,c.actor.id)
  return {ok:true}
}

export function recommendations(c,catalog){
  if(c.actor.channel!=='mini'||!c.config.features.saved)return {}
  const profile=JSON.parse(personal(c)?.profile||'null')
  if(!profile)return {}
  const times=new Map(c.db.prepare('SELECT variant_id,max(at) AS at FROM store_arrivals WHERE at>=? GROUP BY variant_id').all(c.now-7*days).map(r=>[r.variant_id,r.at]))
  const excluded=profile.excluded.map(x=>x.toLocaleLowerCase('ru'))
  const picks=[]
  for(const product of catalog.values()){
    const at=Math.max(times.get(product.id)||0,product.publishedAt||0)
    if(!at||at<c.now-7*days||product.free<1)continue
    const query=profile.queries.find(q=>matches(c,product,q))
    const text=[product.title,product.brand,product.label,...Object.values(product.attrs)].join(' ').toLocaleLowerCase('ru')
    if(query&&!excluded.some(word=>text.includes(word)))picks.push({variant:product,query,at:new Date(at).toISOString()})
  }
  return {profile,picks:picks.sort((a,b)=>b.at.localeCompare(a.at)).slice(0,40)}
}

function complements(c,{variantId}){
  if(typeof variantId!=='string'||!c.visible(c.s.goods.get(c,variantId)))c.fail('NOT_FOUND')
  const ids=JSON.parse(c.db.prepare('SELECT extras FROM goods_details WHERE variantId=?').get(variantId)?.extras||'[]')
  return {items:ids.length?offers(c).filter(p=>p.free>0&&ids.includes(p.id)):[]}
}

function share(c,{variants=[],amount=0}){
  if(!Array.isArray(variants)||variants.length>8||variants.some(v=>typeof v!=='string')||
      variants.some(v=>!c.visible(c.s.goods.get(c,v))||c.s.trade.stock(c,v).free<1))invalid(c,'variants')
  if(amount!==0&&amount!==campaign(c))c.fail('CONFLICT')
  if(!amount&&!variants.length)invalid(c,'variants')
  const code=c.id().replaceAll('-','')
  c.db.prepare('INSERT INTO store_invites VALUES(?,?,?,?,?)').run(code,c.actor.id,JSON.stringify([...new Set(variants)]),c.now,amount)
  return {code}
}

function invitation(c,{code},accept=false){
  if(typeof code!=='string'||!/^[0-9a-f]{32}$/.test(code))c.fail('NOT_FOUND')
  const row=c.db.prepare('SELECT * FROM store_invites WHERE token=? AND created>=?').get(code,c.now-30*days)
  if(!row)c.fail('NOT_FOUND')
  const id=c.actor.id
  const eligible=!!row.bonus&&row.bonus===campaign(c)&&id!==row.owner&&
    !c.db.prepare('SELECT 1 FROM trade_orders WHERE userId=? LIMIT 1').get(id)&&
    !c.db.prepare('SELECT 1 FROM store_pairs WHERE friend=?').get(id)
  if(accept){
    if(!eligible)c.fail('INVALID_STATE')
    c.db.prepare('INSERT INTO store_pairs VALUES(?,?,?)').run(id,code,c.now)
    return {accepted:true}
  }
  const ids=JSON.parse(row.variants)
  return {eligible,bonus:row.bonus,items:ids.length?offers(c).filter(p=>ids.includes(p.id)&&p.free>0):[]}
}

// Called within the same transaction as a completed order. Only the first sale qualifies.
export function completeInvite(c,row){
  if(!row.userId?.startsWith('tg:'))return
  const pair=c.db.prepare('SELECT i.owner,i.bonus FROM store_pairs p JOIN store_invites i ON i.token=p.token WHERE p.friend=?').get(row.userId)
  if(!pair||!pair.bonus)return
  const add=c.db.prepare('INSERT OR IGNORE INTO store_rewards(id,user_id,friend,amount,created) VALUES(?,?,?,?,?)')
  for(const user of [pair.owner,row.userId])add.run(c.id(),user,row.userId,pair.bonus,c.now)
}
export function redeemInvite(c,row){
  if(!row.id||!row.userId?.startsWith('tg:')||['cancelled','expired','returning'].includes(row.status))return {discount:0}
  const amount=c.db.prepare('SELECT amount FROM store_rewards WHERE order_id=? AND user_id=?').get(row.id,row.userId)?.amount
  return {discount:amount?Math.min(amount,Math.max(0,row.total-1)):0}
}
function wallet(c){
  const rewards=c.db.prepare(`SELECT b.id,b.amount,b.created,b.used,b.order_id,o.status FROM store_rewards b
    LEFT JOIN trade_orders o ON o.id=b.order_id WHERE b.user_id=? ORDER BY b.created DESC`).all(c.actor.id)
  const orders=c.s.trade.own(c,c.actor.id)
  return {orders:orders.filter(o=>o.status==='new'&&!o.overdue&&!o.bonus?.discount),
    rewards:rewards.map(r=>({id:r.id,created:r.created,amount:r.amount,used:['cancelled','expired'].includes(r.status)?null:r.used,
      number:orders.find(o=>o.id===r.order_id)?.number}))}
}
function apply(c,{id,orderId,version}){
  const {orders,rewards}=wallet(c)
  const order=orders.find(o=>o.id===orderId),reward=rewards.find(r=>r.id===id)
  if(!order||order.version!==version||!reward||reward.used||order.total<=reward.amount)c.fail('CONFLICT')
  const changed=c.db.prepare(`UPDATE store_rewards SET order_id=?,used=? WHERE id=? AND user_id=?
    AND NOT EXISTS(SELECT 1 FROM store_rewards WHERE order_id=?)`).run(orderId,c.now,id,c.actor.id,orderId)
  if(!changed.changes)c.fail('CONFLICT')
  c.db.prepare('UPDATE trade_orders SET version=version+1 WHERE id=?').run(orderId)
  c.db.prepare(`INSERT INTO trade_revisions(orderId,version,at,actorId,type,reason,lines,total,agreedAt)
    SELECT id,version,?,?,'bonus.applied','',lines,total,agreedAt FROM trade_orders WHERE id=?`).run(c.now,c.actor.id,orderId)
  c.audit('bonus.applied',orderId,{amount:reward.amount})
  return {ok:true}
}

export const actions={
  'account.status':mini(status),
  'account.settings':mini(settings,true),
  'account.preferences':mini(saveProfile,true),
  'account.complements':mini(complements),
  'account.share':mini(share,true),
  'account.invite':mini(invitation),
  'account.accept':mini((c,p)=>invitation(c,p,true),true),
  'account.wallet':mini(wallet),
  'account.redeem':mini(apply,true)
}
