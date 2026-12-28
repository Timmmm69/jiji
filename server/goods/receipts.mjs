import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {parseInvoice} from './xlsx.mjs'
import {all,category,clean,current,invalid,norm,save} from './products.mjs'
import {aliasKey,catalog,compact,describe,optionKey,seriesKey,suggestions,variantKey} from './match.mjs'

export const schema = `
CREATE TABLE goods_profiles (sourceId TEXT PRIMARY KEY, profile TEXT NOT NULL) STRICT;
CREATE TABLE goods_aliases (
  sourceId TEXT NOT NULL, alias TEXT NOT NULL, variantId TEXT NOT NULL REFERENCES goods_variants(id),
  unit TEXT NOT NULL, factor INTEGER NOT NULL, printed INTEGER NOT NULL,
  PRIMARY KEY(sourceId,alias)
) STRICT;
CREATE TABLE goods_drafts (
  id TEXT PRIMARY KEY, sourceId TEXT NOT NULL, number TEXT NOT NULL, date TEXT NOT NULL,
  actorId TEXT NOT NULL, at INTEGER NOT NULL, version INTEGER NOT NULL, profile TEXT NOT NULL,
  previous TEXT, fingerprint TEXT NOT NULL, lines TEXT NOT NULL, totals TEXT NOT NULL,
  safe INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'draft'
) STRICT;
CREATE TABLE goods_receipts (
  id TEXT PRIMARY KEY, draftId TEXT NOT NULL UNIQUE REFERENCES goods_drafts(id),
  sourceId TEXT NOT NULL, number TEXT NOT NULL, date TEXT NOT NULL, fingerprint TEXT NOT NULL,
  actorId TEXT NOT NULL, at INTEGER NOT NULL, reason TEXT NOT NULL, UNIQUE(sourceId,number,date)
) STRICT;
CREATE INDEX goods_composition ON goods_receipts(fingerprint);
CREATE TABLE goods_lines (
  receiptId TEXT NOT NULL REFERENCES goods_receipts(id), row INTEGER NOT NULL,
  variantId TEXT NOT NULL REFERENCES goods_variants(id), title TEXT NOT NULL, unit TEXT NOT NULL,
  docQty INTEGER NOT NULL, factor INTEGER NOT NULL, stockQty INTEGER NOT NULL, unitCost INTEGER NOT NULL,
  lineTotal INTEGER NOT NULL, stockCost INTEGER NOT NULL, remainder INTEGER NOT NULL,
  PRIMARY KEY(receiptId,row)
) STRICT;
`

export const aliasSchema = `
CREATE TABLE goods_series_aliases (
  sourceId TEXT NOT NULL, signature TEXT NOT NULL, seriesId TEXT NOT NULL REFERENCES goods_series(id),
  PRIMARY KEY(sourceId,signature,seriesId)
) STRICT;
ALTER TABLE goods_drafts ADD COLUMN sourceName TEXT;
ALTER TABLE goods_drafts ADD COLUMN documentNumber TEXT;
`

export const invoicesSafe = c => !c.db.prepare("SELECT 1 FROM goods_drafts WHERE safe=0 AND state='draft' LIMIT 1").get()
const profileFor = (c,id) => c.db.prepare('SELECT profile FROM goods_profiles WHERE sourceId=?').get(id)?.profile??null
function supplierCatalog(c,sourceId) {
  const index = catalog(all(c))
  index.aliases = new Map()
  for (const item of c.db.prepare('SELECT * FROM goods_aliases WHERE sourceId=? ORDER BY rowid').iterate(sourceId))
    index.aliases.set(aliasKey(item.alias),item)
  return index
}

