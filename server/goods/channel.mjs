import { all, clean, current, get, invalid, norm, save } from './products.mjs'
import { describe, variantKey } from './match.mjs'

export const schema = `
CREATE TABLE IF NOT EXISTS goods_sources(
  sourceId TEXT PRIMARY KEY, categoryId TEXT NOT NULL, generation INTEGER NOT NULL, enabled INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS goods_posts(
  draftId TEXT PRIMARY KEY, sourceId TEXT NOT NULL REFERENCES goods_sources(sourceId),
  generation INTEGER NOT NULL, categoryId TEXT NOT NULL, batch TEXT NOT NULL, version INTEGER NOT NULL,
  updated INTEGER NOT NULL, body TEXT NOT NULL, UNIQUE(sourceId,batch)
) STRICT;
CREATE TABLE IF NOT EXISTS goods_messages(
  sourceId TEXT NOT NULL REFERENCES goods_sources(sourceId), messageId TEXT NOT NULL,
  draftId TEXT NOT NULL REFERENCES goods_posts(draftId), editedAt INTEGER NOT NULL,
  text TEXT NOT NULL, attachments TEXT NOT NULL, PRIMARY KEY(sourceId,messageId)
) STRICT;
CREATE INDEX IF NOT EXISTS goods_messages_draft ON goods_messages(draftId);
CREATE INDEX IF NOT EXISTS goods_posts_updated ON goods_posts(updated);
`

const identifier = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s)
const asSource = r => r ? {...r, enabled: Boolean(r.enabled)} : null
export function source(c,sourceId) {
  return identifier(sourceId) ? asSource(c.db.prepare('SELECT * FROM goods_sources WHERE sourceId=?').get(sourceId)) : null
}
function allowed(c,id) {
  return c.allowedCategories.includes(id) &&
    c.config.categories.some(cat=>cat.id===id && cat.kind==='safe' && cat.active)
}
export function sourcesSafe(c) {
  return c.db.prepare('SELECT DISTINCT categoryId FROM goods_sources WHERE enabled=1').all().every(r=>allowed(c,r.categoryId))
}

function configure(c,{sourceId,categoryId,enabled,generation}) {
  if (!identifier(sourceId) || (c.mode==='pilot' && !/^-\d{1,16}$/.test(sourceId))) invalid(c,'sourceId')
  if (typeof enabled!=='boolean') invalid(c,'enabled')
  const old = source(c,sourceId)
  if (generation!==(old?.generation??0)) c.fail('CONFLICT',{generation:old?.generation??0})
  if (enabled) {
    if (c.mode==='closed' || !allowed(c,categoryId)) c.fail('CHANNEL_CLOSED')
  } else {
    if (!old) c.fail('NOT_FOUND')
    categoryId = old.categoryId
  }
  c.db.prepare(`INSERT INTO goods_sources VALUES(?,?,?,?)
    ON CONFLICT(sourceId) DO UPDATE SET categoryId=excluded.categoryId,
    generation=excluded.generation,enabled=excluded.enabled`).run(sourceId,categoryId,generation+1,Number(enabled))
  c.audit('channel.source',sourceId,{version:generation+1,active:enabled})
  return {source:source(c,sourceId)}
}

function active(c,{sourceId,generation}) {
  const src = source(c,sourceId)
  return c.mode!=='closed' && src?.enabled && generation===src.generation &&
    allowed(c,src.categoryId) && c.s.goods.channelSafe(c) ? src : null
}

