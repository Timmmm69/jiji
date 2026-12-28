// Work in real elapsed minutes. An offset transition may skip or repeat wall-clock minutes.
export function workAfter(config,start,hours) {
  const {schedule:s,timezone}=config
  const fmt = new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
  function local(t) {
    const a=Object.fromEntries(fmt.formatToParts(t).map(p=>[p.type,p.value]))
    const date=a.year+'-'+a.month+'-'+a.day
    const mins=Number(a.hour)*60+Number(a.minute)
    const day=new Date(date).getUTCDay()||7
    return {date,mins,open:s.days.includes(day)&&!s.closed.includes(date),offset:Date.parse(date)+mins*60000-t}
  }
  const minutes=str=>Number(str.slice(0,2))*60+Number(str.slice(3))
  const exceptions=new Map()
  for (const {date,open,close} of s.exceptions??[]) {
    if (!exceptions.has(date)) exceptions.set(date,[])
    exceptions.get(date).push([minutes(open), minutes(close)])
  }
  for (const slots of exceptions.values()) slots.sort((a,b)=>a[0]-b[0])
  const open=minutes(s.open),close=minutes(s.close)
  let t=Math.floor(start/60000)*60000, remaining=Math.round(hours*3600000)
  if (!Number.isSafeInteger(t)||!Number.isSafeInteger(remaining)||remaining<0||close<=open||!s.days.length) throw RangeError()
  if (!remaining) return new Date(start).toISOString()
  while (remaining>0) {
    const here=local(t)
    const slots=exceptions.get(here.date)??(here.open?[[open,close]]:[])
    const slot=slots.find(([,end])=>here.mins<end)
    const working=slot&&here.mins>=slot[0]
    const next=slot?(working?slot[1]:slot[0]):1440
    let end=t+(next-here.mins)*60000
    if (local(end).offset!==here.offset) {
      let lo=t
      while (end-lo>60000) {
        const m=lo+Math.floor((end-lo)/120000)*60000
        if (local(m).offset===here.offset) lo=m
        else end=m
      }
    }
    if (working) {
      const from=Math.max(t,start)
      if (remaining<=end-from) return new Date(from+remaining).toISOString()
      remaining-=end-from
    }
    t=end
  }
}