// A supplier can use different wording for a manually linked variant. Once its
// distinguishing attributes change, that link must be confirmed again.
function needsReview(c,d,r,item) {
  if (!r.product.categoryId) return false
  if (r.product.categoryId!==item.categoryId) return true
  const key = optionKey(item)
  if (key===optionKey(r.product)) return false
  const alias = aliasKey(r.title)
  const previous = c.db.prepare(`SELECT a.draftId,l.title,l.row FROM goods_receipts a
    JOIN goods_lines l ON l.receiptId=a.id WHERE a.sourceId=? AND l.variantId=?
    ORDER BY a.rowid DESC`).iterate(d.sourceId,item.id)
  for (const line of previous) {
    if (aliasKey(line.title)!==alias) continue
    const {lines} = c.db.prepare('SELECT lines FROM goods_drafts WHERE id=?').get(line.draftId)
    const linked = JSON.parse(lines).find(x=>x.row===line.row)
    return linked?.linkedKey ? linked.linkedKey!==key : linked?.variantVersion!==item.version
  }
  return true
}
const iso = n => new Date(n).toISOString()
const stamp = rows => createHash('sha256').update(JSON.stringify(rows.map(r=>[aliasKey(r.title),r.docQty]).sort())).digest('hex')
function count(c,n,field) {
  if (!Number.isSafeInteger(n) || n<1 || n>100000) invalid(c,field)
  return n
}

function calculate(c,rows) {
  const totals = {rowCount:rows.length,docQty:0,stockQty:0,amount:0}
  for (const r of rows) {
    if (!Number.isSafeInteger(r.unitCost) || r.unitCost<0 || !Number.isSafeInteger(r.lineTotal) ||
        r.unitCost*count(c,r.docQty,'docQty')!==r.lineTotal) invalid(c,'lineTotal','amount')
    r.stockQty = count(c,r.docQty*count(c,r.factor,'factor'),'stockQty')
    r.stockCost = Math.floor(r.lineTotal/r.stockQty)
    r.remainder = r.lineTotal%r.stockQty
    totals.docQty+=r.docQty
    totals.stockQty+=r.stockQty
    totals.amount+=r.lineTotal
    if (!Number.isSafeInteger(totals.amount)) invalid(c,'lineTotal','amount')
  }
  return totals
}

function composition(rows) {
  const quantities = new Map()
  for (const r of rows) {
    if (!r.variantId) return null
    quantities.set(r.variantId,(quantities.get(r.variantId)??0)+r.docQty)
  }
  return JSON.stringify([...quantities].sort())
}

function duplicates(c,d) {
  // Keep the 1.0.0 fingerprint. Also catch renamed aliases and split lines
  // once all supplier rows have been resolved to existing variants.
  const known = composition(d.rows)
  const lines = c.db.prepare('SELECT variantId,docQty FROM goods_lines WHERE receiptId=?')
  const candidates = c.db.prepare(`SELECT r.id AS receiptId,r.sourceId,r.number,r.date,d.totals,
      r.sourceId=? AND r.number=? AND r.date=? AS exact,r.fingerprint=? AS same
      FROM goods_receipts r JOIN goods_drafts d ON d.id=r.draftId
      WHERE r.fingerprint=? OR (r.sourceId=? AND (r.number=? OR r.date=?))
        OR json_extract(d.totals,'$.docQty')=?
      ORDER BY exact DESC,r.at DESC,r.rowid DESC`)
    .iterate(d.sourceId,d.number,d.date,d.fingerprint,d.fingerprint,d.sourceId,d.number,d.date,known?d.totals.docQty:null)
  const results = []
  for (const x of candidates) {
    const same = !!x.same || !!known && known===composition(lines.all(x.receiptId))
    if (same || x.sourceId===d.sourceId && (x.number===d.number || x.date===d.date))
      results.push({...x,totals:JSON.parse(x.totals),exact:!!x.exact,same})
  }
  return results.sort((a,b)=>Number(b.exact)-Number(a.exact)||Number(b.same)-Number(a.same)).slice(0,12)
}
function load(c,id,version) {
  const d = typeof id==='string' && c.db.prepare('SELECT * FROM goods_drafts WHERE id=?').get(id)
  if (!d) c.fail('NOT_FOUND')
  if (d.state==='accepted' && version!==undefined) c.fail('DUPLICATE',{receiptId:c.db.prepare('SELECT id FROM goods_receipts WHERE draftId=?').get(id).id})
  if (d.state==='discarded' || version!==undefined && version!==d.version) c.fail('CONFLICT',{version:d.version})
  d.rows = JSON.parse(d.lines)
  d.totals = JSON.parse(d.totals)
  return d
}
function openDraft(c,p) {
  if (!Number.isSafeInteger(p.version)) invalid(c,'version')
  return load(c,p.draftId,p.version)
}
function view(c,d) {
  const {sourceId,number,date,version,rows,totals,state} = d
  const receipt = state==='accepted' ? c.db.prepare('SELECT id,actorId,at,reason FROM goods_receipts WHERE draftId=?').get(d.id) : null
  return {draftId:d.id,sourceId:d.sourceName??sourceId,number:d.documentNumber??number,date,version,state,rows,totals,
    duplicates:receipt?[]:duplicates(c,d),
    profileChanged:d.previous!==null && d.previous!==d.profile,profile:d.profile,previous:d.previous,
    receipt:receipt ? {...receipt,at:iso(receipt.at)} : null}
}

