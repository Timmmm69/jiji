import { randomUUID } from 'node:crypto'
import { token, digest, hashPassword, verifyPassword } from './db.mjs'
import { extras, fail } from './access.mjs'

const day=86400000
const invalid=field=>fail('VALIDATION',{field,reason:'invalid'})
export const checkPassword=p=>typeof p==='string' && p.length<=256 && p.trim().length>=12
const cleanLogin=value=>{
  const login=typeof value==='string'?value.trim().toLowerCase():''
  if (!/^[a-z0-9а-яё][a-z0-9а-яё_.-]{1,63}$/u.test(login)) invalid('login')
  return login
}
function delegated(role,rights=[]) {
  if (!['seller','editor'].includes(role)) invalid('role')
  if (!Array.isArray(rights)||rights.some(r=>role!=='seller'||!extras.includes(r))) invalid('rights')
  return JSON.stringify([...new Set(rights)])
}
function confirm(c,p) {
  const user=c.db.prepare("SELECT hash FROM core_users WHERE id=? AND active AND role='owner'").get(c.actor.id)
  if (!user||typeof p.password!=='string'||p.password.length>256||!verifyPassword(p.password,user.hash)) fail('UNAUTHORIZED')
}
function invite(c,p) {
  confirm(c,p)
  const login=cleanLogin(p.login),rights=delegated(p.role,p.rights)
  const old=c.db.prepare('SELECT id,hash,expires FROM core_users WHERE login=?').get(login)
  if (old?.hash||old?.expires>c.now) fail('DUPLICATE')
  const id=old?.id??randomUUID(),ticket=token(),expires=c.now+day
  c.db.prepare(`INSERT INTO core_users(id,login,role,rights,active,ticket,expires) VALUES(?,?,?,?,0,?,?)
    ON CONFLICT(id) DO UPDATE SET role=excluded.role,rights=excluded.rights,ticket=excluded.ticket,expires=excluded.expires`)
    .run(id,login,p.role,rights,digest(ticket),expires)
  c.audit('team.invite',id,{role:p.role})
  return {token:ticket,expiresAt:new Date(expires).toISOString()}
}
function update(c,p) {
  confirm(c,p)
  if (typeof p.id!=='string'||typeof p.active!=='boolean') invalid('active')
  const user=c.db.prepare('SELECT role,hash FROM core_users WHERE id=?').get(p.id)
  if (!user) fail('NOT_FOUND')
  if (user.role==='owner'||(p.active&&!user.hash)) fail('FORBIDDEN')
  c.db.prepare('UPDATE core_users SET active=?,rights=?,ticket=NULL,expires=NULL WHERE id=?')
    .run(Number(p.active),delegated(user.role,p.rights),p.id)
  c.db.prepare("DELETE FROM core_sessions WHERE channel='desk' AND actorId=?").run(p.id)
  c.audit('team.update',p.id,{active:p.active,role:user.role})
  return {ok:true}
}
function list(c) {
  return {users:c.db.prepare('SELECT id,login,role,rights,active FROM core_users ORDER BY login').all()
    .map(u=>({...u,active:!!u.active,rights:JSON.parse(u.rights)}))}
}

