import { DatabaseSync,backup } from 'node:sqlite'
import { existsSync, openSync, closeSync, readdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join, resolve, dirname } from 'node:path'
import { token,transaction } from '../server/core/db.mjs'
import { directory,ensurePrivate,inspectInstall,openInstall } from '../server/core/install.mjs'
import { configuredKey,openPrivate,privateRows,validFulfillmentKey } from '../server/core/fulfillment.mjs'

const keySuffix='.fulfillment-key'
const hasTable=(db,name)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)
function verifyPrivate(db,install,source) {
  const sidecar=install.mode==='demo'&&!env.SHOP_FULFILLMENT_KEY&&existsSync(source+keySuffix)
  const key=sidecar?readFileSync(source+keySuffix,'utf8').trim():configuredKey(env)
  const config=JSON.parse(db.prepare('SELECT config FROM core_versions WHERE version=?').get(install.version).config)
  if ((sidecar||config.fulfillment?.methods.some(m=>m.enabled))&&!validFulfillmentKey(key))
    throw Error('Для копии нужен исходный ключ получения. Проверьте SHOP_FULFILLMENT_KEY или файл ключа демоверсии.')
  // Earlier backups may predate both tables. A cleared profile has no payload.
  if (hasTable(db,'trade_fulfillment')||hasTable(db,'trade_profiles'))
    for (const row of db.prepare(privateRows).iterate()) openPrivate(key,install.id,row.id,row.private)
  return sidecar?key:null
}

function check(db) {
  if (db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').get())
    throw Error('Нарушена целостность базы.')
  const install=inspectInstall(db)
  if (db.prepare('SELECT 1 FROM trade_stock WHERE min(physical,reserved,isolated,transit,free)<0').get())
    throw Error('Нарушен баланс склада.')
  const ledger=db.prepare('SELECT count(*) AS movements,coalesce(sum(physical),0) AS physical,coalesce(sum(reserved),0) AS reserved,coalesce(sum(transit),0) AS transit,coalesce(sum(isolated),0) AS isolated FROM trade_movements').get()
  return {...install,...ledger}
}
function inspect(file) {
  const db=new DatabaseSync(file,{readOnly:true})
  try {
    return transaction(db,false,()=>{
      const result=check(db)
      verifyPrivate(db,result,file)
      return result
    })
  } finally { db.close() }
}
function revoke(db) {
  db.exec('DELETE FROM core_sessions; DELETE FROM core_recovery; UPDATE core_users SET ticket=NULL,expires=NULL')
  if (db.prepare(`SELECT 1 FROM core_sessions UNION ALL SELECT 1 FROM core_recovery
      UNION ALL SELECT 1 FROM core_users WHERE ticket IS NOT NULL OR expires IS NOT NULL LIMIT 1`).get())
    throw Error('Не удалось отозвать доступы восстановленной установки.')
}
async function copy(source,target,restore=false) {
  const suffixes=['','-wal','-shm','-journal']
  if ([...suffixes,keySuffix].some(s=>existsSync(target+s))) throw Error('Выберите новое имя копии.')
  const staged=join(dirname(target),'.shop-'+randomUUID()+'.tmp')
  closeSync(openSync(staged,'wx',0o600))
  try {
    const db=new DatabaseSync(source,{readOnly:true})
    try {
      transaction(db,false,()=>check(db))
      await backup(db,staged)
    } finally { db.close() }
    const snapshot=new DatabaseSync(staged)
    let result,demoKey
    try {
      // Finish all changes in one standalone file before exposing its final name.
      snapshot.exec('PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON')
      transaction(snapshot,true,()=>{
        if (hasTable(snapshot,'telegram_phone')) snapshot.exec('DELETE FROM telegram_phone')
        if (restore) revoke(snapshot)
      })
      result=check(snapshot)
      demoKey=verifyPrivate(snapshot,result,source)
    } finally { snapshot.close() }
    // Reserve the name exclusively, then replace our own empty file in the same directory.
    closeSync(openSync(target,'wx',0o600))
    let keyCreated=false
    try {
      if (demoKey) {
        const fd=openSync(target+keySuffix,'wx',0o600)
        keyCreated=true
        try { writeFileSync(fd,demoKey) } finally { closeSync(fd) }
      }
      renameSync(staged,target)
    } catch (error) {
      if (keyCreated) rmSync(target+keySuffix,{force:true})
      rmSync(target,{force:true})
      throw error
    }
    console.log(JSON.stringify(result))
    if (demoKey) console.log('Скопирован отдельный файл ключа демоверсии: '+target+keySuffix)
  } finally {
    for (const suffix of suffixes) rmSync(staged+suffix,{force:true})
  }
}
const action=process.argv[2],env=process.env
if (process.argv.length>3) throw Error('Используйте переменные среды, аргументы не поддерживаются.')
if (action==='demo'||action==='init') {
  const mode=action==='demo'?'demo':env.SHOP_MODE??'closed'
  if (action==='init'&&!['closed','pilot'].includes(mode)) throw Error('Для демонстрации используйте npm run demo.')
  if (mode==='pilot'&&!env.SHOP_DATA_DIR) throw Error('Для пилота требуется отдельная установка.')
  const dir=directory(mode),file=join(dir,'shop.sqlite')
  const fresh=!existsSync(file)
  let password
  if (fresh) {
    if (!env.SHOP_OWNER_PASSWORD&&(!process.stdout.isTTY||mode!=='demo'))
      throw Error('Задайте SHOP_OWNER_PASSWORD из 12–256 символов при первой инициализации.')
    password=env.SHOP_OWNER_PASSWORD??token()
    if (password.trim().length<12||password.length>256) throw Error('Пароль должен содержать от 12 до 256 символов.')
  }
  const shop=openInstall(dir,{mode,ownerPassword:password})
  try {
    if (mode==='demo') shop.seed()
    console.log('Установка '+mode+' готова. '+dir+' · Вход /admin · owner')
    if (fresh&&!env.SHOP_OWNER_PASSWORD) console.log('Пароль этой локальной демоверсии (сохраните сейчас): '+password)
    if (!fresh) console.log('Пароль действующей установки сохранён.')
  } finally { shop.close() }
} else if (action==='backup') {
  const dir=directory(),folder=join(dir,'backups')
  ensurePrivate(folder)
  const file=env.SHOP_BACKUP_FILE?resolve(env.SHOP_BACKUP_FILE):join(folder,new Date().toISOString().replaceAll(':','-')+'.sqlite')
  ensurePrivate(dirname(file))
  await copy(join(dir,'shop.sqlite'),file)
  console.log('Копия проверена. '+file)
} else if (action==='restore') {
  if (!env.SHOP_BACKUP_FILE||!env.SHOP_DATA_DIR) throw Error('Нужны SHOP_BACKUP_FILE и новая SHOP_DATA_DIR.')
  const dir=directory()
  if (existsSync(dir)&&readdirSync(dir).length) throw Error('Целевая папка должна быть пустой.')
  ensurePrivate(dir)
  const target=join(dir,'shop.sqlite')
  await copy(resolve(env.SHOP_BACKUP_FILE),target,true)
  console.log('Копия восстановлена, сессии и приглашения отозваны.')
} else if (action==='check') console.log(JSON.stringify(inspect(join(directory(),'shop.sqlite'))))
else throw Error('Неизвестная команда.')