function identify(c,d,index,r,parsed=describe(r.title,r.unit)) {
  const alias = index.aliases.get(aliasKey(r.title))
  const printed = parsed.factor
  const changedPack = !!alias && (alias.printed!==printed || alias.unit!==norm(r.unit))
  const oldFactor = r.changedPack ? printed : r.aliasFactor??printed
  const factorEdited = r.factorEdited ?? (!!r.needsFactor && r.factor!=null && r.factor!==oldFactor)
  const factor = factorEdited ? r.factor : alias && !changedPack ? alias.factor : printed
  const needsFactor = parsed.needsFactor || factorEdited || factor!==1 || changedPack
  const related = r.edited || !r.product.categoryId ? [] : c.db.prepare(
    'SELECT DISTINCT s.id,s.brand,s.title FROM goods_series_aliases a JOIN goods_series s ON s.id=a.seriesId WHERE a.sourceId=? AND a.signature=? AND s.categoryId=? AND EXISTS(SELECT 1 FROM goods_variants v WHERE v.seriesId=s.id)'
  ).all(d.sourceId,seriesKey(r.product),r.product.categoryId)
  const canonical = related.length===1 ? {...r.product,brand:related[0].brand,title:related[0].title} : r.product
  const known = !r.edited && index.byId.get(alias?.variantId)
  const review = known && !r.choice && needsReview(c,d,r,known)
  const compatible = known && (!r.product.categoryId || known.categoryId===r.product.categoryId)
  const hint = suggestions(c,index,canonical,compatible?alias:null)
  let item = review ? null : hint.match
  if (r.choice) {
    item = r.choice.id ? current(c,r.choice.id,r.choice.version) : null
    if (item && r.product.categoryId && item.categoryId!==r.product.categoryId) invalid(c,'variantId')
  }
  const missing = !item && (!r.product.categoryId || r.missing)
  const ambiguous = !r.choice && (review || hint.ambiguous || changedPack || (!item && related.length>1))
  const candidates = hint.candidates
  if (item && !candidates.some(x=>x.id===item.id)) {
    const {id,title,label,attrs,brand,version,seriesId} = item
    candidates.unshift({id,title,label,attrs,brand,version,seriesId,physical:c.s.trade.stock(c,id).physical})
  }
  return {...r,printed,changedPack,factorEdited,factor,needsFactor,section:missing?'missing':ambiguous?'possible':item?'known':'fresh',
    candidates,variantId:item?.id??null,variantVersion:item?.version??null,
    categoryId:item?.categoryId??r.product.categoryId,
    seriesId:item?.seriesId??hint.seriesId??(related.length===1?related[0].id:null),
    physical:item?c.s.trade.stock(c,item.id).physical:0,
    aliasId:alias?.variantId??null,aliasFactor:alias?.factor??null,confirmed:false}
}

