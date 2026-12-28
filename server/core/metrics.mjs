import { statSync } from 'node:fs'
export function createMetrics(file,budget=0) {
  const cpu=process.cpuUsage()
  let requests=0,errors=0,totalMs=0,maxMs=0,jobs=0,retries=0
  function read() {
    const usage=process.cpuUsage(cpu)
    const size=suffix=>statSync(file+suffix,{throwIfNoEntry:false})?.size??0
    const dbBytes=size(''),walBytes=size('-wal')
    const ratio=budget?requests/budget:0
    return {requests,errors,jobs,retries,meanMs:Math.round(totalMs/(requests||1)),maxMs:Math.ceil(maxMs),
      cpuMs:Math.round((usage.user+usage.system)/1000),dbBytes,walBytes,
      budget,level:ratio>=1?'limit':ratio>=.85?'reduce':ratio>=.7?'warning':'normal'}
  }
  return {
    http(status,ms){requests++;if(status>=400) errors++;totalMs+=ms;maxMs=Math.max(ms,maxMs)},
    job(){jobs++},retry(){retries++},read,
    reduce:()=>budget>0&&requests>=budget*.85
  }
}
