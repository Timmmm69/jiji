import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, rmSync, writeSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { backup, DatabaseSync } from 'node:sqlite'
import { cloudModules } from './modules.mjs'
import { inspectStore } from '../server/core/integrity.mjs'
import { configuredKey } from '../server/core/fulfillment.mjs'
import { openShop } from '../server/core/runtime.mjs'
import { hashPassword, token, transaction } from '../server/core/db.mjs'
import { check, checkKey, uuid } from './transfer-data.mjs'
import { startHash, nextHash, transferSchema, transfer } from './transfer.mjs'

const json=JSON.stringify
const root=realpathSync(fileURLToPath(new URL('../',import.meta.url)))
const maxRecord=3*1024*1024

function privateFolder(folder) {
  check(typeof folder==='string' && isAbsolute(folder))
  const outside=path=>{
    const rel=relative(root,path)
    return rel==='..' || rel.startsWith('..'+sep) || isAbsolute(rel)
  }
  check(outside(folder))
  mkdirSync(folder,{recursive:true,mode:0o700})
  const path=realpathSync(folder)
  check(outside(path))
  return path
}

function options(env) {
  const archive=env.SHOP_ARCHIVE_FILE,key=env.SHOP_ARCHIVE_KEY
  check(typeof archive==='string' && isAbsolute(archive) && /\.shop14$/i.test(archive))
  check(typeof key==='string' && /^[\w-]{43}$/.test(key) && Buffer.from(key,'base64url').toString('base64url')===key)
  const installId=env.SHOP_INSTALL_ID,botId=env.SHOP_TG_BOT_ID
  const categories=[...new Set(env.SHOP_TG_CATEGORIES?.split(','))].sort()
  const policy={categories,market:env.SHOP_MARKET,currency:env.SHOP_CURRENCY,termsVersion:Number(env.SHOP_TERMS_VERSION)}
  check(uuid(installId) && typeof botId==='string' && /^[1-9]\d{0,15}$/.test(botId) &&
    /^[A-Z]{2}$/.test(policy.market) && Intl.supportedValuesOf('currency').includes(policy.currency) &&
    Number.isSafeInteger(policy.termsVersion) && policy.termsVersion>=1 &&
    categories.length>0 && categories.every(x=>['paper','tools'].includes(x)))
  const fulfillmentKey=configuredKey(env)
  if (fulfillmentKey) check(fulfillmentKey.toLowerCase()!==Buffer.from(key,'base64url').toString('hex'))
  return {archive,folder:privateFolder(dirname(archive)),key:Buffer.from(key,'base64url'),installId,policy,botId,fulfillmentKey}
}

function remote(env,opts,send) {
  const origin=env.SHOP_ORIGIN,key=env.SHOP_MAINTENANCE_SECRET,instance=env.SHOP_INSTANCE
  check(typeof origin==='string' && origin.startsWith('https://') && new URL(origin).origin===origin &&
    typeof instance==='string' && /^[\w-]{1,64}$/.test(instance) && typeof key==='string' &&
    /^[\w-]{43,128}$/.test(key) && ![env.SHOP_ARCHIVE_KEY,env.SHOP_TG_SECRET,env.SHOP_TASK_SECRET].includes(key))
  const url=origin+'/maintenance'
  return async body=>{
    const raw=json({...body,installId:opts.installId,instance,ts:Date.now(),nonce:randomUUID()})
    check(Buffer.byteLength(raw)<=maxRecord)
    const mac=createHmac('sha256',key).update('shop-v1\nPOST\n'+url+'\n'+raw).digest('hex')
    const res=await send(url,{method:'POST',body:raw,redirect:'error',signal:AbortSignal.timeout(30000),
      headers:{'Content-Type':'application/json','X-Shop-Signature':mac}})
    const parts=[]
    let size=0
    for await (const part of res.body) {
      size+=part.length
      check(size<=maxRecord)
      parts.push(part)
    }
    const reply=JSON.parse(Buffer.concat(parts).toString('utf8'))
    if (reply?.error?.code==='RATE_LIMIT') throw Error('RATE_LIMIT')
    check(res.ok && reply?.ok===true && reply.data)
    return reply.data
  }
}

