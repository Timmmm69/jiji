import { matches } from './search.mjs'

export const insightSchema=`
CREATE TABLE store_steps(id TEXT PRIMARY KEY,at INTEGER NOT NULL,stage TEXT NOT NULL,source TEXT NOT NULL) STRICT;
CREATE INDEX store_steps_at ON store_steps(at);
CREATE TABLE store_finance(saleId TEXT PRIMARY KEY,received INTEGER NOT NULL CHECK(received>=0),
 expense INTEGER NOT NULL CHECK(expense>=0)) STRICT;
CREATE TABLE store_digest(owner TEXT PRIMARY KEY,since INTEGER NOT NULL,seen INTEGER NOT NULL) STRICT;
`

const invalid=(c,field)=>c.fail('VALIDATION',{field})
const cash=n=>Number.isSafeInteger(n)&&n>=0&&n<=1e12
const week=7*86400000
const after=(c,from,to)=>{
  const start=Date.parse(from),end=Date.parse(to)
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=end)invalid(c,'from')
  return [start,end]
}
function step(c,{stage,source='mini'}){
  if(c.actor.channel!=='mini'||!c.config.features.analytics||c.reduce)return {tracked:false}
  if(!['catalog','item','cart','address','sent','received','invite','saved','help','orders','order'].includes(stage)||
     !['mini','invite','bot'].includes(source))invalid(c,'stage')
  if(!c.db.prepare('SELECT analytics FROM store_personal WHERE user_id=?').get(c.actor.id)?.analytics)return {tracked:false}
  c.db.prepare('INSERT INTO store_steps VALUES(?,?,?,?)').run(c.id(),c.now,stage,source)
  return {tracked:true}
}
function history(c,{actor='',entity='',from='',limit=30,before=Number.MAX_SAFE_INTEGER}){
  if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(+before))invalid(c,'limit')
  if([actor,entity,from].some(v=>typeof v!=='string'||v.length>120))invalid(c,'query')
  if(from&&!Number.isFinite(Date.parse(from)))invalid(c,'from')
  const date=from?new Date(from).toISOString():''
  const number=entity.replace(/^№\s*/,'')
  const seq=/^\d+$/.test(number)?Number(number):-1
  const rows=c.db.prepare(`SELECT l.* FROM core_log l LEFT JOIN core_users u ON u.id=l.actorId
    LEFT JOIN trade_orders o ON o.id=l.entityId
    WHERE l.id<? AND l.at>=? AND (?='' OR l.actorId=? OR lower(u.login)=lower(?))
    AND (?='' OR l.entityId=? OR o.seq=?) ORDER BY l.id DESC LIMIT ?`)
    .all(+before,date,actor,actor,actor,entity,entity,Number.isSafeInteger(seq)?seq:-1,limit)
  return {items:rows.map(r=>({...r,id:String(r.id),details:JSON.parse(r.details)}))}
}

function storeHealth(c){
  const f=c.config.fulfillment
  const methods=(f?.methods||[]).filter(m=>m.enabled)
  const missing=(c.config.pages||[]).filter(p=>['reserve','privacy','seller','delivery','returns','cancel'].includes(p.id)&&!p.body?.trim()).map(p=>p.title)
  const counts=c.db.prepare(`SELECT COUNT(*) AS total,sum(CASE WHEN status='new' THEN 1 ELSE 0 END) AS fresh,
    sum(CASE WHEN (status='new' AND expiresAt<=?) OR (status IN ('agreed','transit') AND agreedAt<=?) THEN 1 ELSE 0 END) AS late,
    sum(CASE WHEN status='returning' THEN 1 ELSE 0 END) AS "returning" FROM trade_orders WHERE status IN ('new','agreed','transit','returning')`).get(c.now,c.now)
  return {open:c.channelOpen()&&!f?.paused&&c.approved,paused:!!f?.paused,methods:methods.length,missing,...counts,
    requests:c.db.prepare(`SELECT user_id,deletion FROM store_personal WHERE deletion IN ('pending','review') ORDER BY rowid LIMIT 50`).all(),
    campaign:c.db.prepare('SELECT amount FROM store_campaign WHERE id=1').get()?.amount??0}
}

function monitor(c,p){
  if(p.action==='campaign'){
    if(!cash(p.amount)||c.mode==='local'||c.mode==='closed')invalid(c,'amount')
    const old=c.db.prepare('SELECT amount FROM store_campaign WHERE id=1').get()?.amount??0
    if(p.previous!==old)c.fail('CONFLICT')
    c.db.prepare('INSERT OR REPLACE INTO store_campaign(id,amount) VALUES(1,?)').run(p.amount)
    c.audit('bonus.program','program',{amount:p.amount})
  }else if(p.action==='review'){
    if(!['review','done'].includes(p.status)||typeof p.user!=='string')invalid(c,'status')
    const changed=c.db.prepare('UPDATE store_personal SET deletion=? WHERE user_id=? AND deletion=?')
      .run(p.status,p.user,p.status==='review'?'pending':'review')
    if(!changed.changes)c.fail('CONFLICT')
    c.audit('account.deletion','request',{status:p.status})
  }else if(p.action==='digest'){
    if(typeof p.active!=='boolean')invalid(c,'active')
    if(p.active)c.db.prepare('INSERT OR REPLACE INTO store_digest VALUES(?,?,?)').run(c.actor.id,c.now,c.now)
    else c.db.prepare('DELETE FROM store_digest WHERE owner=?').run(c.actor.id)
  }else if(p.action==='seen')c.db.prepare('UPDATE store_digest SET seen=? WHERE owner=?').run(c.now,c.actor.id)
  else invalid(c,'action')
  return {ok:true}
}

