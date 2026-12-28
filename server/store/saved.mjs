import { offers, normalizeQuery, matches, canonical } from './search.mjs'
import { personalSchema, recommendations, actions as accountActions } from './engagement.mjs'

import { insightSchema, insightActions } from './insights.mjs'
export const migrations=[personalSchema,insightSchema]

export const schema = `
CREATE TABLE IF NOT EXISTS store_favorites (
  user_id TEXT NOT NULL,
  variant_id TEXT NOT NULL,
  added INTEGER NOT NULL,
  PRIMARY KEY (user_id, variant_id)
) STRICT;
CREATE TABLE IF NOT EXISTS store_searches (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  criteria TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  paused INTEGER NOT NULL CHECK (paused IN (0,1)),
  notify INTEGER NOT NULL CHECK (notify IN (0,1)),
  updated INTEGER NOT NULL,
  UNIQUE (user_id, fingerprint)
) STRICT;
CREATE TABLE IF NOT EXISTS store_arrivals (
  seq INTEGER PRIMARY KEY,
  variant_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('new','restock')),
  at INTEGER NOT NULL,
  UNIQUE (variant_id, event_id)
) STRICT;
CREATE INDEX IF NOT EXISTS store_arrivals_latest ON store_arrivals(variant_id, seq);
CREATE TABLE IF NOT EXISTS store_matches (
  version INTEGER PRIMARY KEY AUTOINCREMENT,
  arrival INTEGER NOT NULL REFERENCES store_arrivals(seq) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  UNIQUE (user_id, arrival)
) STRICT;
CREATE TABLE IF NOT EXISTS store_reasons (
  version INTEGER NOT NULL REFERENCES store_matches(version) ON DELETE CASCADE,
  search_id TEXT NOT NULL REFERENCES store_searches(id) ON DELETE CASCADE,
  subscribed INTEGER NOT NULL CHECK (subscribed IN (0,1)),
  PRIMARY KEY (version, search_id)
) STRICT;
CREATE INDEX IF NOT EXISTS store_reason_search ON store_reasons(search_id);
`

function enabled(c) {
  return (c.mode === 'demo' || c.mode === 'pilot' || c.mode === 'local') && c.config.features.saved === true
}

function visibleVariant(c, id) {
  const product = c.s.goods.get(c, id)
  if (!product || !c.visible(product)) return null
  return { ...product, free: c.s.trade.stock(c, id).free }
}

// Stock changes and reports run as staff, so c.visible alone cannot determine
// whether Telegram buyers are still permitted to see the catalogue.
function* activeSearches(c) {
  let open
  const rows = c.db.prepare(`SELECT s.id,s.user_id,s.criteria,s.notify,p.cadence FROM store_searches s
    LEFT JOIN store_prefs p ON p.search_id=s.id WHERE s.paused=0 ORDER BY s.rowid`)
  for (const row of rows.iterate()) {
    if (row.user_id.startsWith('tg:') && !(open ??= c.channelOpen())) continue
    yield row
  }
}

function newReasons(c, variant) {
  const groups = new Map()
  for (const row of activeSearches(c)) {
    if (!matches(c, variant, JSON.parse(row.criteria))) continue
    if (!groups.has(row.user_id)) groups.set(row.user_id, [])
    groups.get(row.user_id).push(row)
  }
  return groups
}

