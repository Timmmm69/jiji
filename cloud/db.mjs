// Synchronous subset of node:sqlite used by Shop. A Durable Object owns the
// connection. There is no path, journal configuration, or explicit BEGIN here.
const maxWork={rowsRead:200_000,rowsWritten:20_000,statements:30_000}
const unavailable=()=>Object.assign(Error('Превышен лимит хранилища.'),{errcode:13})
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ownerHash=/^[a-zA-Z0-9_-]{43}:[a-f0-9]{128}$/

export function durableDatabase(storage,limits={}) {
  const sql=storage.sql
  const usage={rowsRead:0,rowsWritten:0,statements:0}
  const budget={...maxWork}
  for (const [key,value] of Object.entries(limits)) {
    if (!Object.hasOwn(budget,key)||!Number.isSafeInteger(value)||value<1||value>budget[key])
      throw Error('Неверный лимит транзакции.')
    budget[key]=value
  }
  let start
  function check() {
    if (start && (usage.statements-start.statements>budget.statements ||
        usage.rowsRead-start.rowsRead>budget.rowsRead ||
        usage.rowsWritten-start.rowsWritten>budget.rowsWritten)) throw unavailable()
  }
  function execute(query,args,read) {
    if (args.length>100) throw unavailable()
    ++usage.statements
    check()
    let cursor
    try {
      cursor=sql.exec(query,...args)
      return read(cursor)
    } catch (error) {
      if (/SQLITE_(FULL|TOOBIG|IOERR|BUSY|LOCKED)|quota exceeded/i.test(error.message)) throw unavailable()
      throw error
    } finally {
      if (cursor) {
        usage.rowsRead+=cursor.rowsRead
        usage.rowsWritten+=cursor.rowsWritten
        check()
      }
    }
  }
  function prepare(query) {
    return {
      all:(...args)=>execute(query,args,cursor=>cursor.toArray()),
      get:(...args)=>execute(query,args,cursor=>cursor.next().value),
      iterate(...args) {
        // Account even when the caller stops after a partial read.
        const cursor=execute(query,args,c=>c)
        return iterate(cursor)
      },
      run(...args) {
        execute(query,args,cursor=>cursor.toArray())
        // rowsWritten includes index updates. Shop expects SQLite changes(),
        // e.g. one newly recorded notification, or zero on a duplicate.
        return execute('SELECT changes() AS changes',[],cursor=>cursor.one())
      }
    }
  }
  function* iterate(cursor) {
    const read=cursor.rowsRead,written=cursor.rowsWritten
    try { yield* cursor }
    finally {
      usage.rowsRead+=cursor.rowsRead-read
      usage.rowsWritten+=cursor.rowsWritten-written
      check()
    }
  }
  return {
    prepare,
    externalCleanup:true,
    exec(query) {
      if (query.trim()) execute(query,[],cursor=>cursor.toArray())
    },
    bootstrap(mode,owner) {
      if (mode!=='pilot'||typeof owner?.installId!=='string'||!uuid.test(owner.installId)||
          typeof owner.hash!=='string'||!ownerHash.test(owner.hash))
        throw Error('Неверные параметры облачной установки.')
      if (prepare('PRAGMA foreign_keys').get().foreign_keys!==1)
        throw Error('Внешние ключи отключены.')
      return {installId:owner.installId,hash:owner.hash}
    },
    get isTransaction() { return !!start },
    transactionSync(run) {
      const outer=!start
      if (outer) start={...usage}
      try {
        return storage.transactionSync(()=>{
          const result=run()
          if (result?.then) throw Error('Транзакция должна быть синхронной.')
          check()
          return result
        })
      } finally {
        if (outer) start=undefined
      }
    },
    usage:()=>({...usage,databaseSize:sql.databaseSize}),
    close() {} // Only the runtime can close Durable Object storage.
  }
}