function project(rows) {
  const incoming = new Map()
  for (const r of rows) {
    const key = r.variantId ?? variantKey(r.product)
    const prior = incoming.get(key)??0
    r.physical+=prior
    incoming.set(key,prior+r.stockQty)
  }
  return rows
}

function preview(c,p) {
  const sourceName = compact(clean(c,p.sourceId,'sourceId',100))
  const documentNumber = compact(clean(c,p.number,'number',80))
  const sourceId = norm(sourceName)
  const number = norm(documentNumber)
  const date = clean(c,p.date,'date',10)
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || !Number.isFinite(Date.parse(date)) ||
      iso(Date.parse(date)).slice(0,10)!==date) invalid(c,'date')
  let invoice
  try { invoice = parseInvoice(p.fileBase64) }
  catch (e) { c.fail('VALIDATION',{field:e.field??'file',reason:e.reason??'file',row:e.row??null}) }
  const d = {id:c.id(),sourceId,number,date,profile:invoice.profile,previous:profileFor(c,sourceId)}
  const index = supplierCatalog(c,sourceId)
  let safe = true
  const rows = invoice.rows.map(line=>{
    const title = compact(clean(c,line.title,'title',1000))
    const unit = clean(c,line.unit,'unit',50)
    const parsed = describe(title,unit)
    const {product,missing} = parsed
    const cat = c.config.categories.find(x=>x.id===product.categoryId)
    if (!cat || cat.kind!=='safe' || (c.cloud && !c.cloud.categories?.includes(cat.id))) {
      safe = false
      if (c.mode!=='closed' && !(c.mode==='local' && cat?.kind==='regulated')) c.fail('CHANNEL_CLOSED')
    }
    return identify(c,d,index,{...line,title,unit,product,missing},parsed)
  })
  const totals = calculate(c,rows)
  project(rows)
  c.db.prepare(`INSERT INTO goods_drafts
    (id,sourceId,number,date,actorId,at,version,profile,previous,fingerprint,lines,totals,safe,sourceName,documentNumber)
    VALUES (?,?,?,?,?,?,1,?,?,?,?,?,?,?,?)`).run(d.id,sourceId,number,date,c.actor.id,c.now,d.profile,
      d.previous,stamp(rows),JSON.stringify(rows),JSON.stringify(totals),Number(safe),sourceName,documentNumber)
  c.audit('receipt.preview',d.id,{rows:rows.length})
  return view(c,load(c,d.id))
}

function revise(c,p) {
  const d = openDraft(c,p)
  if (!Array.isArray(p.edits) || p.edits.length>d.rows.length) invalid(c,'edits')
  const index = supplierCatalog(c,d.sourceId)
  const seen = new Set()
  for (const edit of p.edits) {
    const r = d.rows.find(x=>x.row===edit?.row)
    if (!r || seen.has(r.row)) invalid(c,'row')
    seen.add(r.row)
    if (edit.factor!==undefined) {
      r.factor = count(c,edit.factor,'factor')
      r.factorEdited = true
    }
    if (edit.product) {
      const v = edit.product
      const cat = category(c,v.categoryId)
      if (r.product.categoryId && r.product.categoryId!==cat.id || !r.product.categoryId && cat.kind==='safe') c.fail('FORBIDDEN')
      const attrs = {}
      for (const f of cat.fields) {
        const value = clean(c,v.attrs?.[f.id]??'','attrs',200,!f.required)
        if (value) attrs[f.id] = value
      }
      r.product = {categoryId:cat.id,brand:clean(c,v.brand??'','brand',100,true),title:clean(c,v.title,'title',180),
        label:clean(c,v.label,'label',200),description:r.product.description,attrs}
      r.missing = false
      r.edited = true
      delete r.choice
    }
    if (Object.hasOwn(edit,'variantId')) {
      if (!r.product.categoryId) invalid(c,'categoryId')
      if (edit.variantId===null) r.choice = {id:null}
      else {
        const selected = current(c,edit.variantId,edit.variantVersion)
        if (selected.categoryId!==r.product.categoryId) invalid(c,'variantId')
        r.choice = {id:selected.id,version:selected.version}
      }
    }
  }
  // An explicit refresh re-reads the chosen versions. Accept itself never
  // rebases a stale match behind the operator's back.
  if (!p.edits.length) for (const r of d.rows) {
    if (r.choice?.id) r.choice.version=index.byId.get(r.choice.id)?.version
  }
  d.rows = d.rows.map(r=>identify(c,d,index,r))
  const totals = calculate(c,d.rows)
  project(d.rows)
  c.db.prepare('UPDATE goods_drafts SET lines=?,totals=?,version=version+1,previous=? WHERE id=?')
    .run(JSON.stringify(d.rows),JSON.stringify(totals),profileFor(c,d.sourceId),d.id)
  c.audit('receipt.revise',d.id,{version:d.version+1,rows:seen.size})
  return view(c,load(c,d.id))
}