// Called within the stock/publication transaction. Replaying a receipt cannot
// address buyers who subscribed after that receipt.
export function arrive(c, variantId, kind, eventId) {
  if (!enabled(c)) return
  const variant = visibleVariant(c, variantId)
  if (!variant || variant.free <= 0) return
  const arrival = c.db.prepare(`
    INSERT INTO store_arrivals(variant_id,event_id,kind,at) VALUES(?,?,?,?)
    ON CONFLICT(variant_id,event_id) DO NOTHING RETURNING seq
  `).get(variantId, eventId, kind, c.now)
  if (!arrival) return

  const add = c.db.prepare('INSERT INTO store_matches(arrival,user_id) VALUES(?,?) RETURNING version')
  const reason = c.db.prepare('INSERT INTO store_reasons(version,search_id,subscribed) VALUES(?,?,?)')
  for (const [userId, rows] of newReasons(c, variant)) {
    const { version } = add.get(arrival.seq, userId)
    for (const row of rows) reason.run(version, row.id, row.notify)
    if (rows.some(row => row.notify)) {
      const cadence=rows.filter(r=>r.notify).map(r=>r.cadence||'instant')
      c.emit({type:'saved.match',userId,entityId:variantId,version,data:{title:variant.title,
        cadence:cadence.includes('instant')?'instant':cadence.includes('daytime')?'daytime':'daily'}})
    }
  }
}

const reasons = (delivered=false)=>`
  FROM store_matches m
  JOIN store_arrivals a ON a.seq=m.arrival
  JOIN store_reasons r ON r.version=m.version
  JOIN store_searches s ON s.id=r.search_id AND s.user_id=m.user_id
  WHERE m.user_id=? AND (s.paused=0 ${delivered?`OR (r.subscribed=1 AND EXISTS
    (SELECT 1 FROM store_prefs p WHERE p.search_id=r.search_id AND p.once_only=1))`:''})
    AND a.seq=(SELECT MAX(seq) FROM store_arrivals WHERE variant_id=a.variant_id)
`

export function eventCurrent(c, event) {
  if (!enabled(c) || event?.type !== 'saved.match' || !Number.isSafeInteger(event.version)
      || typeof event.userId !== 'string' || typeof event.entityId !== 'string') return false
  if ((c.actor.role === 'buyer' && c.actor.id !== event.userId) || !c.s.goods.channelSafe(c)) return false
  const variant = visibleVariant(c, event.entityId)
  if (!variant || variant.free <= 0 || event.data?.title !== variant.title) return false
  return c.db.prepare(`SELECT s.criteria ${reasons(c.mode==='demo'&&event.delivered)}
    AND m.version=? AND a.variant_id=? AND r.subscribed=1 AND s.notify=1`)
    .all(event.userId, event.version, variant.id)
    .some(row => matches(c, variant, JSON.parse(row.criteria)))
}

function validation(c, field) {
  c.fail('VALIDATION', { field, reason: 'invalid' })
}

function buyer(run, keys = []) {
  return {
    access: 'buyer', write: run !== list,
    run(c, p = {}) {
      c.require('buyer')
      if (c.mode === 'closed') c.fail('CHANNEL_CLOSED')
      if (!enabled(c)) c.fail('NOT_FOUND')
      if (c.mode === 'local' && p?.notify === true) c.fail('CHANNEL_CLOSED')
      if (!p || typeof p !== 'object' || Array.isArray(p)
          || Object.keys(p).some(key => !keys.includes(key))) validation(c, 'input')
      for (const field of ['notify', 'paused', 'active']) {
        if (field in p && typeof p[field] !== 'boolean') validation(c, field)
      }
      return run(c, p)
    }
  }
}

function ownSearch(c, id) {
  if (typeof id !== 'string' || !id) validation(c, 'id')
  const row = c.db.prepare('SELECT * FROM store_searches WHERE id=? AND user_id=?').get(id, c.actor.id)
  if (!row) c.fail('NOT_FOUND')
  const query = JSON.parse(row.criteria)
  if (query.variantId && !visibleVariant(c, query.variantId)) c.fail('NOT_FOUND')
  return row
}

function options(c,id) {
  const pref=c.db.prepare('SELECT * FROM store_prefs WHERE search_id=?').get(id)
  return {revision:pref?.revision??1,once:!!pref?.once_only,cadence:pref?.cadence??'instant'}
}