// Only the HTTP boundary receives raw cookies. The database stores their digests.
function prepareSession(channel,actorId) {
  const raw=token(),csrf=token(),hash=digest(raw),ttl=channel==='desk'?8*3600000:180*day
  actorId??=channel==='desk'?null:'web:'+randomUUID()
  return {raw,csrf,hash,actorId,ttl}
}
export function persistSession(db,channel,now,session) {
  const {hash,actorId,csrf,ttl}=session
  if (!db.externalCleanup) db.prepare('DELETE FROM core_sessions WHERE expires<=?').run(now)
  db.prepare('INSERT INTO core_sessions VALUES(?,?,?,?,?)').run(hash,channel,actorId,csrf,now+ttl)
  return session
}
export function newSession(db,channel,now,actorId) {
  return persistSession(db,channel,now,prepareSession(channel,actorId))
}
export function sessionFor(shop,channel,raw,create) {
  const db=shop.db,now=shop.now()
  let session=raw&&db.prepare('SELECT hash,actorId,csrf FROM core_sessions WHERE hash=? AND channel=? AND expires>?')
    .get(digest(raw),channel,now)
  if (!session) {
    if (!create) fail('UNAUTHORIZED')
    // Persist only inside a successful session.get transaction, after its policy gate.
    session=prepareSession(channel)
  }
  let role=channel==='desk'?'guest':'buyer'
  if (channel==='desk'&&session.actorId) {
    const row=db.prepare('SELECT role FROM core_users WHERE id=? AND active=1').get(session.actorId)
    if (!row) fail('UNAUTHORIZED')
    role=row.role
  }
  return {session,actor:{id:session.actorId??'guest:'+session.hash.slice(0,16),channel,role}}
}
function rotate(c,id) {
  if (c.session) {
    c.db.prepare('DELETE FROM core_sessions WHERE hash=?').run(c.session.hash)
    c.session.next=newSession(c.db,c.actor.channel,c.now,id)
  }
  return {ok:true}
}
function deskOnly(c) {
  if (c.actor.channel!=='desk') fail('FORBIDDEN')
}
function login(c,p) {
  deskOnly(c)
  const user=c.db.prepare('SELECT id,hash FROM core_users WHERE login=? AND active=1').get(cleanLogin(p.login))
  if (typeof p.password!=='string'||p.password.length>256||!verifyPassword(p.password,user?.hash)) fail('UNAUTHORIZED')
  c.db.prepare("INSERT INTO core_log(at,actorId,type,entityId,details) VALUES(?,?,'auth.login',?,'{}')")
    .run(new Date(c.now).toISOString(),user.id,user.id)
  return rotate(c,user.id)
}
function accept(c,p) {
  deskOnly(c)
  if (!checkPassword(p.password)) invalid('password')
  const login=cleanLogin(p.login)
  const user=typeof p.token==='string'&&c.db.prepare('SELECT id FROM core_users WHERE login=? AND ticket=? AND expires>? AND hash IS NULL')
    .get(login,digest(p.token),c.now)
  if (!user) fail('UNAUTHORIZED')
  c.db.prepare('UPDATE core_users SET ticket=NULL,expires=NULL,hash=?,active=1 WHERE id=?').run(hashPassword(p.password),user.id)
  c.audit('auth.accept',user.id)
  return rotate(c,user.id)
}
function webOnly(c) { if (c.actor.channel!=='web') fail('FORBIDDEN') }
function recovery(c) {
  webOnly(c)
  const ticket=token()
  c.db.prepare('INSERT OR REPLACE INTO core_recovery VALUES(?,?,?)').run(c.actor.id,digest(ticket),c.now+day)
  return {token:ticket}
}
function restore(c,p) {
  webOnly(c)
  const user=typeof p.token==='string'&&c.db.prepare('DELETE FROM core_recovery WHERE hash=? AND expires>? RETURNING actorId')
    .get(digest(p.token),c.now)
  if (!user) fail('UNAUTHORIZED')
  c.db.prepare("DELETE FROM core_sessions WHERE actorId=? AND channel='web'").run(user.actorId)
  return rotate(c,user.actorId)
}
function audit(c,{limit=50,before}) {
  if (!Number.isSafeInteger(limit)||limit<1||limit>200) invalid('limit')
  if (before!=null&&!Number.isSafeInteger(Number(before))) invalid('before')
  return {items:c.db.prepare('SELECT * FROM core_log WHERE id<? ORDER BY id DESC LIMIT ?')
    .all(Number(before??Number.MAX_SAFE_INTEGER),limit).map(row=>({...row,id:String(row.id),details:JSON.parse(row.details)}))}
}
export const actions={
  'auth.login':{access:'public',write:true,run:login},
  'auth.accept':{access:'public',write:true,run:accept},
  'auth.logout':{access:'public',write:true,run:c=>rotate(c)},
  'auth.recovery':{access:'buyer',write:true,run:recovery},
  'auth.restore':{access:'buyer',write:true,run:restore},
  'team.list':{access:'team',run:list},
  'team.invite':{access:'team',write:true,run:invite},
  'team.update':{access:'team',write:true,run:update},
  'audit.list':{access:'settings',run:audit}
}
