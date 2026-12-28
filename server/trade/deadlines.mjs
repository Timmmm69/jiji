import { addEvent } from './delivery.mjs'

// Use the published calendar from checkout even when the seller has since
// shortened a day or moved the store to another time zone.
export function deadline(c,row,start,hours) {
  const config=row.termsVersion===c.config.version ? c.config :
    JSON.parse(c.db.prepare('SELECT config FROM core_versions WHERE version=?').get(row.termsVersion).config)
  return c.workAfter(start,hours,config)
}

export function missed(c,row,d,at) {
  // Losing the key must not stall every other reservation in a job batch.
  // Leaving 'ready' revokes the code independently of the encrypted record.
  if (d.data.method.code) {
    try { delete d.secret.code }
    catch (error) { if (error.code!=='UNAVAILABLE'||c.actor.role!=='system') throw error }
  }
  const data=d.data
  delete data.offer
  delete data.agreement
  delete data.holdUntil
  data.requote=true
  data.rescheduleUntil=deadline(c,row,at,data.method.quoteHours)
  addEvent(c,data,'noShow')
}

// The first deadline takes precedence. It supersedes a generic reminder,
// never the hard reservation cutoff on a new order.
export function schedule(c,row,data) {
  const choices=[
    ['pickup',data.stage==='ready'?data.holdUntil:null],
    ['reschedule',data.rescheduleUntil],
    ['offer',data.offer&&!data.offer.expired?data.offer.until:null]
  ].filter(([,date])=>date).sort((a,b)=>Date.parse(a[1])-Date.parse(b[1]))
  if (!choices.length) {
    delete data.timer
    return
  }
  const [kind,date]=choices[0], until=Date.parse(date)
  if (data.timer?.kind===kind&&data.timer.until===until) return
  const pickup=kind==='pickup'
  const start=pickup?Math.max(c.now,row.agreedAt):c.now
  const hours=pickup?data.method.holdHours:data.method.quoteHours
  let delay=hours/2, at=Date.parse(deadline(c,row,start,delay))
  // A short reservation or earlier appointment may cap the response window.
  // Never turn the intervening night or weekend into working time.
  while (at>=until&&delay>1/60&&start<until) {
    delay/=2
    at=Date.parse(deadline(c,row,start,delay))
  }
  at=Math.min(at,until)
  data.timer={kind,at,until}
}

export function dueRows(c,limit) {
  return c.db.prepare(`SELECT o.* FROM trade_orders o
    WHERE status='new' AND (expiresAt<=? OR (remindedAt IS NULL AND remindAt<=? AND NOT EXISTS (
      SELECT 1 FROM trade_fulfillment f WHERE f.orderId=o.id AND json_extract(f.data,'$.timer.at') IS NOT NULL)))
    UNION ALL
    SELECT o.* FROM trade_fulfillment f JOIN trade_orders o ON o.id=f.orderId
    WHERE json_extract(f.data,'$.timer.at')<=? AND
      (o.status='agreed' OR (o.status='new' AND o.expiresAt>?))
    ORDER BY expiresAt,seq LIMIT ?`).all(c.now,c.now,c.now,c.now,limit)
}

export function expireDelivery(c,d) {
  const data=d.data
  // No pending proposal, request or pickup credential survives expiration.
  for (const k of ['timer','offer','reduction','holdUntil','rescheduleUntil','cancelRequest','addressReview'])
    delete data[k]
  addEvent(c,data,'expired')
  d.save()
}