function changeOptions(c,id,p,existing) {
  const prev=options(c,id)
  if(existing&&p.revision!==undefined&&prev.revision!==p.revision)c.fail('CONFLICT',{version:prev.revision})
  if(p.once!==undefined&&typeof p.once!=='boolean')validation(c,'once')
  if(p.cadence!==undefined&&!['instant','daytime','daily'].includes(p.cadence))validation(c,'cadence')
  c.db.prepare(`INSERT INTO store_prefs VALUES(?,?,?,?)
    ON CONFLICT(search_id) DO UPDATE SET revision=excluded.revision,once_only=excluded.once_only,cadence=excluded.cadence`)
    .run(id,prev.revision+Number(existing),Number(p.once??prev.once),p.cadence??prev.cadence)
}

function describe(c, row, catalog) {
  const query = JSON.parse(row.criteria)
  const variant = query.variantId && catalog.get(query.variantId)
  if (query.variantId && !variant) return null
  let count = 0
  const preview=[]
  for (const offer of variant ? [variant] : catalog.values()) {
    if (matches(c, offer, query)) {
      count++
      if(preview.length<3)preview.push({id:offer.id,seriesId:offer.seriesId,title:offer.title,label:offer.label,price:offer.price})
    }
  }
  const search = { id: row.id, query, paused: !!row.paused, notify: !!row.notify, count,preview,...options(c,row.id) }
  if (variant) search.variant = variant
  return search
}

function catalogMap(c) {
  return new Map(offers(c).map(offer => [offer.id, offer]))
}

function list(c) {
  const catalog = catalogMap(c)
  const favorites = c.db.prepare('SELECT variant_id FROM store_favorites WHERE user_id=? ORDER BY added DESC,rowid DESC')
    .all(c.actor.id).map(row => catalog.get(row.variant_id)).filter(Boolean)
  const searches = c.db.prepare('SELECT * FROM store_searches WHERE user_id=? ORDER BY updated DESC,rowid DESC')
    .all(c.actor.id).map(row => describe(c, row, catalog)).filter(Boolean)
  const grouped = new Map()
  for (const row of c.db.prepare(`SELECT m.version,a.variant_id,a.at,a.kind,s.id,s.criteria
      ${reasons(true)} ORDER BY m.version DESC,s.id`).iterate(c.actor.id)) {
    const variant = catalog.get(row.variant_id)
    if (!variant || variant.free <= 0 || !matches(c, variant, JSON.parse(row.criteria))) continue
    if (!grouped.has(row.version)) {
      grouped.set(row.version, { variant, kind: row.kind, at: new Date(row.at).toISOString(), searches: [] })
    }
    grouped.get(row.version).searches.push(row.id)
  }
  return { favorites, searches, arrivals: [...grouped.values()], ...recommendations(c,catalog) }
}

function favorite(c, { variantId, active }) {
  if (typeof variantId !== 'string' || !variantId) validation(c, 'variantId')
  if (typeof active !== 'boolean') validation(c, 'active')
  if (!visibleVariant(c, variantId)) c.fail('NOT_FOUND')
  if (active) {
    c.db.prepare('INSERT INTO store_favorites(user_id,variant_id,added) VALUES(?,?,?) ON CONFLICT DO NOTHING')
      .run(c.actor.id, variantId, c.now)
  } else {
    c.db.prepare('DELETE FROM store_favorites WHERE user_id=? AND variant_id=?').run(c.actor.id, variantId)
  }
  return { ok: true }
}

function revoke(c, id) {
  // Opting back in never reactivates an already queued message.
  c.db.prepare('UPDATE store_reasons SET subscribed=0 WHERE search_id=?').run(id)
}

function forgetReasons(c, id) {
  c.db.prepare('DELETE FROM store_reasons WHERE search_id=?').run(id)
  // Drop the private association when its last supporting search is gone.
  c.db.prepare(`DELETE FROM store_matches WHERE user_id=? AND NOT EXISTS
    (SELECT 1 FROM store_reasons r WHERE r.version=store_matches.version)`).run(c.actor.id)
}

