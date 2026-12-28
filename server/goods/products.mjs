export const schema = `
CREATE TABLE IF NOT EXISTS goods_series (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, brand TEXT NOT NULL, categoryId TEXT NOT NULL,
  kind TEXT NOT NULL, seriesCover TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS goods_variants (
  id TEXT PRIMARY KEY, seriesId TEXT NOT NULL REFERENCES goods_series(id),
  label TEXT NOT NULL, description TEXT NOT NULL, attrs TEXT NOT NULL,
  price INTEGER CHECK(price > 0), published INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1, variantCover TEXT,
  appeared INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS goods_by_series ON goods_variants(seriesId);
CREATE TABLE IF NOT EXISTS goods_seed (name TEXT PRIMARY KEY) STRICT;
`

const select = `SELECT v.id,v.seriesId,s.title,s.brand,s.categoryId,s.kind,v.description,v.label,v.attrs,v.price,v.published,v.version,s.seriesCover,v.variantCover,
  v.id AS sku,d.publishedAt,COALESCE(d.note,'') AS note,COALESCE(d.extras!='[]',0) AS hasExtras,COALESCE(g.thumb,h.thumb) AS thumb,COALESCE(g.count,h.count,0) AS imageCount,
  CASE WHEN g.entity IS NOT NULL THEN 'variant' WHEN h.entity IS NOT NULL THEN 'series' END AS imageScope
  FROM goods_variants v JOIN goods_series s ON s.id=v.seriesId
  LEFT JOIN goods_details d ON d.variantId=v.id
  LEFT JOIN goods_gallery g ON g.entity='variant:'||v.id
  LEFT JOIN goods_gallery h ON h.entity='series:'||v.seriesId`
const product = r => r ? { ...r, attrs: JSON.parse(r.attrs), published: Boolean(r.published) } : null
export function get(c,id,withImages=false) {
  const item=typeof id === 'string' ? product(c.db.prepare(select+' WHERE v.id=?').get(id)) : null
  if(withImages===true&&item?.imageScope){
    const key=item.imageScope+':'+(item.imageScope==='series'?item.seriesId:id)
    const frames=JSON.parse(c.db.prepare('SELECT body FROM goods_gallery WHERE entity=?').get(key).body)
    item.images=frames.map(f=>f.image)
    item.thumbs=frames.map(f=>f.thumb)
  }
  return item
}
export const all = c => c.db.prepare(select+' ORDER BY v.rowid').all().map(product)
export const norm = s => s.normalize('NFKC').toLowerCase().replaceAll('ё','е').replace(/\s+/gu,' ').trim()

export function invalid(c,field,reason='value') {
  c.fail('VALIDATION',{field,reason})
}
export function clean(c,s,field,max,optional=false) {
  if (typeof s !== 'string' || s.length>max || (!optional && !s.trim()) ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f<>\u202a-\u202e\u2066-\u2069]/u.test(s)) invalid(c,field)
  return s.trim()
}
function cover(c,id) {
  if (id == null) return null
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)) invalid(c,'cover')
  return id
}
export function current(c,id,version) {
  const p = get(c,id)
  if (!p) c.fail('NOT_FOUND')
  if (p.version !== version) c.fail('CONFLICT',{id:p.id,version:p.version})
  return p
}
export function category(c,id) {
  const cat = c.config.categories.find(x=>x.id===id)
  if (!cat) invalid(c,'categoryId')
  return cat
}

function attributes(c,cat,attrs) {
  if (!attrs || typeof attrs!=='object' || Array.isArray(attrs)) invalid(c,'attrs')
  const fields = cat.fields ?? []
  const values = {}
  for (const [key,value] of Object.entries(attrs)) {
    const field=fields.find(f=>f.id===key)
    if (!field || ['__proto__','constructor','prototype'].includes(key)) invalid(c,'attrs')
    const text = clean(c,value,'attrs',200,true)
    if (text && field.type==='select' && !field.values.includes(text)) invalid(c,'attrs')
    if (text && field.type==='number' && !/^-?\d+(?:[.,]\d+)?$/u.test(text)) invalid(c,'attrs')
    if (text) values[key] = text
  }
  if (fields.some(f=>f.required && !Object.hasOwn(values,f.id))) invalid(c,'attrs','missing')
  return values
}

