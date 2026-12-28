import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createConnection, createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { client, line } from './client.mjs'

const root = fileURLToPath(new URL('../../',import.meta.url))
const available = existsSync(join(root,'.data/source/invoice.xlsx'))
const execute = promisify(execFile)
const options = { cwd:root, windowsHide:true, timeout:25000 }

// Exercise the real entry point. Neither the workbook nor its rows are fixtures in source control.
async function installation(t) {
  const dir = await mkdtemp(join(tmpdir(),'shop-local-'))
  const args = ['scripts/local.mjs','--test-dir',dir]
  const processes = new Set()
  async function stop() {
    if (!processes.size) return
    const done = [...processes].map(child=>once(child,'exit'))
    await execute(process.execPath,[...args,'--stop'],options)
    await Promise.all(done)
  }
  t.after(async()=>{
    try { await stop() } finally {
      for (const child of processes) child.kill()
      await rm(dir,{recursive:true,force:true,maxRetries:5})
    }
  })
  async function start() {
    const child = spawn(process.execPath,args,{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']})
    processes.add(child)
    child.once('exit',()=>processes.delete(child))
    let error = ''
    child.stderr.on('data',chunk=>{ error = (error+chunk).slice(-800) })
    const output = createInterface({input:child.stdout,signal:AbortSignal.timeout(20000)})
    for await (const text of output) {
      const url = text.match(/http:\/\/127\.0\.0\.1:\d+(?=\/)/)?.[0]
      if (url) return url
    }
    throw Error('Не получен локальный адрес. '+error)
  }
  const password = async()=> (await readFile(join(dir,'owner.txt'),'utf8')).trim()
  const check = async()=>JSON.parse((await execute(process.execPath,['scripts/manage.mjs','check'],
    {...options,env:{...process.env,SHOP_DATA_DIR:dir}})).stdout)
  return {start,stop,password,check}
}

test('Локальный запуск, бронь после перезапуска, независимая чистая копия и занятый порт',
  {skip:!available,timeout:90000},async t=>{
    const app = await installation(t)
    const [origin,same] = await Promise.all([app.start(),app.start()])
    assert.equal(origin,same)
    const web = client(origin)
    const session = await web.call('session.get')
    assert.equal(session.mode,'local')
    assert.equal(session.config.currency,null)
    const stock = await app.check()
    assert.equal(stock.physical,37)
    assert.equal(stock.reserved,0)
    const {items} = await web.call('catalog.search',{categoryId:'liquid',inStock:true})
    assert.equal(items.length,7)
    const offer = items[0].variant
    const input = {lines:[line(offer,1)],termsVersion:session.config.version,contact:'Тестовый покупатель'}
    const {order} = await web.call('order.create',input)
    const password = await app.password()
    const idle = createConnection({host:'127.0.0.1',port:Number(new URL(origin).port)})
    t.after(()=>idle.destroy())
    await once(idle,'connect')
    await app.stop()
    assert.equal(await app.start(),origin)
    const restored = await web.call('session.get')
    assert.equal(restored.installId,session.installId)
    assert.equal((await web.call('order.mine')).orders[0].id,order.id)
    const pending = await app.check()
    assert.equal(pending.physical,37)
    assert.equal(pending.reserved,1)
    const primary = client(origin,true)
    await primary.login(password)
    const second = await installation(t)
    const alternate = await second.start()
    const fresh = await client(alternate).call('session.get')
    assert.notEqual(fresh.installId,session.installId)
    assert.notEqual(await second.password(),password)
    assert.equal((await second.check()).reserved,0)
    assert.equal((await app.check()).reserved,1)
    await second.stop()
    await primary.call('order.change',{id:order.id,version:order.version,action:'cancel',reason:'Проверка'})
    await app.stop()

    const busy = createServer()
    busy.listen(Number(new URL(origin).port),'127.0.0.1')
    await once(busy,'listening')
    t.after(()=>busy.close())
    const relocated = await app.start()
    assert.notEqual(relocated,origin)
    const after = await app.check()
    assert.equal(after.id,stock.id)
    assert.equal(after.physical,37)
    assert.equal(after.reserved,0)
    assert.equal((await client(relocated).call('session.get')).installId,session.installId)
    for (const path of ['/.data/source/invoice.xlsx','/owner.txt','/shop.sqlite','/scripts/local.mjs','/mini/']) {
      const response = await fetch(relocated+path,{redirect:'manual'})
      assert.ok([403,404].includes(response.status),path)
    }
  })
