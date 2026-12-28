import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {hashPassword} from '../server/core/db.mjs'

// Kept out of the production Worker. All probes run inside real workerd SQL,
// with a fresh in-memory Miniflare namespace and synthetic credentials.
const worker=`
import {durableDatabase} from './cloud/db.mjs'
import {transaction,migrate,migrationSteps,verifyPassword} from './server/core/db.mjs'
import {dictionary} from './server/core/config.mjs'
import * as goods from './server/goods/index.mjs'
import * as trade from './server/trade/index.mjs'
import * as store from './server/store/index.mjs'
import * as telegram from './server/telegram/index.mjs'
const modules={goods,trade,store,telegram}
const policy={categories:['paper'],market:'US',currency:'USD',termsVersion:1}
function rejected(run) {
  try { run();return false } catch (e) { return e.errcode??true }
}
export default { fetch(r,env) {
  return env.DB.getByName(new URL(r.url).hostname).fetch(r)
}}
export class Probe {
  constructor(ctx,env) { this.storage=ctx.storage;this.env=env }
  fetch(r) {
    const storage=this.storage,db=durableDatabase(storage)
    const owner={installId:this.env.ID,hash:this.env.HASH}
    const open=(opts=owner,sources=modules,mode='pilot')=>migrate(db,sources,mode,Date.now(),opts,dictionary(),policy)
    const tx=run=>transaction(db,true,run)
    const count=()=>db.prepare('SELECT count(*) AS n FROM telegram_nonce').get().n
    const insert=db.prepare('INSERT OR IGNORE INTO telegram_nonce VALUES(?,?)')
    const path=new URL(r.url).pathname
    if (path==='/schema') {
      const opened=open()
      const stored=db.prepare("SELECT hash FROM core_users WHERE role='owner'").get()
      return Response.json({
        id:opened.id,login:verifyPassword(this.env.PASSWORD,stored.hash),
        pending:migrationSteps(db,modules,true).length,amount:count(),
        wrongId:rejected(()=>open({...owner,installId:crypto.randomUUID()})),
        wrongMode:rejected(()=>open(owner,modules,'closed')),
        plain:rejected(()=>open({...owner,hash:'invalid'}))
      })
    }
    if (path==='/migrate') {
      const changed={...modules,trade:{...trade,schema:trade.schema+' '}}
      const bad={...modules,trade:{...trade,migrations:[...(modules.trade.migrations??[]),
        "INSERT INTO telegram_nonce VALUES('migration',1)",'INSERT INTO no_such_table VALUES(1)']}}
      const mismatch=rejected(()=>open(owner,changed))
      const rolledBack=rejected(()=>open(owner,bad))
      return Response.json({mismatch,rolledBack,id:open().id,count:count()})
    }
    if (path==='/write') {
      const before=db.usage()
      const data=tx(()=>{
        const added=insert.run('a',1).changes,duplicate=insert.run('a',2).changes
        const rollback=rejected(()=>tx(()=>{insert.run('b',3);throw Error('rollback')}))
        const row=db.prepare("DELETE FROM telegram_nonce WHERE nonce='a' RETURNING expires").get()
        insert.run('c',4)
        return {added,duplicate,rollback,expires:row.expires,inside:db.isTransaction}
      })
      const aborted=rejected(()=>tx(()=>{insert.run('d',5);return Promise.resolve()}))
      const read=db.prepare('SELECT nonce FROM telegram_nonce ORDER BY nonce')
      return Response.json({data,aborted,outside:db.isTransaction,first:read.get().nonce,
        all:read.all(),iter:[...read.iterate()],missing:!db.prepare('SELECT 1 WHERE 0').get(),
        before,after:db.usage()})
    }
    if (path==='/guard') {
      const small=durableDatabase(storage,{rowsWritten:1})
      const over=rejected(()=>transaction(small,true,()=>{
        small.prepare("INSERT INTO telegram_nonce VALUES('e',6)").run()
      }))
      const tight=durableDatabase(storage,{rowsRead:1})
      const scan=rejected(()=>transaction(tight,true,()=>{
        tight.exec("INSERT INTO telegram_nonce VALUES('f',7)")
        for (const row of tight.prepare("SELECT * FROM telegram_nonce").iterate()) void row
      }))
      const fk=rejected(()=>tx(()=>db.exec("INSERT INTO trade_contacts VALUES('x','test')")))
      const ledger=rejected(()=>tx(()=>{
        db.exec("INSERT INTO trade_movements (id,variantId,at,actorId,type,entityId) VALUES ('x','x',1,'test','test','x')")
        db.exec("DELETE FROM trade_movements WHERE id='x'")
      }))
      return Response.json({over,scan,fk,ledger,count:count(),active:small.isTransaction,
        rowsWritten:small.usage().rowsWritten,movements:db.prepare('SELECT count(*) AS n FROM trade_movements').get().n})
    }
    return new Response(null,{status:404})
  }
}
`

const skip=existsSync(new URL('../cloud/node_modules/',import.meta.url))?false:'Install the optional cloud dependencies first'
test('Shop SQLite adapter in workerd',{skip},async t=>{
  const require=createRequire(new URL('../cloud/package.json',import.meta.url))
  const {Miniflare,convertV4MiniflareOptions}=require('miniflare')
  const {build}=require('esbuild')
  const {outputFiles}=await build({stdin:{contents:worker,resolveDir:fileURLToPath(new URL('../',import.meta.url))},
    bundle:true,platform:'node',format:'esm',write:false})
  const password=randomUUID(),id=randomUUID()
  const mf=new Miniflare(convertV4MiniflareOptions({port:0,host:'127.0.0.1',modules:true,
    compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat'],script:outputFiles[0].text,
    durableObjects:{DB:{className:'Probe',useSQLite:true}},
    bindings:{PASSWORD:password,HASH:hashPassword(password),ID:id}}))
  t.after(()=>mf.dispose())
  async function request(path,store='first') {
    const response=await mf.dispatchFetch('https://'+store+'.invalid/'+path)
    assert.equal(response.status,200)
    return response.json()
  }
  const first={id,login:true,pending:0,amount:0,wrongId:true,wrongMode:true,plain:true}
  assert.deepEqual(await request('schema'),first)
  await t.test('schema checksums and rollback of an interrupted upgrade',async()=>{
    assert.deepEqual(await request('migrate'),{mismatch:true,rolledBack:true,id,count:0})
  })
  await t.test('index writes, duplicate, returning, nested rollback and synchronous boundary',async()=>{
    const {before,after,...result}=await request('write')
    assert.deepEqual(result,{data:{added:1,duplicate:0,rollback:true,expires:1,inside:true},
      aborted:true,outside:false,first:'c',all:[{nonce:'c'}],iter:[{nonce:'c'}],missing:true})
    assert.ok(after.rowsRead>before.rowsRead && after.rowsWritten>before.rowsWritten+2)
    assert.ok(after.statements>before.statements && after.databaseSize>0)
  })
  await t.test('quota rollback, foreign keys and immutable stock ledger',async()=>{
    const {rowsWritten,...result}=await request('guard')
    assert.deepEqual(result,{over:13,scan:13,fk:true,ledger:true,count:1,active:false,movements:0})
    assert.ok(rowsWritten>1)
  })
  await t.test('reopening and isolation between Durable Objects',async()=>{
    assert.deepEqual(await request('schema','second'),first)
    assert.deepEqual(await request('schema'),{...first,amount:1})
  })
})
