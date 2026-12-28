import { extras, fail } from '../server/core/access.mjs'
import { defaults, dictionary, render, storedConfig } from '../server/core/config.mjs'
import { validate } from '../server/core/validate.mjs'
import { digest } from '../server/core/db.mjs'
import { job, validUser } from '../server/telegram/policy.mjs'

// The order is part of the archive format. Only these static identifiers ever
// enter SQL. In particular no invite, session, recovery key or challenge column
// can be represented. cloud_steps contains acknowledgments, never send grants.
const fields = {
  core_versions:'version at actorId reason config',
  core_settings:'id revision draft',
  core_users:'id login role rights active hash',
  core_log:'id at actorId type entityId details',
  core_results:'actorId channel key signature result',
  goods_series:'id title brand categoryId kind seriesCover',
  goods_variants:'id seriesId label description attrs price published version variantCover appeared createdAt',
  goods_profiles:'sourceId profile',
  goods_aliases:'sourceId alias variantId unit factor printed',
  goods_drafts:'id sourceId number date actorId at version profile previous fingerprint lines totals safe state sourceName documentNumber',
  goods_receipts:'id draftId sourceId number date fingerprint actorId at reason',
  goods_lines:'receiptId row variantId title unit docQty factor stockQty unitCost lineTotal stockCost remainder',
  goods_sources:'sourceId categoryId generation enabled',
  goods_posts:'draftId sourceId generation categoryId batch version updated body',
  goods_messages:'sourceId messageId draftId editedAt text attachments',
  goods_series_aliases:'sourceId signature seriesId',
  trade_movements:'seq id variantId at actorId type entityId reason physical reserved isolated transit receiptId receiptRow cost',
  trade_orders:'seq id userId status version termsVersion createdAt remindAt remindedAt expiresAt agreedAt lines total',
  trade_contacts:'orderId contact',
  trade_revisions:'orderId version at actorId type reason lines total agreedAt',
  trade_sales:'seq id orderId at actorId total',
  trade_sale_lines:'saleId variantId title qty price',
  trade_returns:'id saleId orderId variantId title qty at decision',
  store_favorites:'user_id variant_id added',
  store_searches:'id user_id criteria fingerprint paused notify updated',
  store_arrivals:'seq variant_id event_id kind at',
  store_matches:'version arrival user_id',
  store_reasons:'version search_id subscribed',
  telegram_delivery:'singleton bot_id resume_at',
  telegram_nonce:'nonce expires',
  telegram_updates:'bot update_id callback at reported',
  telegram_consent:'user_id enabled blocked at generation',
  telegram_outbox:'id user_id type entity version payload template revision created due expires state attempts retries at consent_generation',
  telegram_attempts:'ticket notification at outcome finished',
  cloud_steps:'id expires result'
}

export const tables = Object.entries(fields).map(([name, list])=>{
  const cols=list.split(' ')
  const key=name==='core_results' ? '(actorId,channel,key)' : 'rowid'
  const select=name==='core_results' ? cols.join(',') : 'rowid AS _id,'+cols.join(',')
  return {
    name,cols,
    select:'SELECT '+select+' FROM '+name+' WHERE '+key+'>'+(key==='rowid'?'?':'(?,?,?)')+
      ' ORDER BY '+(key==='rowid'?'rowid':'actorId,channel,key')+' LIMIT ?',
    insert:'INSERT INTO '+name+'('+cols.join(',')+') VALUES('+cols.map(()=>'?').join(',')+')'
  }
})

export const check = ok=>{ if (!ok) fail('VALIDATION',{field:'archive'}) }
export const hex = x=>typeof x==='string' && /^[0-9a-f]{64}$/.test(x)
export const uuid = x=>typeof x==='string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(x)
const positive = x=>Number.isSafeInteger(x) && x>0
const flag = x=>x===1 || x===0
const object = x=>!!x && typeof x==='object' && !Array.isArray(x)
const telegram = x=>typeof x==='string' && /^tg:[1-9]\d*$/.test(x) && validUser(Number(x.slice(3)))
const hash = x=>typeof x==='string' && /^[\w-]{43}:[0-9a-f]{128}$/.test(x)
const registry = dictionary()

export function identity(shop) {
  const {db}=shop
  const rows=db.prepare('SELECT * FROM core_install LIMIT 2').all()
  const install=rows[0]
  check(rows.length===1 && install.mode==='pilot' && !install.seeded && install.id===shop.installId &&
    uuid(install.id) && !db.prepare('SELECT 1 FROM goods_seed LIMIT 1').get())
  const policy=JSON.parse(install.policy)
  check(policy.categories.length>0 && policy.categories.every(x=>['paper','tools'].includes(x)))
  const botId=shop.context(job).cloud?.botId
  check(typeof botId==='string' && /^[1-9]\d{0,15}$/.test(botId))
  const list=db.prepare('SELECT name,version,digest FROM core_migrations ORDER BY name,version').all()
  return {installId:install.id,policy,botId,migrations:digest(JSON.stringify(list.map(x=>[x.name,x.version,x.digest])))}
}

