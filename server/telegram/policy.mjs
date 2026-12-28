export const demoId = 700000001
export const job = { id: 'telegram', role: 'system', channel: 'job' }
export const buyer = (id, channel = 'bot') => ({ id: 'tg:' + id, role: 'buyer', channel })
export const validUser = id => Number.isSafeInteger(id) && id > 0 && id < 2 ** 52
export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const iso = ms => new Date(ms).toISOString()

export function open(c) {
  return (c.mode === 'demo' || c.mode === 'pilot') && c.allowedCategories?.length > 0
    && c.s.goods?.channelSafe?.(c) === true
}
export function consent(c, id) {
  return c.db.prepare('SELECT * FROM telegram_consent WHERE user_id=?').get(id)
}
export function stop(c, id, blocked = false) {
  c.db.prepare('INSERT INTO telegram_consent(user_id,blocked,at) VALUES(?,?,?) ' +
    'ON CONFLICT(user_id) DO UPDATE SET enabled=0,blocked=excluded.blocked,challenge=NULL,until=NULL,at=excluded.at,generation=generation+1')
    .run(id, Number(blocked), c.now)
  c.db.prepare("UPDATE telegram_outbox SET state='skipped',ticket=NULL,at=? WHERE user_id=? AND state IN ('pending','claimed')")
    .run(c.now, id)
}
export function asBuyer(c, id) {
  // Services must see the recipient and the Telegram category whitelist even in a scheduled job.
  return { ...c, actor: { id, role: 'buyer', channel: 'bot', rights: ['buyer','public'] },
    visible: p => !!p && c.allowedCategories.includes(p.categoryId) && c.visible(p) }
}