function verify(c,d,p) {
  const previous = profileFor(c,d.sourceId)
  if (previous!==d.previous && previous!==d.profile) c.fail('CONFLICT',{field:'profile'})
  if (previous!==null && previous!==d.profile && p.confirmProfile!==true) invalid(c,'profile','profile')
  if (!Array.isArray(p.rows) || p.rows.length!==d.rows.length) invalid(c,'rows')
  const totals = calculate(c,d.rows)
  if (!isDeepStrictEqual(totals,d.totals) || p.totals!==undefined && !isDeepStrictEqual(totals,p.totals)) invalid(c,'totals','amount')
  const index = supplierCatalog(c,d.sourceId)
  const fresh = project(d.rows.map(r=>identify(c,d,index,r)))
  for (const [i,r] of d.rows.entries()) {
    const ack = p.rows[i]
    if (!ack || ack.row!==r.row) invalid(c,'row')
    for (const key of ['title','unit','docQty','factor','unitCost','lineTotal','variantId','product','stockQty','physical']) {
      if (Object.hasOwn(ack,key) && !isDeepStrictEqual(r[key],ack[key])) invalid(c,key,'changed')
    }
    if (r.section==='missing' || r.section==='possible' && !r.variantId && !r.choice ||
        (r.needsFactor || r.section==='possible') && ack.confirmed!==true)
      c.fail('VALIDATION',{row:r.row,field:'confirmed',reason:r.section==='missing'?'missing':r.needsFactor?'factor':'choice'})
    const now = fresh[i]
    for (const key of ['variantId','variantVersion','seriesId','aliasId','aliasFactor','section','physical','factor','changedPack','needsFactor']) {
      if (now[key]!==r[key]) c.fail('CONFLICT',{row:r.row,field:key})
    }
    const product = index.byId.get(r.variantId) ?? r.product
    const cat = category(c,product.categoryId)
    if (c.mode!=='closed' && cat.kind!==(c.mode==='local'?'regulated':'safe')) c.fail('CHANNEL_CLOSED')
    r.linkedKey = optionKey(product)
    r.confirmed = true
  }
}

