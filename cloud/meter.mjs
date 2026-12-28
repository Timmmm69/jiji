import { fail } from '../server/core/access.mjs'

export const meterSchema = `
  CREATE TABLE IF NOT EXISTS cloud_meter (
    id INTEGER PRIMARY KEY CHECK (id=1), day INTEGER NOT NULL,
    requests INTEGER NOT NULL DEFAULT 0, reads INTEGER NOT NULL DEFAULT 0,
    writes INTEGER NOT NULL DEFAULT 0, jobs INTEGER NOT NULL DEFAULT 0,
    retries INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0
  );
  INSERT OR IGNORE INTO cloud_meter(id,day) VALUES(1,0);
  CREATE TABLE IF NOT EXISTS cloud_admin_nonce (nonce TEXT PRIMARY KEY, expires INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS cloud_admin_expiry ON cloud_admin_nonce(expires);
  CREATE TABLE IF NOT EXISTS cloud_health (id INTEGER PRIMARY KEY, tick INTEGER);
  CREATE TABLE IF NOT EXISTS cloud_auth (at INTEGER NOT NULL);
`

// A per-installation guard, not an account billing API. Reserve part of the
// daily allowance for the signed maintenance path, including after evictions.
export function meter(db,budget) {
  let current, retries=0
  const limits = { requests:budget, reads:4_000_000, writes:80_000 }
  const ratio = () => Math.max(...Object.keys(limits).map(key=>current[key]/limits[key]))
  const read = (now=Date.now()) => {
    const used = ratio()
    const lastTick=db.prepare('SELECT tick FROM cloud_health WHERE id=1').get()?.tick
    const late=!Number.isSafeInteger(lastTick) || lastTick>now || now-lastTick>300000
    return { ...current, late, lastTick:lastTick?new Date(lastTick).toISOString():null, limits, budget, dbBytes:db.usage().databaseSize,
      level:used>=1?'limit':used>=.85?'reduce':used>=.7?'warning':'normal' }
  }
  return {
    read, reduce:()=>ratio()>=.85, retry:()=>{retries++},
    run(now,priority,fn) {
      const day = Math.floor(now / 86400000)
      current = db.prepare('SELECT * FROM cloud_meter WHERE id=1').get()
      if (day>current.day) {
        db.exec('UPDATE cloud_meter SET day='+day+',requests=0,reads=0,writes=0,jobs=0,retries=0,errors=0')
        current = db.prepare('SELECT * FROM cloud_meter WHERE id=1').get()
      }
      const threshold=priority==='critical' ? 1 : priority==='tick' ? .98 : .95
      if (day!==current.day || ratio()>=threshold || db.usage().databaseSize>=900_000_000) fail('RATE_LIMIT')
      const before=db.usage()
      retries=0
      const record=failed=>{
        const after=db.usage()
        db.prepare(`UPDATE cloud_meter SET requests=requests+1,reads=reads+?,writes=writes+?,
          jobs=jobs+?,retries=retries+?,errors=errors+? WHERE id=1`)
          .run(after.rowsRead-before.rowsRead+3,after.rowsWritten-before.rowsWritten+1,
            Number(priority==='tick'),retries,Number(failed))
      }
      try {
        return db.transactionSync(()=>{
          const output=fn()
          const after=db.usage()
          if (current.reads+after.rowsRead-before.rowsRead+3>limits.reads*threshold ||
              current.writes+after.rowsWritten-before.rowsWritten+1>limits.writes*threshold) fail('RATE_LIMIT')
          record(!output.result.ok)
          return output
        })
      } catch (error) {
        record(true)
        throw error
      }
    }
  }
}

export function throttle(db,now) {
  return {
    blocked:()=>db.prepare('SELECT count(*) AS n FROM cloud_auth WHERE at>?').get(now-60000).n>=10,
    add() {
      db.prepare('DELETE FROM cloud_auth WHERE at<=?').run(now-60000)
      db.prepare('INSERT INTO cloud_auth VALUES (?)').run(now)
    }
  }
}