// The post contributes only editorial fields. Numbers, stock notices and prices
// never become structured quantities, cover IDs or offers.
const unnumber = value => value.trim().replace(/^(?:[•*–—-]\s*|(?:№|#)?\s*\d{1,3}[.)]\s*(?=\p{L}))/u,'')
const hint = /^(?:цена|стоимость|в наличии|в продаже|остаток|наличие|количество|кол-во|на складе|поступление|заказать|https?:|@)(?=$|[\s:,./-])|^\d+(?:[.,]\d+)?\s*(?:шт|₽|р\.|руб|€|\$)/iu
const trimOffer = value => value.replace(/(?:^|[\s,|·–—-]+)(?:в наличии|на складе|цена[ :]|стоимость[ :]|(?:от\s+)?\d+(?:[.,]\d+)?\s*(?:шт|₽|р\.|руб|€|\$)).*$/iu,'').trim()
function parse(messages,cat) {
  const names = new Map()
  for (const f of cat.fields) {
    for (const name of [f.id,f.title,...(f.aliases||[])]) names.set(norm(name),f.id)
  }
  const byColor = cat.fields.find(f=>f.id==='color')
  if (byColor) names.set('цвета','color')
  const captions = []
  for (const msg of messages) {
    const common = {}, options = [], notes = []
    let list = false, heading = '', brand = ''
    for (const line of msg.text.split(/\r?\n/)) {
      const raw = line.trim()
      const value = trimOffer(unnumber(raw))
      if (!value || hint.test(value)) continue
      const pair = value.match(/^([^:]{1,60}):\s*(.*)$/u)
      const key = pair ? norm(pair[1]) : ''
      const v = pair?.[2].trim()
      if (['бренд','марка'].includes(key)) { brand ||= v; continue }
      if (['серия','название','модель'].includes(key) && !names.has(key)) { heading = v; continue }
      if (key==='описание') { notes.push(v); continue }
      const attr = names.get(key)
      if (attr || ['варианты','вариант'].includes(key)) {
        const field = attr || byColor?.id
        const parts = (attr && attr!=='color' ? [v] : v.split(/[,;|]/u)).map(unnumber).filter(Boolean)
        list = !v
        if (parts.length===1 && attr && attr!=='color') common['attrs.'+attr] = parts[0]
        else for (const part of parts) options.push({label:part,...(field && {['attrs.'+field]:part})})
      } else if (list || raw!==unnumber(raw)) {
        options.push({label:value,...(byColor && {'attrs.color':value})})
      } else if (!heading) {
        const {product}=describe(value,'шт')
        if (product.categoryId===cat.id) {
          heading=product.title
          brand ||= product.brand
          for (const f of cat.fields) if (product.attrs[f.id]) common['attrs.'+f.id]=product.attrs[f.id]
          if (product.description) notes.push(product.description)
          continue
        }
        const [first,...rest] = value.split(/\s+·\s+/u)
        if (rest.length) brand ||= first
        heading = rest.length ? rest.join(' · ') : first
      } else notes.push(value)
    }
    if (notes.length) common.description = notes.join('\n')
    if (heading || options.length || Object.keys(common).length)
      captions.push({messageId:msg.messageId,common,options,heading,brand})
  }
  const rows = new Map()
  const primary = captions.find(x=>x.heading)
  const general = {...primary?.common}
  delete general['attrs.color']
  for (const cap of captions) {
    const title = cap.heading || primary?.heading || ''
    const related = primary && norm(title)===norm(primary.heading) && (!cap.brand || norm(cap.brand)===norm(primary.brand))
    const brand = cap.brand || (related ? primary.brand : '')
    if (related && !cap.options.length && !cap.common['attrs.color'] &&
        captions.some(x=>(!x.heading || norm(x.heading)===norm(title)) && (!x.brand || norm(x.brand)===norm(brand)) &&
          (x.options.length || x.common['attrs.color']))) continue
    for (const option of cap.options.length ? cap.options : [{}]) {
      const fields = {title,brand,...(related ? general : {}),...cap.common,...option}
      const spec = fields['attrs.format'] || fields['attrs.size']
      fields.label = [spec,fields['attrs.color'] || fields.label].filter(Boolean).join(' · ')
      const key = JSON.stringify([title,brand,fields.label,...cat.fields.map(f=>fields['attrs.'+f.id]||'')].map(norm))
      if (!rows.has(key)) rows.set(key,{messageId:cap.messageId,fields})
    }
  }
  return [...rows.values()]
}

// A list position is not a variant identity. Keep removed links and manual edits
// on their own rows, even if a new option happens to occupy the same position.
function mergeRows(c,previous,parsed) {
  if (parsed.length>50) invalid(c,'variants','limit')
  const pending = new Set(previous)
  const identity = fields=>norm(fields['attrs.color'] || fields.label)
  const series = fields=>JSON.stringify([norm(fields.brand),norm(fields.title)])
  const matched = new Map()
  for (const equal of [
    (r,p)=>series(r.original)===series(p.fields) && norm(r.original.label)===norm(p.fields.label),
    (r,p)=>r.messageId===p.messageId && identity(r.original)===identity(p.fields),
    (r,p)=>series(r.original)===series(p.fields) && identity(r.original)===identity(p.fields),
    // For a single linked item, a colour correction is a proposal for review.
    (r,p)=>r.variantId && !r.missing && series(r.original)===series(p.fields) &&
      (r.messageId===p.messageId || !r.messageId && previous.length===1 && parsed.length===1) &&
      !previous.some(other=>other!==r && other.messageId===r.messageId) &&
      !parsed.some(other=>other!==p && other.messageId===p.messageId)
  ]) {
    for (const p of parsed) {
      if (matched.has(p)) continue
      const options = [...pending].filter(r=>equal(r,p))
      if (options.length!==1 || parsed.some(other=>other!==p && !matched.has(other) && equal(options[0],other))) continue
      matched.set(p,options[0])
      pending.delete(options[0])
    }
  }
  const rows = parsed.map(p=>({...(matched.get(p)??{rowId:c.id(),manual:{}}),
    messageId:p.messageId,original:p.fields,missing:false}))
  for (const row of pending) {
    if (row.variantId || Object.keys(row.manual).length) rows.push({...row,missing:true})
  }
  if (rows.length>50) invalid(c,'variants','limit')
  return rows
}

function messages(c,id) {
  return c.db.prepare('SELECT messageId,editedAt,text,attachments FROM goods_messages WHERE draftId=? ORDER BY length(messageId),messageId')
    .all(id).map(m=>({...m,editedAt:new Date(m.editedAt).toISOString(),attachments:JSON.parse(m.attachments)}))
}
function persist(c,draft,rows) {
  c.db.prepare('UPDATE goods_posts SET version=version+1,updated=?,body=? WHERE draftId=?')
    .run(c.now,JSON.stringify(rows),draft.draftId)
}
export function ingest(c,p) {
  const src = active(c,p)
  const ignored = {draftId:null,ignored:true}
  if (!src) return ignored
  const {sourceId,generation,categoryId} = src
  const {messageId,groupId=null,text='',attachments=[],editedAt} = p
  if (!identifier(messageId) || groupId!==null && !identifier(groupId)) invalid(c,'messageId')
  if (!Array.isArray(attachments) || attachments.length>10 || !attachments.every(identifier)) invalid(c,'attachments')
  if (typeof editedAt!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(editedAt) || !Number.isFinite(Date.parse(editedAt))) invalid(c,'editedAt')
  const stamp = Date.parse(editedAt)
  if (new Date(stamp).toISOString().slice(0,19)!==editedAt.slice(0,19)) invalid(c,'editedAt')
  const batch = groupId===null ? 'm:'+messageId : 'g:'+groupId
  const old = c.db.prepare('SELECT draftId,editedAt FROM goods_messages WHERE sourceId=? AND messageId=?').get(sourceId,messageId)
  let draft = c.db.prepare('SELECT * FROM goods_posts WHERE sourceId=? AND batch=?').get(sourceId,batch)
  if (draft && draft.generation!==generation || old && old.draftId!==draft?.draftId) return ignored
  if (old && stamp<=old.editedAt) return {draftId:old.draftId,ignored:true}
  const caption = clean(c,text,'text',4096,true)
  if (!draft) {
    draft = {draftId:c.id(),body:'[]'}
    c.db.prepare("INSERT INTO goods_posts VALUES(?,?,?,?,?,0,?,'[]')").run(draft.draftId,sourceId,generation,categoryId,batch,c.now)
  }
  const {draftId} = draft
  if (!old && c.db.prepare('SELECT COUNT(*) AS n FROM goods_messages WHERE draftId=?').get(draftId).n>=10) invalid(c,'groupId','limit')
  c.db.prepare('INSERT INTO goods_messages VALUES(?,?,?,?,?,?) ON CONFLICT(sourceId,messageId) DO UPDATE SET editedAt=excluded.editedAt,text=excluded.text,attachments=excluded.attachments')
    .run(sourceId,messageId,draftId,stamp,caption,JSON.stringify(attachments))
  const rows = parse(messages(c,draftId),c.config.categories.find(x=>x.id===categoryId))
  persist(c,draft,mergeRows(c,JSON.parse(draft.body),rows))
  c.audit('channel.ingest',draftId,{version:generation,action:old?'edit':'add',rows:rows.length})
  return {draftId,ignored:false}
}

function load(c,id) {
  if (!identifier(id)) invalid(c,'draftId')
  const d = c.db.prepare('SELECT * FROM goods_posts WHERE draftId=?').get(id)
  if (!d) c.fail('NOT_FOUND')
  return {...d,rows:JSON.parse(d.body)}
}
const needsReview = row=>!!row.variantId && !row.missing &&
  [...new Set([...Object.keys(row.original),...Object.keys(row.reviewed)])].some(key=>(row.original[key]??'')!==(row.reviewed[key]??''))
function summary(d) {
  return {draftId:d.draftId,sourceId:d.sourceId,categoryId:d.categoryId,generation:d.generation,version:d.version,
    groupId:d.batch.startsWith('g:') ? d.batch.slice(2) : null,
    updatedAt:new Date(d.updated).toISOString(),title:d.rows[0]?.manual.title ?? d.rows[0]?.original.title ?? '',
    count:d.rows.length,accepted:d.rows.filter(r=>r.variantId).length,pending:d.rows.filter(needsReview).length}
}
function list(c,{offset=0}) {
  if (!Number.isSafeInteger(offset) || offset<0) invalid(c,'offset')
  const sources = c.db.prepare(`SELECT s.*,(SELECT max(m.editedAt) FROM goods_posts p JOIN goods_messages m ON p.draftId=m.draftId
    WHERE p.sourceId=s.sourceId AND p.generation=s.generation) AS lastPost FROM goods_sources s ORDER BY s.rowid DESC`).all().map(asSource)
  const drafts = c.db.prepare('SELECT * FROM goods_posts ORDER BY updated DESC,rowid DESC LIMIT 21 OFFSET ?').all(offset)
  return {sources,categories:c.allowedCategories.filter(id=>allowed(c,id)),open:c.s.goods.channelSafe(c),more:drafts.length>20,
    drafts:drafts.slice(0,20).map(d=>summary({...d,rows:JSON.parse(d.body)}))}
}
function fieldsOf(item) {
  return {title:item.title,brand:item.brand,label:item.label,description:item.description,
    ...Object.fromEntries(Object.entries(item.attrs).map(([id,v])=>['attrs.'+id,v]))}
}
const fieldsFor = (c,d) => ['title','brand','label','description',...(c.config.categories.find(cat=>cat.id===d.categoryId)?.fields??[]).map(f=>'attrs.'+f.id)]
function values(row) {
  return {...row.original,...row.manual}
}
function matches(items,fields) {
  const title=norm(fields.title), brand=norm(fields.brand)
  return items.filter(p=>norm(p.title)===title && (!brand || norm(p.brand)===brand))
}
function exact(item,fields) {
  const attrs = Object.fromEntries(Object.entries(fields).filter(([k,v])=>k.startsWith('attrs.') && v).map(([k,v])=>[k.slice(6),v]))
  return variantKey(item)===variantKey({...item,attrs,label:fields.label})
}
function difference(row,item,keys) {
  const incoming=values(row), before=fieldsOf(item)
  return keys.filter(k=>{
    const proposed = incoming[k]??''
    const changed = row.reviewed ? (row.reviewed[k]??'')!==proposed : Boolean(proposed)
    return changed && proposed!==(before[k]??'')
  }).map(k=>({key:k,from:before[k]??'',to:incoming[k]??''}))
}
function catalog(c,d) {
  return all(c).filter(x=>x.categoryId===d.categoryId && x.kind==='safe')
}
function inspect(c,{draftId}) {
  const d=load(c,draftId), posts=messages(c,draftId), products=catalog(c,d)
  const keys=fieldsFor(c,d)
  const rows=d.rows.map(row=>{
    const item=row.variantId && get(c,row.variantId)
    const fields=values(row)
    const candidates=item ? [item] : matches(products,fields).sort((a,b)=>Number(exact(b,fields))-Number(exact(a,fields)))
    return {rowId:row.rowId,fields,manual:Object.keys(row.manual),missing:row.missing,variantId:row.variantId??null,pending:needsReview(row),
      candidates:candidates.map(x=>({id:x.id,version:x.version,brand:x.brand,title:x.title,label:x.label,attrs:x.attrs,
        exact:exact(x,fields),changes:difference(row,x,keys)}))}
  })
  return {...summary(d),messages:posts,attachments:[...new Set(posts.flatMap(m=>m.attachments))],rows,active:!!active(c,d)}
}

function edit(c,p,apply) {
  const d=load(c,p.draftId)
  if (p.version!==d.version) c.fail('CONFLICT',{version:d.version})
  if (!active(c,d)) c.fail('CHANNEL_CLOSED')
  const row=d.rows.find(r=>r.rowId===p.rowId)
  if (!row || row.missing) c.fail('INVALID_STATE')
  const keys=fieldsFor(c,d)
  const patch=p.fields??{}
  if (typeof patch!=='object' || Array.isArray(patch)) invalid(c,'fields')
  if (row.variantId && Object.keys(patch).length) c.fail('INVALID_STATE')
  for (const [k,v] of Object.entries(patch)) {
    if (!keys.includes(k)) invalid(c,'fields')
    const text=clean(c,v,k,({title:180,brand:100,description:2000})[k]??200,true)
    if (text===(row.original[k]??'')) delete row.manual[k]
    else row.manual[k]=text
  }
  if (apply) {
    const proposed=values(row)
    const selected=p.keys??[]
    if (!Array.isArray(selected) || !selected.every(k=>keys.includes(k))) invalid(c,'keys')
    if (row.variantId && p.variantId!==row.variantId) c.fail('INVALID_STATE')
    if (p.variantId) {
      const item=current(c,p.variantId,p.productVersion)
      if (item.categoryId!==d.categoryId || item.kind!=='safe') c.fail('FORBIDDEN')
      if (d.rows.some(r=>r!==row && r.variantId===p.variantId)) c.fail('DUPLICATE')
      const diffs=difference(row,item,keys)
      if (selected.some(k=>!diffs.some(change=>change.key===k))) invalid(c,'keys')
      const updates={id:item.id,version:item.version,attrs:{...item.attrs}}
      for (const {key,to} of diffs.filter(x=>selected.includes(x.key))) {
        if (key.startsWith('attrs.')) updates.attrs[key.slice(6)]=to
        else updates[key]=to
      }
      if (selected.length) save(c,updates)
      row.variantId=item.id
    } else {
      if (selected.length) invalid(c,'keys')
      const related=matches(catalog(c,d),proposed)
      if (related.some(x=>exact(x,proposed))) c.fail('DUPLICATE')
      const series=new Set(related.filter(x=>norm(x.brand)===norm(proposed.brand)).map(x=>x.seriesId))
      if (series.size>1) c.fail('DUPLICATE')
      const input={categoryId:d.categoryId,seriesId:[...series][0],attrs:{}}
      for (const k of keys) {
        if (k.startsWith('attrs.')) {
          if (proposed[k]) input.attrs[k.slice(6)] = proposed[k]
        } else input[k]=proposed[k]??''
      }
      row.variantId=save(c,input).id
    }
    row.reviewed=row.original
    row.manual={}
  }
  persist(c,d,d.rows)
  c.audit(apply?'channel.apply':'channel.save',d.draftId,{version:d.version+1,count:apply?p.keys?.length??0:Object.keys(patch).length})
  return {draftId:d.draftId,version:d.version+1,variantId:row.variantId??null}
}

function sample(c,p) {
  if (c.mode!=='demo' || !active(c,p)) c.fail('CHANNEL_CLOSED')
  return ingest(c,{sourceId:p.sourceId,generation:p.generation,messageId:'sample-'+c.id(),
    groupId:null,text:p.text,editedAt:new Date(c.now).toISOString(),attachments:[]})
}

export const actions = {
  'channel.source': {access:'settings',write:true,run:configure},
  'channel.test': {access:'receive',write:true,run:sample},
  'channel.list': {access:'receive',write:false,run:list},
  'channel.get': {access:'receive',write:false,run:inspect},
  'channel.save': {access:'receive',write:true,run:(c,p)=>edit(c,p,false)},
  'channel.apply': {access:'receive',write:true,run:(c,p)=>{c.require('content'); return edit(c,p,true)}}
}