function summary(c,start,end){
  const {sold,amount}=c.db.prepare(`SELECT count(*) sold,coalesce(sum(total),0) amount FROM trade_sales WHERE at>=? AND at<?`).get(start,end)
  const {created,expired}=c.db.prepare(`SELECT count(*) created,count(*) FILTER(WHERE status='expired') expired FROM trade_orders WHERE createdAt>=? AND createdAt<?`).get(start,end)
  const {returns}=c.db.prepare('SELECT coalesce(sum(qty),0) AS returns FROM trade_returns WHERE at>=? AND at<?').get(start,end)
  return {sold,created,amount,expired,returns}
}
function digest(c){
  const data=c.db.prepare('SELECT * FROM store_digest WHERE owner=?').get(c.actor.id)
  if(!data)return {subscribed:false}
  const periods=Math.floor((c.now-data.since)/week)
  const end=data.since+periods*week
  return {subscribed:true,due:periods>0&&data.seen<end,next:end+week,
    ...(periods>0?{end,...summary(c,end-week,end)}:{})}
}

function insights(c,{from,to,offset=0}){
  const [start,end]=after(c,from,to)
  if(!Number.isSafeInteger(offset)||offset<0)invalid(c,'offset')
  const steps=c.config.features.analytics?c.db.prepare(`SELECT stage,source,count(*) n FROM store_steps WHERE at>=? AND at<? GROUP BY stage,source`).all(start,end):[]
  const methods=c.db.prepare(`SELECT COALESCE(json_extract(f.data,'$.method.name'),'По договорённости') name,count(*) n
    FROM trade_orders o LEFT JOIN trade_fulfillment f ON f.orderId=o.id WHERE o.createdAt>=? AND o.createdAt<? GROUP BY 1 ORDER BY n DESC`).all(start,end)
  const delays=c.db.prepare(`SELECT
    AVG(CASE WHEN r.type='order.agreed' THEN r.at-o.createdAt END) agreed,
    AVG(CASE WHEN r.type='order.dispatched' THEN r.at-o.createdAt END) dispatched
    FROM trade_revisions r JOIN trade_orders o ON r.orderId=o.id WHERE r.at>=? AND r.at<?`).get(start,end)
  const {late}=c.db.prepare(`SELECT COUNT(*) late FROM trade_orders WHERE createdAt>=? AND createdAt<? AND
    ((status='new' AND expiresAt<=?) OR (status IN ('agreed','transit') AND agreedAt<=?) OR status='expired')`).get(start,end,c.now,c.now)
  const actors=c.db.prepare(`SELECT u.login,r.type,count(*) n FROM trade_revisions r JOIN core_users u ON u.id=r.actorId
    WHERE r.at>=? AND r.at<? GROUP BY u.id,r.type ORDER BY n DESC LIMIT 60`).all(start,end)
  const finance=c.db.prepare(`SELECT COUNT(*) checked,coalesce(sum(f.received),0) received,coalesce(sum(f.expense),0) expense
    FROM trade_sales s JOIN store_finance f ON s.id=f.saleId WHERE s.at>=? AND s.at<?`).get(start,end)
  const sales=c.can('settings')?c.db.prepare(`SELECT s.id,s.seq,s.total,s.at,f.received,f.expense FROM trade_sales s
    LEFT JOIN store_finance f ON f.saleId=s.id WHERE s.at>=? AND s.at<? ORDER BY s.seq DESC LIMIT 21 OFFSET ?`).all(start,end,offset):[]
  return {steps,methods,actors,late,finance,...delays,...summary(c,start,end),sales:sales.slice(0,20),more:sales.length>20}
}

function reconcile(c,{id,received,expense,previous}){
  if(typeof id!=='string'||!cash(received)||!cash(expense))invalid(c,'amount')
  if(!c.db.prepare('SELECT 1 FROM trade_sales WHERE id=?').get(id))c.fail('NOT_FOUND')
  const old=c.db.prepare('SELECT * FROM store_finance WHERE saleId=?').get(id)
  if((old?.received??null)!==previous?.received||(old?.expense??null)!==previous?.expense)c.fail('CONFLICT')
  c.db.prepare('INSERT OR REPLACE INTO store_finance VALUES(?,?,?)').run(id,received,expense)
  c.audit('sale.reconciled',id,{amount:received,total:expense})
  return {ok:true}
}

function demandRank(c){
  if(!c.config.features.saved)return {items:[]}
  const variants=c.s.goods.all(c).filter(p=>!p.published&&p.kind==='safe'&&c.allowedCategories.includes(p.categoryId))
  const requests=c.db.prepare('SELECT user_id,criteria FROM store_searches WHERE paused=0').all().map(r=>[r.user_id,JSON.parse(r.criteria)])
  const items=variants.map(p=>{
    const people=new Set()
    for(const [user,q] of requests){
      if(!p.price&&(q.max||q.min))continue
      if(matches(c,{...p,free:0},{...q,inStock:false}))people.add(user)
    }
    return {id:p.id,n:people.size}
  })
  return {items}
}

export const insightActions={
  'account.step':{access:'buyer',write:true,cache:false,run:step},
  'report.insights':{access:'reports',run:insights},
  'report.rank':{access:'reports',run:demandRank},
  'report.reconcile':{access:'settings',write:true,run:reconcile},
  'report.digest':{access:'settings',run:digest},
  'report.monitor':{access:'settings',write:true,run:monitor},
  'report.health':{access:'settings',run:storeHealth},
  'report.history':{access:'settings',run:history}
}
