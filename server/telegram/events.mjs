import { consent, open, validUser, asBuyer } from './policy.mjs'
import { texts } from './texts.mjs'
import { searchDue, matchMessage } from './search.mjs'

const kinds = new Set(['order.created','order.reminder','order.agreed','order.changed',
  'order.dispatched','order.cancelled','order.expired','order.sold','saved.match'])
const urgent = new Set(['order.created','order.reminder'])
const day = 86_400_000

export function enqueue(c, event) {
  const { type, userId, entityId, version, data } = event
  if (!kinds.has(type) || !/^tg:[1-9]\d*$/.test(userId) || !validUser(Number(userId.slice(3)))
      || !Number.isSafeInteger(version) || version < 1 || !entityId || !data) return false
  const pref = consent(c, userId)
  if (!pref?.enabled || !open(c)) return false
  const key = 'telegram.' + type
  const template = c.config.texts.bot[key] ?? c.config.texts.common[key] ?? texts[key].text
  const due=type==='saved.match'?searchDue(c.now,data.cadence,c.config.timezone):c.now
  const payload = type === 'saved.match' ? { title: data.title,cadence:data.cadence }
    : { number: data.number, total: data.total, expiresAt: data.expiresAt, agreedAt: data.agreedAt }
  const expires = urgent.has(type) ? Math.min(Date.parse(payload.expiresAt), c.now + day) : due + day
  if (!(expires > c.now)) return false
  return c.db.prepare(`INSERT INTO telegram_outbox
    (id,user_id,type,entity,version,payload,template,revision,created,due,expires,at,consent_generation)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,type,entity,version) DO NOTHING`)
    .run(c.id(), userId, type, entityId, version, JSON.stringify(payload), template, c.config.version,
      c.now, due, expires, c.now, pref.generation).changes === 1
}

export function sameConsent(c, row) {
  const pref = consent(c, row.user_id)
  // Legacy installations have generation zero. Their last consent time still
  // excludes messages created before the most recent subscription.
  return !!pref?.enabled && pref.generation === row.consent_generation
    && (pref.generation !== 0 || pref.at <= row.created)
}

export function current(c, row) {
  if (!row || row.expires <= c.now || !kinds.has(row.type) || !open(c)
      || !sameConsent(c, row)) return false
  const target = asBuyer(c, row.user_id)
  const service = row.type === 'saved.match' ? c.s.store : c.s.trade
  return service?.eventCurrent?.(target, { type: row.type, entityId: row.entity, version: row.version,
    data: JSON.parse(row.payload), userId: row.user_id, delivered:row.state==='sent' }) === true
}

export function render(c, row) {
  const key = 'telegram.' + row.type
  const data = JSON.parse(row.payload)
  const values = { ...data }
  if (Number.isSafeInteger(data.total)) {
    const digits = String(data.total).padStart(3, '0')
    const amount = digits.slice(0, -2) + '.' + digits.slice(-2)
    values.total = new Intl.NumberFormat('ru-RU', {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
      ...(c.config.currency ? { style: 'currency', currency: c.config.currency } : {})
    }).format(amount)
  }
  for (const field of ['expiresAt','agreedAt']) {
    if (data[field]) values[field] = new Date(data[field]).toLocaleString('ru-RU', {
      timeZone: c.config.timezone, dateStyle: 'short', timeStyle: 'short'
    })
  }
  const config = { ...c.config, texts: { ...c.config.texts, bot: { [key]: row.template } } }
  const rendered = c.text(key, values, 'bot', config)
  const text = rendered.length > 4096 ? c.text(key, values, 'bot', { texts: { common: {} } }) : rendered
  if(row.type==='saved.match')return matchMessage(c,row,text)
  const route = '#/order/' + encodeURIComponent(row.entity)
  return { text, route }
}
