import {createHmac,randomUUID,timingSafeEqual} from 'node:crypto'
import {digest} from '../server/core/db.mjs'
import {fail,extras} from '../server/core/access.mjs'
import {newSession,actions} from '../server/core/auth.mjs'

export const staffSchema=`
 CREATE TABLE IF NOT EXISTS desk_links (
  user TEXT PRIMARY KEY, actor TEXT NOT NULL UNIQUE REFERENCES core_users(id),
  label TEXT NOT NULL, type TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1
 );
 CREATE TABLE IF NOT EXISTS desk_requests (
  user TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, label TEXT NOT NULL, expires INTEGER NOT NULL
 );
 CREATE INDEX IF NOT EXISTS desk_request_expiry ON desk_requests(expires);
 CREATE TABLE IF NOT EXISTS desk_invites (
  id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, type TEXT NOT NULL,
  created INTEGER NOT NULL, expires INTEGER NOT NULL
 );
 CREATE INDEX IF NOT EXISTS desk_invites_expiry ON desk_invites(expires);
 CREATE TABLE IF NOT EXISTS desk_handles (
  user TEXT PRIMARY KEY REFERENCES desk_links(user), username TEXT UNIQUE NOT NULL
 );
 CREATE TABLE IF NOT EXISTS desk_launch (id TEXT PRIMARY KEY,expires INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS desk_launch_expiry ON desk_launch(expires);
 CREATE TABLE IF NOT EXISTS desk_device_session (
  id TEXT PRIMARY KEY REFERENCES core_sessions(hash) ON DELETE CASCADE, user TEXT NOT NULL
 );
`
const validID=id=>Number.isSafeInteger(id)&&id>0&&id<2**52
function getStaff(db,id){
 return db.prepare('SELECT d.*,u.role,u.active FROM desk_links d JOIN core_users u ON d.actor=u.id WHERE d.user=?').get(String(id))
}
export function setOwner(db,env){
 const id=env.SHOP_DESK_OWNER
 if(!id||!validID(Number(id))||String(Number(id))!==id)return
 const existing=db.prepare("SELECT user FROM desk_links WHERE actor='owner'").get()
 if(existing)return
 if(getStaff(db,id))fail('CONFLICT')
 db.prepare("INSERT INTO desk_links(user,actor,label,type) VALUES(?,'owner','Владелец','owner')").run(id)
}
const types=['admin','seller','editor']
const day=86400000
function handle(value){
 if(typeof value!=='string')return ''
 const match=/^@?([a-zA-Z][a-zA-Z0-9_]{0,31})$/.exec(value.trim())
 return match?match[1].toLowerCase():''
}
function owner(c){
 if(c.actor.role!=='owner'||c.actor.id!=='owner'||c.actor.channel!=='desk')fail('FORBIDDEN')
}
function cleanName(v){
 return typeof v==='string'?v.replace(/[\p{C}\p{Z}@]+/gu,' ').trim().slice(0,64):''
}
// Only record usernames for staff. Login, changes and revocation always use the account ID.
function rememberHandle(db,id,name){
 const old=db.prepare('SELECT username FROM desk_handles WHERE user=?').get(id)
 if(name&&old?.username!==name)db.prepare('INSERT OR REPLACE INTO desk_handles(user,username) VALUES(?,?)').run(id,name)
 if(!name&&old)db.prepare('DELETE FROM desk_handles WHERE user=?').run(id)
 if(name)db.prepare('DELETE FROM desk_invites WHERE username=?').run(name)
}
function invite(c,p){
 owner(c)
 const name=handle(p.username)
 if(!name||name==='oblako_shop_mg_bot'||!types.includes(p.type))fail('VALIDATION')
 if(c.db.prepare('SELECT 1 FROM desk_handles WHERE username=?').get(name))fail('DUPLICATE')
 const id=randomUUID()
 c.db.prepare('DELETE FROM desk_invites WHERE username=? AND expires<=?').run(name,c.now)
 if(!c.db.prepare('INSERT OR IGNORE INTO desk_invites VALUES(?,?,?,?,?)')
   .run(id,name,p.type,c.now,c.now+day).changes)fail('DUPLICATE')
 c.audit('team.telegram.invite',id,{role:p.type})
 return {id}
}
function cancel(c,p){
 owner(c)
 if(typeof p.id!=='string'||!c.db.prepare('DELETE FROM desk_invites WHERE id=?').run(p.id).changes)fail('CONFLICT')
 c.audit('team.telegram.cancel',p.id)
 return {ok:true}
}
function assign(c,user,type,old,label){
 if(!types.includes(type)||old?.actor==='owner')fail('FORBIDDEN')
 const id=old?.actor||randomUUID()
 const role=type==='editor'?'editor':'seller'
 const rights=JSON.stringify(type==='admin'?extras:[])
 if(!old){
  c.db.prepare('INSERT INTO core_users(id,login,role,rights,active) VALUES(?,?,?,?,1)').run(id,'tg:'+user,role,rights)
  c.db.prepare('INSERT INTO desk_links(user,actor,label,type) VALUES(?,?,?,?)').run(user,id,label,type)
 }else{
  c.db.prepare('UPDATE core_users SET role=?,rights=?,active=1 WHERE id=?').run(role,rights,id)
  c.db.prepare('UPDATE desk_links SET label=?,type=?,revision=revision+1 WHERE actor=?').run(label,type,id)
 }
 c.db.prepare("DELETE FROM core_sessions WHERE channel='desk' AND actorId=?").run(id)
 return id
}
function change(c,p,revoke){
 owner(c)
 if(typeof p.user!=='string'||!/^[1-9][0-9]{0,15}$/.test(p.user))fail('VALIDATION')
 const old=getStaff(c.db,p.user)
 if(old?.actor==='owner')fail('FORBIDDEN')
 if(!old?.active||old.revision!==p.revision)fail('CONFLICT')
 if(revoke){
  c.db.prepare('UPDATE core_users SET active=0 WHERE id=?').run(old.actor)
  c.db.prepare('UPDATE desk_links SET revision=revision+1 WHERE actor=?').run(old.actor)
  c.db.prepare('DELETE FROM desk_handles WHERE user=?').run(p.user)
  c.db.prepare("DELETE FROM core_sessions WHERE channel='desk' AND actorId=?").run(old.actor)
 }else assign(c,p.user,p.type,old,old.label)
 c.audit(revoke?'team.telegram.revoke':'team.telegram.role',old.actor,{active:!revoke,role:revoke?old.type:p.type})
 return {ok:true}
}
// Only the authenticated Serverless bridge can report a private /start and its
// freshly checked Telegram profile. No client-supplied role is used on acceptance.
export function botStaff(c,b){
 const {db,now}=c
 if(!validID(b.userId))fail('VALIDATION')
 const user=String(b.userId)
 const old=getStaff(db,user)
 if(b.action==='status')return {enabled:old?.active===1}
 if(!['lookup','accept'].includes(b.action))fail('VALIDATION')
 const name=handle(b.username)
 if(old?.active){
  if(b.action==='lookup'&&Number.isSafeInteger(b.date)&&Math.abs(now-b.date*1000)<90000)
   rememberHandle(db,user,name)
  return {enabled:true}
 }
 if(!name||!Number.isSafeInteger(b.date)||b.date*1000>now+15000||b.date*1000<now-90000)return {enabled:false}
 const pending=db.prepare('SELECT * FROM desk_invites WHERE username=? AND expires>?').get(name,now)
 if(!pending||Math.floor(pending.created/1000)>b.date)return {enabled:false}
 if(b.action==='lookup')return {enabled:false,invite:pending.id}
 if(pending.id!==b.invite||!db.prepare('DELETE FROM desk_invites WHERE id=?').run(b.invite).changes)fail('CONFLICT')
 const actor=assign(c,user,pending.type,old,cleanName(b.name)||'Telegram')
 rememberHandle(db,user,name)
 c.audit('team.telegram.accept',actor,{role:pending.type,active:true,from:pending.id})
 return {enabled:true}
}
const admin=(run,write=false)=>({access:'team',run,write,cache:false})
Object.assign(actions,{
 'team.telegramList':admin(c=>{
  owner(c)
  const members=c.db.prepare('SELECT d.*,u.active,h.username FROM desk_links d JOIN core_users u ON u.id=d.actor LEFT JOIN desk_handles h ON h.user=d.user ORDER BY u.active DESC,d.label').all()
  const pending=c.db.prepare('SELECT id,username,type,expires FROM desk_invites WHERE expires>? ORDER BY created DESC').all(c.now)
  return {members,pending}
 }),
 'team.telegramInvite':admin(invite,true),
 'team.telegramCancel':admin(cancel,true),
 'team.telegramRole':admin((c,p)=>change(c,p,false),true),
 'team.telegramRevoke':admin((c,p)=>change(c,p,true),true)
})
// Bound to this bot's WebAppData key. Only the native, signed launch is exchanged,
// never an account id, username, browser cookie or the URL of a forwarded button.
function verifyLaunch(raw,key,now){
 const deny=()=>fail('UNAUTHORIZED')
 if(typeof raw!=='string'||raw.length>16384||!/^[0-9a-f]{64}$/.test(key||''))deny()
 const fields=new URLSearchParams(raw)
 const hash=fields.get('hash')
 if(!/^[a-f0-9]{64}$/.test(hash||''))deny()
 const seen=new Set()
 for(const [k,v] of fields){
  if(seen.has(k)||!/^[a-z_0-9]+$/.test(k)||/[\n\r]/.test(v))deny()
  seen.add(k)
 }
 fields.delete('hash')
 fields.sort()
 const msg=Array.from(fields,([k,v])=>k+'='+v).join('\n')
 const mac=createHmac('sha256',Buffer.from(key,'hex')).update(msg).digest()
 if(!timingSafeEqual(Buffer.from(hash,'hex'),mac))deny()
 const at=Number(fields.get('auth_date'))*1000
 if(!Number.isSafeInteger(at)||at<now-180000||at>now+15000)deny()
 let user
 try{user=JSON.parse(fields.get('user'))}catch{deny()}
 if(!validID(user?.id)||user.is_bot)deny()
 return {id:String(user.id),hash,username:handle(user.username)}
}
export function startDesk(shop,env,raw){
 const {db}=shop,now=shop.now()
 const {id,hash,username}=verifyLaunch(raw,env.SHOP_DESK_VALIDATOR,now)
 const staff=getStaff(db,id)
 if(!staff?.active||staff.actor==='owner'&&env.SHOP_DESK_OWNER!==id)fail('FORBIDDEN')
 db.prepare('DELETE FROM desk_launch WHERE expires<?').run(now)
 if(!db.prepare('INSERT OR IGNORE INTO desk_launch VALUES(?,?)').run(hash,now+210000).changes)fail('UNAUTHORIZED')
 rememberHandle(db,id,username)
 const s=newSession(db,'desk',now,staff.actor)
 db.prepare('INSERT INTO desk_device_session VALUES(?,?)').run(s.hash,id)
 db.prepare("INSERT INTO core_log(at,actorId,type,entityId,details) VALUES(?,?,'auth.telegram',?,'{}')").run(new Date(now).toISOString(),staff.actor,staff.actor)
 return {result:{ok:true,data:{session:s.raw,csrf:s.csrf,type:staff.type}}}
}
export function checkDesk(shop,req,body){
 const raw=req.headers.get('x-desk-session')
 if(!/^[A-Za-z0-9_-]{43}$/.test(raw||''))fail('UNAUTHORIZED')
 const id=digest(raw)
 const row=shop.db.prepare("SELECT s.csrf FROM core_sessions s JOIN desk_device_session t ON t.id=s.hash JOIN desk_links d ON d.user=t.user AND d.actor=s.actorId JOIN core_users u ON u.id=d.actor WHERE s.hash=? AND s.channel='desk' AND s.expires>? AND u.active=1").get(id,shop.now())
 if(!row||req.headers.get('x-csrf-token')!==row.csrf)fail('UNAUTHORIZED')
 if(typeof body.action!=='string'||(body.action.startsWith('auth.')&&body.action!=='auth.logout'))fail('FORBIDDEN')
 return 'shop_desk_'+shop.installId+'='+raw
}
