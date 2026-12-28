// Interpret wall-clock input in the published shop zone, independently of the device.
function formatter(timeZone) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone, year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23' })
}

export function dateKey(date, timeZone) {
  return formatter(timeZone).format(date).slice(0,10)
}

export function shiftDate(key, days) {
  const date=new Date(key+'T00:00:00Z')
  if (!Number.isFinite(+date) || date.toISOString().slice(0,10)!==key) return null
  date.setUTCDate(date.getUTCDate()+days)
  return date.toISOString().slice(0,10)
}

// Sample offsets on both sides of a transition. Never silently move a delivery
// through a spring gap, or pick one of the two instants in a repeated hour.
export function shopInstant(value, timeZone='UTC') {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return null
  const wall=Date.parse(value+':00Z')
  if (!Number.isFinite(wall)) return null
  const fmt=formatter(timeZone)
  const local=ms=>fmt.format(ms).replace(' ','T')
  const candidates=new Set()
  for (const delta of [-86400000,0,86400000]) {
    const ms=wall+delta
    const instant=wall-(Date.parse(local(ms)+'Z')-ms)
    if (local(instant)===value+':00') candidates.add(instant)
  }
  return candidates.size===1 ? new Date([...candidates][0]) : null
}

// The first instant on or after a date can differ from local 00:00.
export function startOfDay(key, timeZone) {
  const fmt=formatter(timeZone)
  const pivot=Date.parse(key+'T00:00:00Z')
  let lo=pivot-86400000, hi=pivot+86400000
  while (hi-lo>1) {
    const mid=Math.floor((hi+lo)/2)
    if (fmt.format(mid).slice(0,10)<key) lo=mid
    else hi=mid
  }
  return new Date(hi).toISOString()
}
