import { randomUUID } from 'node:crypto'
import { digest } from '../server/core/db.mjs'
import { fail } from '../server/core/access.mjs'
import { job } from '../server/telegram/policy.mjs'
import { tables, check, identity, uuid, hex, bindKey, checkKey, validateRow, revokeLease, assertPristine, verifyStore } from './transfer-data.mjs'

// cloud_steps is also present on a local rollback copy. Its records prevent
// replaying old task grants if this copy is later moved to a fresh object.
export const transferSchema = [
  'CREATE TABLE IF NOT EXISTS cloud_steps(id TEXT PRIMARY KEY, expires INTEGER NOT NULL, result TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS cloud_transfer(mode TEXT PRIMARY KEY, state TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS cloud_fragments(seq INTEGER PRIMARY KEY, part TEXT NOT NULL)'
].join(';\n')+';\n'

const read=(db,mode)=>JSON.parse(db.prepare('SELECT state FROM cloud_transfer WHERE mode=?').get(mode)?.state??'null')
const save=(db,mode,state)=>db.prepare('INSERT OR REPLACE INTO cloud_transfer VALUES (?,?)').run(mode,JSON.stringify(state))
const number=x=>Number.isSafeInteger(x) && x>=0
const json=JSON.stringify
const sequence=db=>db.prepare("SELECT seq FROM sqlite_sequence WHERE name='store_matches'").get()?.seq??0
const binding=m=>({installId:m.installId,policy:m.policy,botId:m.botId,migrations:m.migrations})
function transferKey(shop,manifest) {
  if (manifest.recipientCheck===undefined) return
  const key=shop.context(job).fulfillmentKey?.()
  checkKey(manifest,key)
  return key
}
const maxRows=128, bytes=1536*1024, maxFragments=11
export const startHash=manifest=>digest(json(manifest))
export const nextHash=(prev,{index,part,done})=>digest(json([prev,index,part,done]))

// Ordinary traffic permanently disqualifies even an otherwise empty target.
// A new export must be started if normal service has resumed between pages.
export function ensureReady(shop) {
  const {db}=shop
  const state=read(db,'import')
  if (state && !state.ready) fail('UNAVAILABLE')
  if (!state) save(db,'import',{ready:true})
  if (read(db,'export')) db.exec("DELETE FROM cloud_transfer WHERE mode='export'")
}

function beginExport(shop) {
  const {db}=shop
  const state=read(db,'import')
  if (state && !state.ready) fail('UNAVAILABLE')
  const current=db.prepare('SELECT version,config FROM core_versions ORDER BY version DESC LIMIT 1').get()
  const manifest={format:'shop/1.4',id:randomUUID(),at:shop.now(),...identity(shop),
    version:current.version,termsDigest:digest(current.config),sequence:sequence(db)}
  bindKey(shop.context(job),manifest)
  verifyStore(shop,manifest)
  const cursor={table:0,count:0,offset:0,index:0,hash:startHash(manifest)}
  save(db,'export',{manifest,cursor})
  return {manifest}
}

// A page consists of complete JSON arrays with a newline after each one.
// An empty array closes a table, including empty tables. A large row gets its
// own consecutive pages, split by byte offset (also safe inside UTF-8).
function page(db,manifest,cursor,key) {
  const parts=[]
  const next={...cursor}
  let size=0,rows=0
  while (next.table<tables.length && rows<maxRows && size<bytes-3) {
    const {name,cols,select}=tables[next.table]
    const byKey=name==='core_results'
    const after=next.after??(byKey?['','','']:[0])
    let complete=true
    for (const row of db.prepare(select).iterate(...after,maxRows-rows)) {
      revokeLease(name,row,manifest.at)
      validateRow(name,row,manifest,next.count,key)
      const line=Buffer.from(json(cols.map(k=>row[k]))+'\n')
      check(line.length<=bytes*maxFragments)
      if (size && size+line.length>bytes) { complete=false; break }
      const part=line.subarray(next.offset,next.offset+bytes)
      size+=part.length
      parts.push(part)
      next.offset+=part.length
      if (next.offset<line.length) { complete=false; break }
      next.offset=0
      next.after=byKey?[row.actorId,row.channel,row.key]:[row._id]
      next.count++
      rows++
      if (size>=bytes-3 || rows===maxRows || cursor.offset) { complete=false; break }
    }
    if (!complete) break
    parts.push(Buffer.from('[]\n'))
    size+=3
    next.table++
    next.count=0
    delete next.after
  }
  const chunk={index:cursor.index,part:Buffer.concat(parts).toString('base64'),done:next.table===tables.length}
  chunk.hash=next.hash=nextHash(cursor.hash,chunk)
  next.index++
  return {chunk,next}
}

function readPage(shop,{id,index}) {
  const {db}=shop
  const state=read(db,'export')
  check(state && state.manifest.id===id && number(index))
  const {manifest,cursor,previous}=state
  check(json(binding(manifest))===json(identity(shop)))
  const key=transferKey(shop,manifest)
  if (index===previous?.index) return page(db,manifest,previous,key).chunk
  check(cursor.index===index && cursor.table<tables.length)
  const {chunk,next}=page(db,manifest,cursor,key)
  save(db,'export',{manifest,previous:cursor,cursor:next})
  return chunk
}

