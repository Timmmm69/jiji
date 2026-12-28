import { createHash, randomUUID, scryptSync, randomBytes, timingSafeEqual } from 'node:crypto'
import { defaults } from './config.mjs'

export const digest=value=>createHash('sha256').update(value).digest('hex')
export const token=()=>randomBytes(32).toString('base64url')
const derive=(password,salt)=>scryptSync(password,salt,64,{N:32768,r:8,p:3,maxmem:64*1024**2})
export function hashPassword(password) {
  const salt=token()
  return salt+':'+derive(password,salt).toString('hex')
}
export function verifyPassword(password,stored) {
  const [salt,hash]=stored?.split(':')??['invalid','']
  const test=derive(password,salt)
  return !!hash&&timingSafeEqual(test,Buffer.from(hash,'hex'))
}
const schema=`
CREATE TABLE core_install(id TEXT PRIMARY KEY,mode TEXT NOT NULL,seeded INTEGER DEFAULT 0,policy TEXT NOT NULL);
CREATE TABLE core_versions(version INTEGER PRIMARY KEY,at TEXT,actorId TEXT,reason TEXT,config TEXT);
CREATE TABLE core_settings(id INTEGER PRIMARY KEY,revision INTEGER,draft TEXT);
CREATE TABLE core_users(id TEXT PRIMARY KEY,login TEXT UNIQUE,role TEXT,rights TEXT,active INTEGER,hash TEXT,ticket TEXT,expires INTEGER);
CREATE TABLE core_sessions(hash TEXT PRIMARY KEY,channel TEXT,actorId TEXT,csrf TEXT,expires INTEGER);
CREATE INDEX core_expiry ON core_sessions(expires);
CREATE INDEX core_actor ON core_sessions(actorId);
CREATE TABLE core_recovery(actorId TEXT PRIMARY KEY,hash TEXT UNIQUE,expires INTEGER);
CREATE TABLE core_log(id INTEGER PRIMARY KEY,at TEXT,actorId TEXT,type TEXT,entityId TEXT,details TEXT);
CREATE TABLE core_results(actorId TEXT,channel TEXT,key TEXT,signature TEXT,result TEXT,PRIMARY KEY(actorId,channel,key)) WITHOUT ROWID;
`
export function transaction(db,write,run) {
  if (db.transactionSync) return db.transactionSync(run)
  db.exec(write?'BEGIN IMMEDIATE':'BEGIN')
  try {
    const data=run()
    db.exec('COMMIT')
    return data
  } catch(e) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw e
  }
}
// Backup validation and startup use the same checksums. A compatible older
// installation may have a shorter, unmodified prefix of the known migrations.
export function migrationSteps(db,modules,installed=false) {
  const sources={core:{schema},...modules}
  const pending=[]
  for (const {name} of db.prepare('SELECT DISTINCT name FROM core_migrations').all())
    if (!Object.hasOwn(sources,name)) throw Error('Неизвестная схема: '+name)
  for (const [name,mod] of Object.entries(sources)) {
    const list=[mod.schema,...(mod.migrations??[])]
    const old=db.prepare('SELECT version,digest FROM core_migrations WHERE name=? ORDER BY version').all(name)
    if (installed&&!old.length) throw Error('Нет истории миграций: '+name)
    if (old.length>list.length) throw Error('Схема новее программы: '+name)
    for (const [i,sql] of list.entries()) {
      const hash=digest(sql.replaceAll('\r\n','\n'))
      if (!old[i]) pending.push({name,version:i+1,hash,sql})
      else if (old[i].version!==i+1||old[i].digest!==hash) throw Error('Изменилась применённая миграция '+name+' '+(i+1))
    }
  }
  return pending
}

export function migrate(db,modules,mode,now,ownerPassword,registry,policy) {
  const bootstrap=db.bootstrap?.(mode,ownerPassword)
  if (!bootstrap) db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF')
  return transaction(db,true,()=>{
    db.exec('CREATE TABLE IF NOT EXISTS core_migrations(name TEXT, version INTEGER, digest TEXT, PRIMARY KEY(name,version))')
    for (const {name,version,hash,sql} of migrationSteps(db,modules)) {
      db.exec(sql)
      db.prepare('INSERT INTO core_migrations VALUES(?,?,?)').run(name,version,hash)
    }
    let install=db.prepare('SELECT * FROM core_install').get()
    if (!install) {
      db.prepare('INSERT INTO core_install(id,mode,policy) VALUES(?,?,?)').run(bootstrap?.installId??randomUUID(),mode,JSON.stringify(policy))
      const config=defaults(mode,registry,policy)
      db.prepare('INSERT INTO core_versions VALUES(1,?,?,?,?)').run(new Date(now).toISOString(),'system','Начальная настройка',JSON.stringify(config))
      db.exec('INSERT INTO core_settings VALUES(1,1,NULL)')
      if (ownerPassword) db.prepare("INSERT INTO core_users VALUES('owner','owner','owner','[]',1,?,NULL,NULL)").run(bootstrap?.hash??hashPassword(ownerPassword))
      install=db.prepare('SELECT * FROM core_install').get()
    }
    if (bootstrap && bootstrap.installId!==install.id) throw Error('Неверный идентификатор установки.')
    // Approval is tied to one published revision. Changing only this operator setting
    // can re-open a pilot after publication. Market, currency and category scope stay fixed.
    const saved=JSON.parse(install.policy)
    if (mode==='pilot') saved.termsVersion=policy.termsVersion
    if (mode!==install.mode || JSON.stringify(saved)!==JSON.stringify(policy)) throw Error('Другой режим или допуск установки. Выберите отдельный каталог данных.')
    if (mode==='pilot'&&install.policy!==JSON.stringify(policy))
      db.prepare('UPDATE core_install SET policy=? WHERE id=?').run(JSON.stringify(policy),install.id)
    return {...install,version:db.prepare('SELECT max(version) AS version FROM core_versions').get().version}
  })
}