function save(c, p) {
  const old = 'id' in p ? ownSearch(c, p.id) : null
  if (!p.query || typeof p.query !== 'object' || Array.isArray(p.query)) validation(c, 'query')
  const query = normalizeQuery(c, p.query)
  for (const field of ['sort', 'offset', 'limit', 'inStock']) delete query[field]
  if (!Object.keys(query).length) validation(c, 'query')
  if (query.variantId && !visibleVariant(c, query.variantId)) c.fail('NOT_FOUND')
  // Persist only what was entered. A category's implicit unit can change later.
  const fingerprint = canonical(query)
  const criteriaKey = canonical(query, c.config.categories)
  let same = c.db.prepare('SELECT id FROM store_searches WHERE user_id=? AND fingerprint=?')
    .get(c.actor.id, fingerprint)
  // Compare with the current units, including keys created before normalization.
  if (!same && (query.attrs || query.q || query.brand || query.brands)) {
    const rows = c.db.prepare('SELECT id,criteria FROM store_searches WHERE user_id=?').iterate(c.actor.id)
    for (const row of rows) {
      if (canonical(JSON.parse(row.criteria), c.config.categories) === criteriaKey) {
        same = row
        break
      }
    }
  }
  // The command journal can replay mutations. Read all private content via saved.list.
  if (same && !old) return { existing: true, search: { id: same.id } }
  if (same && same.id !== old.id) c.fail('DUPLICATE')

  const id = old?.id ?? c.id()
  const notify = Number(p.notify ?? old?.notify ?? false)
  if (old) {
    if (canonical(JSON.parse(old.criteria), c.config.categories) !== criteriaKey) {
      forgetReasons(c, id)
    } else if (!notify) revoke(c, id)
    c.db.prepare('UPDATE store_searches SET criteria=?,fingerprint=?,notify=?,updated=? WHERE id=? AND user_id=?')
      .run(JSON.stringify(query), fingerprint, notify, c.now, id, c.actor.id)
  } else {
    c.db.prepare('INSERT INTO store_searches(id,user_id,criteria,fingerprint,paused,notify,updated) VALUES(?,?,?,?,0,?,?)')
      .run(id, c.actor.id, JSON.stringify(query), fingerprint, notify, c.now)
  }
  changeOptions(c,id,p,!!old)
  return { existing: !!same, search: { id } }
}

function update(c, p) {
  const old = ownSearch(c, p.id)
  if (!['paused','notify','cadence','once'].some(k=>k in p)) validation(c, 'input')
  changeOptions(c,old.id,p,true)
  const paused = Number(p.paused ?? old.paused)
  const notify = Number(p.notify ?? old.notify)
  if (paused || !notify) revoke(c, old.id)
  c.db.prepare('UPDATE store_searches SET paused=?,notify=?,updated=? WHERE id=? AND user_id=?')
    .run(paused, notify, c.now, old.id, c.actor.id)
  return { search: { id: old.id } }
}

function remove(c, { id,revision }) {
  ownSearch(c, id)
  if(revision!==undefined&&revision!==options(c,id).revision)c.fail('CONFLICT')
  forgetReasons(c, id)
  c.db.prepare('DELETE FROM store_searches WHERE id=? AND user_id=?').run(id, c.actor.id)
  return { ok: true }
}

const bySpecificity = (a, b) => a.choices.size - b.choices.size || Number(b.exact) - Number(a.exact)

// An exact A and an exact B are separate needs, even when A-or-B is also saved.
// Partially overlapping flexible searches share one seat and keep all alternatives.
function interests(requests) {
  const groups = new Set()
  for (const request of requests.sort(bySpecificity)) {
    const overlap = [...groups].filter(g => !g.choices.isDisjointFrom(request.choices))
    if (overlap.some(g => g.choices.isSubsetOf(request.choices))) continue
    for (const group of overlap) {
      groups.delete(group)
      for (const item of group.choices) request.choices.add(item)
    }
    groups.add(request)
  }
  return [...groups]
}