function accept(c,p) {
  const d = openDraft(c,p)
  const prior = duplicates(c,d)
  const hard = prior.find(x=>x.exact)
  if (hard) c.fail('DUPLICATE',{receiptId:hard.receiptId,exact:true})
  const similar = prior.find(x=>x.same)
  if (similar && p.confirmDuplicate!==true) c.fail('DUPLICATE',{receiptId:similar.receiptId,exact:false})
  const reason = similar ? clean(c,p.reason,'reason',240) : ''
  verify(c,d,p)
  const receiptId = c.id()
  c.db.prepare('INSERT INTO goods_receipts VALUES (?,?,?,?,?,?,?,?,?)')
    .run(receiptId,d.id,d.sourceId,d.number,d.date,d.fingerprint,c.actor.id,c.now,reason)
  const line = c.db.prepare('INSERT INTO goods_lines VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
  const remember = c.db.prepare('INSERT OR REPLACE INTO goods_aliases VALUES(?,?,?,?,?,?)')
  const rememberSeries = c.db.prepare('INSERT OR IGNORE INTO goods_series_aliases SELECT ?,?,seriesId FROM goods_variants WHERE id=?')
  const markVisible = c.db.prepare('UPDATE goods_variants SET appeared=1 WHERE id=? AND published=1 AND price>0 AND appeared=0')
  const created = new Map(),series = new Map(),byAlias = new Map(),variantIds = []
  for (const r of d.rows) {
    const a = aliasKey(r.title)
    const key = variantKey(r.product)
    const group = seriesKey(r.product)
    let variantId = r.variantId ?? created.get(key)
    if (!variantId) {
      const item = save(c,{...r.product,seriesId:r.seriesId??series.get(group)})
      variantId = item.id
      created.set(key,item.id)
      series.set(group,item.seriesId)
    }
    if (byAlias.has(a) && byAlias.get(a)!==variantId) invalid(c,'variantId','choice')
    byAlias.set(a,variantId)
    variantIds.push(variantId)
    r.variantId = variantId
    remember.run(d.sourceId,a,variantId,norm(r.unit),r.factor,r.printed)
    const original = describe(r.title,r.unit).product
    if (original.categoryId) rememberSeries.run(d.sourceId,seriesKey(original),variantId)
    line.run(receiptId,r.row,variantId,r.title,r.unit,r.docQty,r.factor,r.stockQty,r.unitCost,r.lineTotal,r.stockCost,r.remainder)
    c.s.trade.receive(c,{receiptId,row:r.row,variantId,qty:r.stockQty,amount:r.lineTotal})
    markVisible.run(variantId)
  }
  c.db.prepare('INSERT OR REPLACE INTO goods_profiles VALUES(?,?)').run(d.sourceId,d.profile)
  c.db.prepare("UPDATE goods_drafts SET state='accepted',lines=?,version=version+1 WHERE id=?").run(JSON.stringify(d.rows),d.id)
  c.audit('receipt.accept',receiptId,{rows:d.totals.rowCount,qty:d.totals.stockQty,amount:d.totals.amount,reason})
  return {receiptId,totals:d.totals,variantIds}
}

function list(c,p) {
  const offset = p.offset??0
  if (!Number.isSafeInteger(offset)||offset<0) invalid(c,'offset')
  const items = c.db.prepare(`SELECT d.id AS draftId,d.version,coalesce(d.sourceName,d.sourceId) AS sourceId,
    coalesce(d.documentNumber,d.number) AS number,d.date,d.state,d.totals,
    r.id AS receiptId,coalesce(r.at,d.at) AS at FROM goods_drafts d LEFT JOIN goods_receipts r ON r.draftId=d.id
    WHERE d.state<>'discarded' ORDER BY at DESC,d.rowid DESC LIMIT 31 OFFSET ?`).all(offset)
  return {items:items.slice(0,30).map(x=>({...x,at:iso(x.at),totals:JSON.parse(x.totals)})),more:items.length>30}
}
function discard(c,p) {
  const d = openDraft(c,p)
  c.db.prepare("UPDATE goods_drafts SET state='discarded',version=version+1 WHERE id=?").run(d.id)
  c.audit('receipt.discard',d.id)
  return {ok:true}
}
const write = run=>({access:'receive',write:true,run})
export const actions = {
  'receipt.preview':write(preview),'receipt.revise':write(revise),'receipt.accept':write(accept),
  'receipt.discard':write(discard),'receipt.list':{access:'receive',run:list},
  'receipt.get':{access:'receive',run:(c,p)=>view(c,load(c,p.draftId))}
}