export function save(c,input) {
  if (!input || typeof input!=='object' || Array.isArray(input)) invalid(c,'product')
  const old = input.id ? current(c,input.id,input.version) : null
  const p = {...old,...input}
  if ((input.price!==undefined && input.price!==(old?.price??null)) ||
      (input.published!==undefined && input.published!==(old?.published??false))) c.fail('FORBIDDEN')
  const seriesId = p.seriesId || c.id()
  if (typeof seriesId!=='string') invalid(c,'seriesId')
  const series = c.db.prepare('SELECT * FROM goods_series WHERE id=?').get(seriesId)
  if (p.seriesId && !series) c.fail('NOT_FOUND')
  const join = series && old?.seriesId!==seriesId
  const cat = category(c,join ? series.categoryId : p.categoryId)
  if (c.mode==='local' && cat.kind!=='regulated') c.fail('CHANNEL_CLOSED')
  if (c.cloud && (cat.kind!=='safe' || !c.cloud.categories?.includes(cat.id))) c.fail('CHANNEL_CLOSED')
  if ((series && cat.id!==series.categoryId) || (old && (old.kind!==cat.kind || old.categoryId!==cat.id)) ||
      (join && input.categoryId!==undefined && input.categoryId!==cat.id) ||
      (input.kind!=null && input.kind!==cat.kind)) c.fail('FORBIDDEN')
  const title = clean(c,join ? series.title : p.title,'title',180)
  const brand = clean(c,join ? series.brand : p.brand??'','brand',100,true)
  const shared = cover(c,join ? series.seriesCover : p.seriesCover)
  const own = cover(c,p.variantCover)
  const label = clean(c,p.label??'','label',200,true)
  const description = clean(c,p.description??'','description',2000,true)
  const attrs = attributes(c,cat,p.attrs??{})
  const id = old?.id ?? c.id()
  if (!series) {
    c.db.prepare('INSERT INTO goods_series VALUES(?,?,?,?,?,?)').run(seriesId,title,brand,cat.id,cat.kind,shared)
  } else if (title!==series.title || brand!==series.brand || shared!==series.seriesCover) {
    c.db.prepare('UPDATE goods_series SET title=?,brand=?,seriesCover=? WHERE id=?').run(title,brand,shared,seriesId)
    c.db.prepare('UPDATE goods_variants SET version=version+1 WHERE seriesId=? AND id<>?').run(seriesId,id)
  }
  const values = [seriesId,label,description,JSON.stringify(attrs),own,id]
  if (old) {
    c.db.prepare('UPDATE goods_variants SET seriesId=?,label=?,description=?,attrs=?,variantCover=?,version=version+1 WHERE id=?').run(...values)
  } else {
    c.db.prepare('INSERT INTO goods_variants(seriesId,label,description,attrs,variantCover,id,createdAt) VALUES(?,?,?,?,?,?,?)').run(...values,c.now)
  }
  if ((series?.seriesCover??null)!==shared) c.audit('goods.seriesCover',seriesId,{from:series?.seriesCover??'',to:shared??''})
  if ((old?.variantCover??null)!==own) c.audit('goods.variantCover',id,{from:old?.variantCover??'',to:own??''})
  c.audit('goods.save',id,{version:(old?.version??0)+1})
  return get(c,id)
}

function change(c,p,field) {
  const old = current(c,p.id,p.version)
  if (field==='price') {
    if (!Number.isSafeInteger(p.price) || p.price<1 || p.price>Math.floor(Number.MAX_SAFE_INTEGER/100000)) invalid(c,'price')
    c.db.prepare('UPDATE goods_variants SET price=?,version=version+1 WHERE id=?').run(p.price,p.id)
  } else {
    if (typeof p.published!=='boolean') invalid(c,'published')
    if (p.published && (!old.price || !category(c,old.categoryId).active)) c.fail('INVALID_STATE')
    c.db.prepare('UPDATE goods_variants SET published=?,version=version+1 WHERE id=?').run(Number(p.published),p.id)
    if(p.published&&!old.published) c.db.prepare(`INSERT INTO goods_details(variantId,publishedAt) VALUES(?,?)
      ON CONFLICT(variantId) DO UPDATE SET publishedAt=excluded.publishedAt`).run(p.id,c.now)
  }
  const item = get(c,p.id)
  c.audit('goods.'+field,p.id,{[field]:p[field],version:item.version})
  // Stock can first become positive during a recount. An already published
  // item was then visible before this edit, even on older databases without
  // the marker. Neither a price change nor a later relisting is an arrival.
  if ((item.published || old.published) && item.price && item.kind===(c.mode==='local'?'regulated':'safe') && c.s.trade.stock(c,item.id).free>0) {
    const first = c.db.prepare('UPDATE goods_variants SET appeared=1 WHERE id=? AND appeared=0').run(p.id)
    if (first.changes && !old.published && item.published) c.s.store.arrive(c,p.id,'new','goods:first:'+p.id)
  }
  return {product:item}
}