// Each bounded record is independently authenticated. Its position and the
// preceding hash are authenticated too, including the terminal done flag.
// No credentials, contacts or plaintext manifest are left in the archive.
function append(fd,key,record,index,prev) {
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key,iv)
  cipher.setAAD(Buffer.from('shop14/'+index+'/'+prev))
  const data=Buffer.concat([cipher.update(json(record)),cipher.final()])
  const prefix=Buffer.alloc(4)
  check(data.length<=maxRecord)
  prefix.writeUInt32BE(data.length)
  const bytes=Buffer.concat([prefix,iv,cipher.getAuthTag(),data])
  let offset=0
  while (offset<bytes.length) {
    const n=writeSync(fd,bytes,offset,bytes.length-offset)
    check(n>0)
    offset+=n
  }
}

function readArchive(fd,key) {
  const size=fstatSync(fd).size
  let position=0
  function read(n) {
    check(position+n<=size)
    const bytes=Buffer.alloc(n)
    let offset=0
    while (offset<n) {
      const amount=readSync(fd,bytes,offset,n-offset,position)
      check(amount>0)
      position+=amount
      offset+=amount
    }
    return bytes
  }
  function pull(index,prev) {
    const size=read(4).readUInt32BE()
    check(size>0 && size<=maxRecord)
    const decipher=createDecipheriv('aes-256-gcm',key,read(12))
    decipher.setAuthTag(read(16))
    decipher.setAAD(Buffer.from('shop14/'+index+'/'+prev))
    return JSON.parse(Buffer.concat([decipher.update(read(size)),decipher.final()]).toString('utf8'))
  }
  const manifest=pull(-1,'')
  let prev=startHash(manifest)
  function* pages() {
    for (let i=0;i<100000;i++) {
      const chunk=pull(i,prev)
      check(chunk.index===i && nextHash(prev,chunk)===chunk.hash && chunk.done===(position===size))
      prev=chunk.hash
      yield chunk
      if (chunk.done) return
    }
    check(false)
  }
  return {manifest,pages:pages()}
}

function sameStore(opts,m) {
  check(m.format==='shop/1.4' && m.installId===opts.installId && m.botId===opts.botId &&
    json(m.policy)===json(opts.policy))
  checkKey(m,opts.fulfillmentKey)
}

function scan(fd,opts) {
  const {manifest,pages}=readArchive(fd,opts.key)
  sameStore(opts,manifest)
  let last
  for (const page of pages) last=page
  check(last?.done)
  return {manifest,hash:last.hash,blocks:last.index+1}
}

const summary=({manifest,blocks})=>({blocks,version:manifest.version,termsDigest:manifest.termsDigest})

function publish(staged,target) {
  closeSync(openSync(target,'wx',0o600))
  try { renameSync(staged,target) }
  catch(e) { rmSync(target,{force:true}); throw e }
}

async function writeArchive(opts,call) {
  const staged=join(opts.folder,'.shop-'+randomUUID()+'.tmp')
  const fd=openSync(staged,'wx+',0o600)
  try {
    const {manifest}=await call({action:'begin'})
    sameStore(opts,manifest)
    append(fd,opts.key,manifest,-1,'')
    let prev=startHash(manifest)
    for (let index=0;index<100000;index++) {
      const chunk=await call({action:'read',id:manifest.id,index})
      check(index===chunk.index && nextHash(prev,chunk)===chunk.hash)
      append(fd,opts.key,chunk,index,prev)
      prev=chunk.hash
      if (chunk.done) break
    }
    fsyncSync(fd)
    const result=summary(scan(fd,opts))
    publish(staged,opts.archive)
    return result
  } finally {
    closeSync(fd)
    rmSync(staged,{force:true})
  }
}

async function restore(fd,opts,info,call) {
  const {manifest,pages}=readArchive(fd,opts.key)
  check(json(manifest)===json(info.manifest))
  const id=manifest.id
  const {next}=await call({action:'begin',...info})
  check(Number.isSafeInteger(next) && next>=0 && next<=info.blocks)
  for (const chunk of pages) {
    if (chunk.done) check(chunk.index===info.blocks-1 && chunk.hash===info.hash)
    if (chunk.index<next) continue
    const result=await call({action:'write',id,chunk})
    check(result.next===chunk.index+1)
  }
  const result=await call({action:'finish',id})
  check(result.ready && result.next===info.blocks && result.termsDigest===manifest.termsDigest)
  return summary(info)
}