// One seat per independent interest, capacity = free stock. An augmenting path can move an
// earlier flexible match to a different variant to accommodate a stricter one.
function allocate(people) {
  const occupants = new Map()
  for (const start of people) {
    const queue = [start]
    const previous = new Map()
    for (const person of queue) {
      for (const item of person.choices) {
        if (item.free <= 0 || previous.has(item)) continue
        previous.set(item, person)
        if (!occupants.has(item)) occupants.set(item, new Set())
        const seats = occupants.get(item)
        if (seats.size < item.free) {
          let next = item
          while (next) {
            const buyer = previous.get(next)
            const old = buyer.assigned
            if (old) occupants.get(old).delete(buyer)
            occupants.get(next).add(buyer)
            buyer.assigned = next
            next = old
          }
          break
        }
        for (const buyer of seats) queue.push(buyer)
      }
      if (start.assigned) break
    }
  }
}

export function demand(c, { from, to } = {}) {
  c.require('reports')
  if (typeof from !== 'string' || !Number.isFinite(Date.parse(from))) validation(c, 'from')
  if (typeof to !== 'string' || !(Date.parse(to) > Date.parse(from))) validation(c, 'to')
  const sales = new Map(c.s.trade.sales(c, from, to).map(row => [row.variantId, row]))
  const products = c.s.goods.all(c)
  const available = new Map()
  const items = products.map(product => {
    const variantId = product.id
    const { free } = c.s.trade.stock(c, variantId)
    const { sold = 0, returned = 0, net = 0, amount = 0 } = sales.get(variantId) ?? {}
    const title = [product.title, product.label].filter(Boolean).join(' · ')
    const item = { variantId, title, free, sold, returned, net, amount, waiting: 0, unmet: 0 }
    if (enabled(c) && c.visible(product)) available.set(variantId, { offer: { ...product, free }, item })
    return item
  })
  if (!enabled(c)) return { items, zero: [], people: 0, unmet: 0 }

  const users = new Map()
  const unmet = new Set()
  const empty = new Map()
  for (const row of activeSearches(c)) {
    const query = { ...JSON.parse(row.criteria), inStock: false }
    const exact = query.variantId && available.get(query.variantId)
    if (query.variantId && !exact) continue
    if (!users.has(row.user_id)) users.set(row.user_id, [])
    const choices = new Set()
    let found = false
    for (const { item, offer } of exact ? [exact] : available.values()) {
      if (!matches(c, offer, query)) continue
      choices.add(item)
      if (item.free > 0) found = true
    }
    if (choices.size) users.get(row.user_id).push({ userId: row.user_id, choices, exact: !!exact })
    else unmet.add(row.user_id)
    // Only current, explicitly saved zero-result interests. Group on trusted
    // catalog labels; never send typed queries or customer keys to the desk.
    if (!found) {
      const categoryId = exact?.offer.categoryId ?? query.categoryId
      const label = c.config.categories.find(cat => cat.id === categoryId && cat.active)?.title
        ?? c.text('store.zeroOther', {}, 'desk')
      if (!empty.has(label)) empty.set(label, new Set())
      empty.get(label).add(row.user_id)
    }
  }
  const independent = [...users.values()].flatMap(interests).sort(bySpecificity)
  allocate(independent)
  for (const request of independent) {
    if (request.exact) for (const item of request.choices) item.waiting++
    if (request.assigned) continue
    unmet.add(request.userId)
    for (const item of request.choices) item.unmet++
  }
  const zero = [...empty].filter(([, ids]) => ids.size >= 2)
    .map(([label, ids]) => ({ label, count: ids.size })).sort((a, b) => b.count - a.count)
  return { items, zero, people: users.size, unmet: unmet.size }
}

export const actions = {
  ...accountActions,
  ...insightActions,
  'report.demand': { access: 'reports', run: demand },
  'saved.list': buyer(list),
  'saved.favorite': buyer(favorite, ['variantId', 'active']),
  'saved.save': buyer(save, ['id', 'query', 'notify','revision','once','cadence']),
  'saved.update': buyer(update, ['id', 'paused', 'notify','revision','once','cadence']),
  'saved.delete': buyer(remove, ['id','revision'])
}