function beginImport(shop,{manifest,hash,blocks}) {
  const {db}=shop
  check(manifest?.format==='shop/1.4' && uuid(manifest.id) && number(manifest.at) &&
    number(manifest.version) && manifest.version>0 && number(manifest.sequence) && hex(manifest.termsDigest) &&
    hex(hash) && number(blocks) && blocks>0 && blocks<=100000 && json(manifest).length<=2048 &&
    json(binding(manifest))===json(identity(shop)))
  transferKey(shop,manifest)
  const existing=read(db,'import')
  if (existing) {
    check(existing.hash===hash && existing.blocks===blocks && json(existing.manifest)===json(manifest))
    return {next:existing.next,ready:!!existing.ready}
  }
  check(!read(db,'export'))
  assertPristine(db)
  save(db,'import',{manifest,hash,blocks,next:0,table:0,count:0,fragments:0,prev:startHash(manifest)})
  return {next:0,ready:false}
}

function loadLine(db,state,line,key) {
  const table=tables[state.table]
  check(table && Array.isArray(line))
  const {name,cols,insert}=table
  if (!line.length) {
    if (name==='core_versions') check(state.count===state.manifest.version)
    if (name==='core_users') check(state.count>=1)
    if (name==='core_settings'||name==='telegram_delivery') check(state.count===1)
    state.table++
    state.count=0
    return
  }
  check(line.length===cols.length)
  const row=Object.fromEntries(cols.map((key,i)=>[key,line[i]]))
  validateRow(name,row,state.manifest,state.count,key)
  // Bootstrap rows are replaced only together with their verified successor,
  // never in begin. A restarted object can still open the installation.
  if (state.count===0 && ['core_versions','core_users','core_settings','telegram_delivery'].includes(name))
    db.exec('DELETE FROM '+name)
  db.prepare(insert).run(...line)
  state.count++
}

function loadPart(db,state,chunk,key) {
  const part=Buffer.from(chunk.part,'base64')
  check(part.length>0 && part.length<=bytes && part.toString('base64')===chunk.part)
  if (part.at(-1)!==10) {
    check(!chunk.done && part.length===bytes && state.fragments<maxFragments-1 && !part.includes(10))
    db.prepare('INSERT INTO cloud_fragments VALUES (?,?)').run(++state.fragments,chunk.part)
    return
  }
  let data=part
  if (state.fragments) {
    const earlier=db.prepare('SELECT part FROM cloud_fragments ORDER BY seq').all()
    check(earlier.length===state.fragments && part.indexOf(10)===part.length-1)
    data=Buffer.concat([...earlier.map(x=>Buffer.from(x.part,'base64')),part])
    db.exec('DELETE FROM cloud_fragments')
    state.fragments=0
  }
  const text=new TextDecoder('utf-8',{fatal:true}).decode(data)
  let offset=0,rows=0
  while (offset<text.length) {
    const end=text.indexOf('\n',offset)
    check(end>offset && ++rows<=maxRows+tables.length)
    loadLine(db,state,JSON.parse(text.slice(offset,end)),key)
    offset=end+1
  }
}

function writePage(db,state,chunk,key) {
  check(number(chunk?.index) && chunk.index<state.blocks && typeof chunk.part==='string' &&
    chunk.part.length<=2*1024*1024 && chunk.done===(chunk.index===state.blocks-1))
  if (chunk.index===state.next-1 && chunk.hash===state.prev && nextHash(state.before,chunk)===state.prev)
    return {next:state.next,ready:!!state.ready}
  check(!state.ready && chunk.index===state.next && nextHash(state.prev,chunk)===chunk.hash &&
    (!chunk.done || state.hash===chunk.hash))
  loadPart(db,state,chunk,key)
  check(chunk.done===(state.table===tables.length))
  state.next++
  state.before=state.prev
  state.prev=chunk.hash
  save(db,'import',state)
  return {next:state.next,ready:false}
}

function finish(shop,state) {
  const {db}=shop
  const {manifest}=state
  check(state.table===tables.length && !state.fragments && state.next===state.blocks && state.prev===state.hash)
  if (!state.ready) {
    verifyStore(shop,manifest)
    // Deleted matches can leave AUTOINCREMENT above the largest existing row.
    // Reusing that version could suppress a legitimate future notification.
    check(sequence(db)<=manifest.sequence)
    if (sequence(db)<manifest.sequence) {
      db.exec("DELETE FROM sqlite_sequence WHERE name='store_matches'")
      db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES('store_matches',?)").run(manifest.sequence)
    }
    state.ready=true
    save(db,'import',state)
  }
  return {ready:true,next:state.next,version:manifest.version,termsDigest:manifest.termsDigest}
}

// Called by the authenticated maintenance route within one synchronous
// transaction. The caller owns timestamp, nonce, MAC, body and quota limits.
export function transfer(shop,mode,body) {
  check(shop.db.isTransaction && shop.mode==='pilot' && body?.installId===shop.installId)
  if (mode==='export') {
    if (body.action==='begin') return beginExport(shop)
    if (body.action==='read') return readPage(shop,body)
  }
  if (mode==='import') {
    if (body.action==='begin') return beginImport(shop,body)
    const state=read(shop.db,'import')
    check(state?.manifest && state.manifest.id===body.id && json(binding(state.manifest))===json(identity(shop)))
    if (body.action==='write') return writePage(shop.db,state,body.chunk,transferKey(shop,state.manifest))
    if (body.action==='finish') return finish(shop,state)
  }
  fail('FORBIDDEN')
}
