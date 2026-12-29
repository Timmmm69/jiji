import {tables,verifyStore} from '../cloud/transfer-data.mjs'
import {digest} from '../server/core/db.mjs'
import {sealPrivate} from '../server/core/fulfillment.mjs'
export const origin='https://oblako-shop-mg.moydodyrka-narhoz.workers.dev'
export const installId='f8d85322-b149-4850-99f6-4bda1c9180ad', botId='9258878039'
export const names=tables.filter(t=>!['cloud_steps','telegram_nonce'].includes(t.name))
export function snapshot(db){
 const install=db.prepare('SELECT * FROM core_install').get()
 const policy=JSON.parse(install.policy)
 const config=db.prepare('SELECT version,config FROM core_versions ORDER BY version DESC LIMIT 1').get()
 if(install.id!==installId||install.mode!=='pilot'||install.seeded||policy.market!=='MG'||policy.currency!=='MGA'||
    policy.categories.join()!=='liquid'||config.version!==policy.termsVersion||
    db.prepare('SELECT * FROM telegram_delivery').get()?.bot_id!==botId)throw Error('Source identity')
 if(db.prepare("SELECT 1 FROM telegram_outbox WHERE state IN ('claimed','sending')").get())throw Error('Pending delivery')
 const migrations=db.prepare('SELECT name,version,digest FROM core_migrations ORDER BY name,version').all()
 const records={}
 for(const {name,cols} of names){
   const order=name==='core_results'?'actorId,channel,key':'rowid'
   records[name]=db.prepare('SELECT '+cols.join(',')+' FROM '+name+' ORDER BY '+order).all().map(r=>cols.map(c=>r[c]))
 }
 return {installId,botId,policy,migrations:digest(JSON.stringify(migrations)),termsDigest:digest(config.config),records}
}
export function restore(shop,data,env){
 const {db}=shop
 const hash=digest(JSON.stringify(data))
 if(hash!==env.IMPORT_HASH||data.botId!==botId||data.installId!==installId||data.termsDigest!==env.SHOP_TERMS_DIGEST)throw Error('Wrong archive')
 db.transactionSync(()=>{
  if(db.prepare('select 1 from mg_ready').get()||db.prepare('select 1 from goods_variants').get()||
   db.prepare('select 1 from trade_orders').get()||db.prepare('select max(version) v from core_versions').get().v!==1)throw Error('Already provisioned')
  for(const name of ['core_users','core_settings','core_versions','telegram_delivery'])db.exec('DELETE FROM '+name)
  for(const {name,insert} of names)for(const row of data.records[name])db.prepare(insert).run(...row)
  if(digest(JSON.stringify(snapshot(db)))!==hash)throw Error('Roundtrip failed')
  const marker=sealPrivate(env.SHOP_FULFILLMENT_KEY,installId,'transfer:mg',true)
  verifyStore(shop,{...data,id:'mg',version:data.policy.termsVersion,recipientCheck:marker})
  db.prepare('INSERT INTO mg_ready VALUES(1,?)').run(hash)
 })
 return {hash,variants:data.records.goods_variants.length,orders:data.records.trade_orders.length}
}