function settings(text,version,policy) {
  const cfg=storedConfig(JSON.parse(text),registry)
  check(cfg.version===version && cfg.categories.every(cat=>cat.kind===
    (['paper','tools'].includes(cat.id)?'safe':'unknown')) &&
    ['paper','tools'].every(id=>cfg.categories.some(x=>x.id===id)))
  const c={config:cfg,registry,pilotCurrency:policy.currency,fail}
  c.text=(...args)=>render(c,...args)
  validate(c,cfg)
}

function employee(r) {
  const rights=JSON.parse(r.rights)
  check(Array.isArray(rights) && new Set(rights).size===rights.length &&
    rights.every(x=>r.role==='seller' && extras.includes(x)) && flag(r.active))
  if (r.id==='owner') check(r.role==='owner' && r.login==='owner' && r.active===1 && hash(r.hash))
  else check(uuid(r.id) && typeof r.login==='string' && /^[a-z0-9а-яё][a-z0-9а-яё_.-]{1,63}$/u.test(r.login) &&
    r.login!=='owner' && ['seller','editor'].includes(r.role) && (hash(r.hash) || (!r.active && r.hash===null)))
}

function amounts(r) {
  check(positive(r.docQty) && positive(r.factor) && r.stockQty===r.docQty*r.factor &&
    r.unitCost>=0 && r.lineTotal===r.docQty*r.unitCost &&
    r.stockCost===Math.floor(r.lineTotal/r.stockQty) && r.remainder===r.lineTotal%r.stockQty)
}

function order(r) {
  const lines=JSON.parse(r.lines)
  check(Array.isArray(lines) && lines.length>0 && positive(r.version) && positive(r.total))
  const ids=new Set()
  let sum=0
  for (const line of lines) {
    check(line.variantId && !ids.has(line.variantId) && positive(line.qty) && positive(line.price))
    ids.add(line.variantId)
    sum+=line.qty*line.price
  }
  check(sum===r.total)
}

// A network call might already have happened for 'sending'. A 'claimed' row
// has no external effect yet. Do not carry either capability into a new store.
export function revokeLease(name,r,at) {
  if (name==='telegram_outbox' && ['sending','claimed'].includes(r.state)) {
    r.state=r.state==='sending'?'unknown':'pending'
    r.at=at
  }
  if (name==='telegram_attempts' && r.outcome==='sending') {
    r.outcome='unknown'
    r.finished=at
  }
}

export function validateRow(name,r,manifest,index) {
  const {policy,botId}=manifest
  const allowed=id=>policy.categories.includes(id)
  for (const v of Object.values(r))
    check(v===null || Number.isSafeInteger(v) || (typeof v==='string' && !v.includes('\0')))
  switch (name) {
    case 'core_versions':
      check(r.version===index+1)
      settings(r.config,r.version,policy)
      break
    case 'core_settings':
      check(r.id===1 && r.revision>=manifest.version)
      if (r.draft!==null) settings(r.draft,manifest.version,policy)
      break
    case 'core_users':
      employee(r)
      check((index===0)===(r.id==='owner'))
      break
    case 'core_log': check(positive(r.id) && object(JSON.parse(r.details))); break
    case 'core_results':
      check(r.actorId && ['desk','web','mini','bot'].includes(r.channel) && hex(r.key) && hex(r.signature))
      if (r.result!==null) JSON.parse(r.result)
      break
    case 'goods_series': check(r.kind==='safe' && allowed(r.categoryId)); break
    case 'goods_variants':
      check(flag(r.published) && flag(r.appeared) && positive(r.version) && object(JSON.parse(r.attrs)) &&
        (positive(r.price) || (r.price===null && !r.published)))
      break
    case 'goods_sources': check(allowed(r.categoryId) && flag(r.enabled)); break
    case 'goods_posts': check(allowed(r.categoryId) && Array.isArray(JSON.parse(r.body))); break
    case 'goods_messages': check(Array.isArray(JSON.parse(r.attachments))); break
    case 'goods_drafts': {
      const lines=JSON.parse(r.lines)
      check(r.safe===1 && ['draft','accepted','discarded'].includes(r.state) && object(JSON.parse(r.totals)) &&
        Array.isArray(lines) && lines.length>0)
      for (const line of lines) {
        check(allowed(line.product?.categoryId))
        amounts(line)
      }
      break
    }
    case 'goods_lines': amounts(r); break
    case 'trade_orders':
      check(positive(r.seq) && r.expiresAt>r.createdAt && positive(r.termsVersion) && r.termsVersion<=manifest.version)
      order(r)
      break
    case 'trade_revisions': order(r); break
    case 'store_searches': check(object(JSON.parse(r.criteria))); break
    case 'telegram_delivery':
      check(r.singleton===1 && (r.bot_id===null || r.bot_id===botId) && r.resume_at>=0)
      break
    case 'telegram_updates': check(r.bot===botId && [0,403,429].includes(r.reported)); break
    case 'telegram_consent':
      check(telegram(r.user_id) && flag(r.enabled) && flag(r.blocked) && !(r.enabled && r.blocked) && r.generation>=0)
      break
    case 'telegram_outbox':
      check(telegram(r.user_id) && ['pending','sent','skipped','blocked','unknown','failed'].includes(r.state) &&
        object(JSON.parse(r.payload)) && r.consent_generation>=-1 && r.attempts>=0 && r.retries>=0)
      break
    case 'telegram_attempts':
      check(['sent','limited','failed','blocked','unknown'].includes(r.outcome) && Number.isSafeInteger(r.finished))
      break
    case 'cloud_steps': {
      const result=JSON.parse(r.result)
      check(object(result) && !Object.hasOwn(result,'ticket') && !Object.hasOwn(result,'chatId'))
      break
    }
  }
}

