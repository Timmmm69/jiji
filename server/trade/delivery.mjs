import { openPrivate, sealPrivate } from '../core/fulfillment.mjs'
import { invalid, iso, positive, string } from './common.mjs'
import { accepts, fields, validField, tariff } from '../../public/store/methods.mjs'

export const migrations=[`
CREATE TABLE trade_fulfillment (
 orderId TEXT PRIMARY KEY REFERENCES trade_orders(id),
 data TEXT NOT NULL CHECK(json_valid(data)), private TEXT NOT NULL
) STRICT;
CREATE TABLE trade_profiles (
 userId TEXT PRIMARY KEY, version INTEGER NOT NULL, private TEXT
) STRICT;`,
  "CREATE INDEX trade_fulfillment_tick ON trade_fulfillment(json_extract(data,'$.timer.at'))"]

function seal(c,id,value) {
  try { return sealPrivate(c.fulfillmentKey?.(),c.installId,id,value) }
  catch { c.fail('UNAVAILABLE') }
}
function reveal(c,id,text) {
  try { return openPrivate(c.fulfillmentKey?.(),c.installId,id,text) }
  catch { c.fail('UNAVAILABLE') }
}
export function validateRecipient(c,m,input) {
  const allowed=fields(m)
  if (!input || typeof input!=='object' || Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)))
    invalid(c,'recipient')
  const recipient={}
  for (const k of allowed) {
    const v=input[k]??''
    if (!validField(k,v)) invalid(c,'recipient.'+k)
    if (v.trim()) recipient[k]=v.trim()
  }
  return recipient
}
export function eligible(c,method,recipient,lines,total) {
  const categories=lines.map(line=>c.s.goods.get(c,line.variantId)?.categoryId)
  if (!accepts(method,recipient.city??'',total,categories)) invalid(c,'methodId','unavailable')
  positive(c,total+(tariff(method,total)??0),'total')
}
function methodFor(c,id) {
  const m=c.config.fulfillment?.methods.find(v=>v.id===id&&v.enabled)
  if (!m||c.mode==='local') invalid(c,'methodId','unavailable')
  return m
}
export function startDelivery(c,id,input,lines,total) {
  const f=c.config.fulfillment
  if (!f) {
    if (input.methodId!=null||input.recipient!=null) invalid(c,'methodId')
    return string(c,input.contact,'contact',300)
  }
  if (f.paused) c.fail('UNAVAILABLE')
  if (input.consent!==true) invalid(c,'consent','required')
  const method=methodFor(c,input.methodId)
  const recipient=validateRecipient(c,method,input.recipient)
  eligible(c,method,recipient,lines,total)
  const fee=tariff(method,total)
  if (input.fee!==fee) invalid(c,'fee','changed')
  const data={method,fee,seller:f.seller,support:f.support,timezone:c.config.timezone,events:[]}
  addEvent(c,data,'created')
  c.db.prepare('INSERT INTO trade_fulfillment VALUES(?,?,?)').run(id,JSON.stringify(data),seal(c,id,{recipient}))
  return '•••'
}
export function addEvent(c,data,stage) {
  data.stage=stage
  data.events.push({stage,at:iso(c.now),source:c.actor.role==='buyer'?'Покупатель':
    c.actor.role==='system'?'Система':'Продавец'})
}
export function delivery(c,id) {
  const record=c.db.prepare('SELECT * FROM trade_fulfillment WHERE orderId=?').get(id)
  if (!record) return
  let secret
  return {data:JSON.parse(record.data),
    get secret(){return secret??=reveal(c,id,record.private)},
    save(){
      c.db.prepare('UPDATE trade_fulfillment SET data=?,private=? WHERE orderId=?')
        .run(JSON.stringify(this.data),secret?seal(c,id,secret):record.private,id)
    }}
}
export function decorate(c,row,order,desk) {
  const d=delivery(c,row.id)
  if (!d) return
  const {assignee,packed,timer,...data}=d.data
  if (row.status==='expired') data.stage='expired'
  const holdExpired=data.stage==='ready'&&Date.parse(data.holdUntil)<=c.now
  if (data.stage==='ready') order.overdue=holdExpired
  if (data.rescheduleUntil||data.cancelRequest) order.overdue=true
  if (data.claim?.returnId) {
    data.claim.decision=c.db.prepare('SELECT decision FROM trade_returns WHERE id=?').get(data.claim.returnId)?.decision??null
  }
  if (data.offer) {
    data.offer.expired=!!data.offer.expired||Date.parse(data.offer.until)<=c.now
    if (data.offer.expired&&row.status==='agreed') order.overdue=true
    if (data.offer.lines?.some(l=>!c.visible(c.s.goods.get(c,l.variantId)))&&!desk)
      data.offer={unavailable:true,expired:data.offer.expired,until:data.offer.until}
  }
  if (desk) {
    Object.assign(data,{assignee,packed,internalNote:d.secret.internalNote})
    order.contact=d.secret.recipient.phone||d.secret.recipient.contact
  } else if (row.status==='agreed'&&data.stage==='ready'&&!holdExpired&&!data.cancelRequest&&
    !data.reduction&&!data.offer&&c.actor.role==='buyer'&&c.actor.id===row.userId&&c.actor.channel!=='bot') {
    data.codeValue=d.secret.code
  }
  if (row.saleId) {
    data.receipts=c.db.prepare(`SELECT l.variantId,l.qty,coalesce(sum(r.qty),0) returned FROM trade_sale_lines l
      LEFT JOIN trade_returns r ON l.saleId=r.saleId AND l.variantId=r.variantId
      WHERE l.saleId=? GROUP BY l.variantId`).all(row.saleId)
  }
  order.delivery=data
}
function profile(c) {
  if (c.mode==='local'||c.actor.channel==='bot') c.fail('FORBIDDEN')
  const r=c.db.prepare('SELECT * FROM trade_profiles WHERE userId=?').get(c.actor.id)
  return {version:r?.version??0,...(r?.private?reveal(c,'profile:'+c.actor.id,r.private):{})}
}
function storeProfile(c,input,clear=false) {
  if (c.mode==='local'||c.actor.channel==='bot') c.fail('FORBIDDEN')
  const current=c.db.prepare('SELECT version FROM trade_profiles WHERE userId=?').get(c.actor.id)?.version??0
  if (current!==input.version) c.fail('CONFLICT',{version:current})
  let value=null
  if (!clear) {
    if (input.consent!==true) invalid(c,'consent')
    const m=methodFor(c,input.methodId)
    const recipient=validateRecipient(c,m,input.recipient)
    if (!accepts(m,recipient.city??'',m.min,[])) invalid(c,'recipient.city','unavailable')
    delete recipient.comment
    delete recipient.instruction
    delete recipient.window
    value=seal(c,'profile:'+c.actor.id,{methodId:m.id,kind:m.kind,carrier:m.carrier,recipient})
  }
  c.db.prepare('INSERT OR REPLACE INTO trade_profiles VALUES(?,?,?)').run(c.actor.id,current+1,value)
  c.audit(clear?'profile.clear':'profile.save',c.actor.id,{version:current+1})
  return {version:current+1}
}
export const profileActions={
  'order.profile':{access:'buyer',run:profile},
  'order.saveProfile':{access:'buyer',write:true,run:storeProfile},
  'order.clearProfile':{access:'buyer',write:true,run:(c,p)=>storeProfile(c,p,true)}
}
