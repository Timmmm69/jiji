export class Failure extends Error {
  constructor(code,details) { super(code); this.code=code; this.details=details }
}
export function fail(code,details={}) { throw new Failure(code,details) }

export const extras=['content','receive','price','stock','publish','reports']
const roles={
  owner:['public','desk','orders','sell',...extras,'team','settings'],
  seller:['public','desk','orders','sell'],editor:['public','desk','content'],
  buyer:['public','buyer'],system:['internal'],guest:[]
}
export function resolveActor(db,actor) {
  if (!actor?.id || !Object.hasOwn(roles,actor.role)) fail('UNAUTHORIZED')
  const {id,role,channel}=actor
  if (role==='buyer'?!['web','mini','bot'].includes(channel):role==='system'?channel!=='job':channel!=='desk') fail('FORBIDDEN')
  const rights=[...roles[role]]
  if (channel==='desk'&&role!=='guest') {
    const row=db.prepare('SELECT active,role,rights FROM core_users WHERE id=?').get(id)
    // Only isolated factories without any accounts accept synthetic staff.
    if (row ? !row.active || row.role!==role : db.prepare('SELECT 1 FROM core_users LIMIT 1').get())
      fail('UNAUTHORIZED')
    if (role==='seller') rights.push(...(row?JSON.parse(row.rights):actor.rights??[]).filter(r=>extras.includes(r)))
  }
  return {id,role,channel,rights}
}

export function allowChannel(c) {
  return c.allowedCategories.length>0 && c.s.goods?.channelSafe?.(c)===true
}
export function canDisplay(c) {
  if (!allowChannel(c)) return false
  if (c.s.goods.hasVisible) return c.s.goods.hasVisible(c)
  if (!c.s.goods.all) return true // Isolated service fixtures may have no catalogue.
  return c.s.goods.all(c).some(p=>c.allowedCategories.includes(p.categoryId)&&visible(c,p))
}
export function visible(c,p) {
  if (c.mode==='closed'||!c.approved||!p||!p.published||!Number.isSafeInteger(p.price)||p.price<=0) return false
  if (c.mode==='local' && (c.cloud || !['web','desk','job'].includes(c.actor.channel))) return false
  const kind=c.mode==='local'?'regulated':'safe'
  if (p.kind!==kind) return false
  if (['mini','bot'].includes(c.actor.channel)&&!c.allowedCategories.includes(p.categoryId)) return false
  return c.config.categories.some(cat=>cat.id===p.categoryId&&cat.active&&cat.kind===kind)
}
export function writeAudit(c,type,entityId,details={}) {
  const safe={}
  for (const [k,v] of Object.entries(details)) {
    if (/^(version|fromVersion|toVersion|revision|count|rows|qty|delta|amount|total|price|oldPrice|newPrice|active|published|status|from|to|action|role|kind|type|reason)$/.test(k)
        && ['string','boolean','number'].includes(typeof v))
      safe[k]=typeof v==='string'?v.slice(0,240).replace(/(?:[+\d][\d ()-]{6,}\d|\S+@\S+|@[\w.]+|[\w-]{32,})/g,'…'):v
  }
  c.db.prepare('INSERT INTO core_log(at,actorId,type,entityId,details) VALUES(?,?,?,?,?)')
    .run(new Date(c.now).toISOString(),c.actor.id,type,String(entityId??''),JSON.stringify(safe))
}
