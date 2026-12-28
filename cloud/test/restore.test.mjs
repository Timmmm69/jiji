import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lab,origin } from './lab.mjs'
import { token,verifyPassword } from '../../server/core/db.mjs'
import { unzipSync } from 'fflate'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

test('Заморозка и зашифрованная копия из workerd, отдельный DO, возврат прав и остатка',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'shop14-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const files=unzipSync(readFileSync(new URL('../../dist/Shop-Cloud.zip',import.meta.url)))
  const op=join(dir,'package','cloud')
  mkdirSync(op,{recursive:true})
  for (const name of ['transfer-cli.mjs','owner-hash.mjs']) {
    writeFileSync(join(op,name),files['cloud/'+name])
  }
  const {runTransfer}=await import(pathToFileURL(join(op,'transfer-cli.mjs')))
  const password=token()
  const proc=spawnSync(process.execPath,[join(op,'owner-hash.mjs')],{
    encoding:'utf8',env:{...process.env,SHOP_OWNER_PASSWORD:password}})
  assert.equal(proc.status,0)
  assert.ok(verifyPassword(password,proc.stdout))
  const s=await lab()
  t.after(()=>s.close())
  const input=await s.prepare(3)
  await s.tick()
  const web=s.client()
  await web.call('session.get')
  const id=(await web.call('order.create',input)).order.id
  const key=token(),env={SHOP_ARCHIVE_KEY:key,SHOP_ARCHIVE_FILE:join(dir,'checkout.shop14')}
  const seen=[]
  const transport=async(url,req)=>{
    assert.equal(url,origin+'/maintenance')
    const r=await s.fetch('/maintenance',req)
    const {action}=JSON.parse(req.body)
    seen.push(action)
    if (!r.ok) throw Error(action+' '+(await r.json()).error.code)
    if (seen.length===1) {
      const replay=await s.fetch('/maintenance',req)
      assert.equal(replay.status,401)
      await replay.text()
    }
    return r
  }
  const cli=command=>runTransfer(command,{...s.env,...env},transport)
  await s.reload({SHOP_MAINTENANCE:'export',SHOP_MAINTENANCE_SECRET:token()})
  assert.equal((await web.send('order.mine')).error.code,'CHANNEL_CLOSED')
  assert.equal((await s.owner.send('order.queue')).error.code,'CHANNEL_CLOSED')
  await cli('export-cloud')
  const bytes=readFileSync(env.SHOP_ARCHIVE_FILE)
  for(const field of [input.contact,s.env.SHOP_OWNER_HASH,s.pass,s.env.SHOP_MAINTENANCE_SECRET,key]) {
    assert.ok(!bytes.includes(field))
  }
  await cli('verify')
  await s.reload({SHOP_INSTANCE:'restore',SHOP_MAINTENANCE:'import',SHOP_MAINTENANCE_SECRET:token()})
  await cli('import-cloud')
  assert.ok(seen.includes('finish'))
  await s.reload({SHOP_MAINTENANCE:'off',SHOP_MAINTENANCE_SECRET:''})
  assert.equal((await s.owner.send('order.queue')).error.code,'UNAUTHORIZED')
  await s.owner.login()
  const [item]=(await s.owner.call('goods.list')).items
  assert.equal(item.stock.reserved,1)
  assert.equal(item.stock.free,2)
  assert.equal((await s.owner.call('order.queue')).orders[0].id,id)
  const restored=s.client()
  assert.equal((await restored.call('session.get')).installId,s.cfg.installId)
  assert.equal((await restored.send('order.create',input)).error.code,'UNAVAILABLE')
  await s.tick()
  assert.equal((await restored.call('order.create',input)).order.status,'new')
})