function list(c,p) {
  const {q='',categoryId,filter,offset=0,limit=100} = p
  if (!Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(limit) || limit<1 || limit>1000) invalid(c,'limit')
  const query = norm(clean(c,q,'q',300,true))
  if (filter && !['unpriced','hidden','low','uncovered','covered','new'].includes(filter)) invalid(c,'filter')
  const seen = new Set()
  const results = []
  if (p.id!==undefined && typeof p.id!=='string') invalid(c,'id')
  const ids=p.ids ?? (p.id===undefined ? undefined : [p.id])
  if (ids!==undefined && (!Array.isArray(ids) || !ids.length || ids.length>50 ||
      ids.some(id=>typeof id!=='string'||!id||id.length>240) || p.id!==undefined && p.ids!==undefined))
    invalid(c,'ids')
  const source=ids===undefined ? c.db.prepare(select+' ORDER BY v.rowid DESC').iterate()
    : c.db.prepare(select+' WHERE v.id IN ('+ids.map(()=>'?').join(',')+') ORDER BY v.rowid DESC').iterate(...ids)
  for (const r of source) {
    const item = product(r)
    if (categoryId && categoryId!==item.categoryId) continue
    if (query && !norm([item.sku,item.title,item.brand,item.label,...Object.values(item.attrs)].join(' ')).includes(query)) continue
    if (filter==='unpriced' && item.price!=null || filter==='hidden' && item.published ||
        filter==='new' && (item.published || item.price!=null) ||
        filter==='covered' && !item.seriesCover && !item.variantCover && !item.thumb) continue
    if (filter==='uncovered') {
      if (item.seriesCover || item.variantCover || item.thumb || seen.has(item.seriesId)) continue
      seen.add(item.seriesId)
    }
    if (filter==='low') {
      const stock = c.s.trade.stock(c,item.id)
      if (stock.free>2) continue
      item.stock = stock
    }
    results.push(item)
  }
  const items = results.slice(offset,offset+limit).map(item=>({...item,stock:item.stock??c.s.trade.stock(c,item.id)}))
  const safe=c.mode!=='local'&&c.mode!=='closed'&&c.approved&&c.s.goods.channelSafe(c)
  const extras=c.db.prepare('SELECT extras FROM goods_details WHERE variantId=?')
  for(const item of items){
    item.channelAllowed=safe&&c.allowedCategories.includes(item.categoryId)
    if(c.can('content'))item.extras=item.hasExtras?JSON.parse(extras.get(item.id).extras):[]
  }
  return {items,total:results.length}
}

export const actions = {
  'goods.hideMany': {access:'publish',write:true,run:(c,{items})=>{
    if(!Array.isArray(items)||!items.length||items.length>50||new Set(items.map(i=>i?.id)).size!==items.length) invalid(c,'items')
    for(const row of items) {
      if(!row||!current(c,row.id,row.version).published)c.fail('CONFLICT')
      change(c,{id:row.id,version:row.version,published:false},'published')
    }
    return {count:items.length}
  }},
  'goods.list': {access:'desk',write:false,run:list},
  'goods.save': {access:'content',write:true,run:(c,p)=>({product:save(c,p.product)})},
  'goods.price': {access:'price',write:true,run:(c,p)=>change(c,p,'price')},
  'goods.publish': {access:'publish',write:true,run:(c,p)=>change(c,p,'published')}
}