async function isolated(folder,run) {
  const file=join(folder,'.shop-'+randomUUID()+'.tmp')
  closeSync(openSync(file,'wx',0o600))
  try { return await run(file) }
  finally {
    for (const suffix of ['','-wal','-shm','-journal']) rmSync(file+suffix,{force:true})
  }
}

function integrity(db,opts) {
  check(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok' && !db.prepare('PRAGMA foreign_key_check').get())
  const install=inspectStore(db,cloudModules())
  check(install.mode==='pilot' && install.id===opts.installId &&
    db.prepare('SELECT policy FROM core_install').get().policy===json(opts.policy))
}

function local(file,opts,mode) {
  const db=new DatabaseSync(file)
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL')
    const ownerPassword=mode==='import'?{installId:opts.installId,hash:hashPassword(token())}:undefined
    if (ownerPassword) db.bootstrap=()=>ownerPassword
    const shop=openShop({file,mode:'pilot',ownerPassword,pilot:{...opts.policy,https:true,telegram:true},
      cloud:{botId:opts.botId,delivery:false},fulfillmentKey:()=>opts.fulfillmentKey},()=>db,cloudModules)
    db.exec(transferSchema)
    const call=body=>transaction(db,true,()=>transfer(shop,mode,{...body,installId:opts.installId}))
    return {db,call}
  } catch(e) { if (db.isOpen) db.close(); throw e }
}

async function exportLocal(env,opts) {
  const source=join(privateFolder(env.SHOP_DATA_DIR),'shop.sqlite')
  check(lstatSync(source).isFile())
  // Hold the write lock on the actual source and use another connection's
  // consistent SQLite backup. Only the temporary copy may receive migrations.
  const guard=new DatabaseSync(source)
  try {
    guard.exec('PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE')
    integrity(guard,opts)
    return await isolated(opts.folder,async file=>{
      const reader=new DatabaseSync(source,{readOnly:true})
      try { await backup(reader,file) } finally { reader.close() }
      const {db,call}=local(file,opts,'export')
      try { return await writeArchive(opts,call) } finally { db.close() }
    })
  } finally {
    if (guard.isTransaction) guard.exec('ROLLBACK')
    guard.close()
  }
}

async function importLocal(folder,fd,opts,info,keep) {
  if (keep) check(!readdirSync(folder).length)
  return isolated(folder,async file=>{
    const {db,call}=local(file,opts,'import')
    let result
    try {
      result=await restore(fd,opts,info,call)
      integrity(db,opts)
      db.exec('PRAGMA journal_mode=DELETE')
    } finally { db.close() }
    if (keep) publish(file,join(folder,'shop.sqlite'))
    return result
  })
}

export async function runTransfer(command,env=process.env,send=fetch) {
  const opts=options(env)
  if (command==='export-local') return exportLocal(env,opts)
  if (command==='export-cloud') return writeArchive(opts,remote(env,opts,send))
  check(['verify','import-local','import-cloud'].includes(command) && lstatSync(opts.archive).isFile())
  const fd=openSync(opts.archive,'r')
  try {
    const info=scan(fd,opts)
    if (command==='import-local') return await importLocal(privateFolder(env.SHOP_DATA_DIR),fd,opts,info,true)
    // Verify the entire archive through the production import code, including
    // roles, policy and stock, before sending even one row to Cloudflare.
    const result=await importLocal(opts.folder,fd,opts,info,false)
    if (command==='verify') return result
    return await restore(fd,opts,info,remote(env,opts,send))
  } finally { closeSync(fd) }
}

if (import.meta.main) {
  try {
    check(process.argv.length===3)
    console.log(json(await runTransfer(process.argv[2])))
  } catch(e) {
    console.error(e.message==='RATE_LIMIT'?'Достигнут лимит. Проверьте квоты перед продолжением.':
      'Перенос остановлен. Проверьте допуск, ключи, целостность архива, режим и свободное место.')
    process.exitCode=1
  }
}