export function assertPristine(db) {
  for (const {name} of tables) {
    if (!['core_versions','core_users','core_settings','telegram_delivery'].includes(name))
      check(!db.prepare('SELECT 1 FROM '+name+' LIMIT 1').get())
  }
  for (const name of ['core_sessions','core_recovery'])
    check(!db.prepare('SELECT 1 FROM '+name+' LIMIT 1').get())
  const singleton=name=>{
    const rows=db.prepare('SELECT * FROM '+name+' LIMIT 2').all()
    check(rows.length===1)
    return rows[0]
  }
  const account=singleton('core_users'), v=singleton('core_versions')
  const edit=singleton('core_settings'), delivery=singleton('telegram_delivery')
  employee(account)
  check(account.id==='owner' && !account.ticket && !account.expires &&
    v.version===1 && v.actorId==='system' && v.config===JSON.stringify(defaults('pilot',registry)) &&
    edit.id===1 && edit.revision===1 && edit.draft===null && !delivery.bot_id && delivery.resume_at===0)
}

// Compare obligations to the ledger, including variants for which a corrupted
// archive omitted all movements. Read the aggregate trade_stock view once.
const mismatch=`
  WITH balances AS (
    SELECT variantId, -reserved AS hold, -transit AS route, -isolated AS quarantine,
      min(physical,reserved,transit,isolated,free) AS available FROM trade_stock
    UNION ALL
    SELECT json_extract(line.value,'$.variantId'),
      CASE WHEN o.status IN ('new','agreed') THEN json_extract(line.value,'$.qty') ELSE 0 END,
      CASE WHEN o.status IN ('transit','returning') THEN json_extract(line.value,'$.qty') ELSE 0 END,
      0, 0
      FROM trade_orders o,json_each(o.lines) line WHERE o.status IN ('new','agreed','transit','returning')
    UNION ALL
    SELECT variantId,0,0,qty,0 FROM trade_returns WHERE decision IS NULL
  )
  SELECT 1 FROM balances b LEFT JOIN goods_variants v ON v.id=b.variantId
    GROUP BY b.variantId HAVING count(v.id)=0 OR min(available)<0 OR sum(hold)!=0 OR sum(route)!=0
      OR sum(quarantine)!=0 LIMIT 1`

export function verifyStore(shop,manifest) {
  const c=shop.context(job), db=shop.db
  const first=query=>db.prepare(query).get()
  const current=first('SELECT version,config FROM core_versions ORDER BY version DESC LIMIT 1')
  const edit=first('SELECT revision FROM core_settings WHERE id=1')
  const account=first("SELECT * FROM core_users WHERE id='owner'")
  check(account)
  employee(account)
  check(current.version===manifest.version && digest(current.config)===manifest.termsDigest &&
    edit?.revision>=current.version && c.s.goods.channelSafe({...c,allowedCategories:manifest.policy.categories}))
  const bot=first('SELECT bot_id FROM telegram_delivery WHERE singleton=1')
  check(bot && (bot.bot_id===manifest.botId || (bot.bot_id===null &&
    !first('SELECT 1 FROM telegram_consent LIMIT 1') && !first('SELECT 1 FROM telegram_updates LIMIT 1') &&
    !first('SELECT 1 FROM telegram_outbox LIMIT 1'))))
  check(!first('PRAGMA foreign_key_check') && !first(mismatch) &&
    !first('SELECT 1 FROM trade_orders o LEFT JOIN trade_contacts c ON o.id=c.orderId '+
      'LEFT JOIN trade_revisions r ON o.id=r.orderId AND o.version=r.version '+
      'WHERE c.orderId IS NULL OR r.orderId IS NULL OR r.lines!=o.lines OR r.total!=o.total LIMIT 1'))
}
