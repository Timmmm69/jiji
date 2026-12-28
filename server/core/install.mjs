import { DatabaseSync } from 'node:sqlite'
import { existsSync,mkdirSync,realpathSync } from 'node:fs'
import { resolve,join,relative,isAbsolute,sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { builtinModules,createShop } from './index.mjs'
import { inspectStore } from './integrity.mjs'
import { transaction } from './db.mjs'
import { configuredKey } from './fulfillment.mjs'

const root=fileURLToPath(new URL('../../',import.meta.url))
export function directory(mode,env=process.env) {
  if (env.SHOP_DATA_DIR) return resolve(env.SHOP_DATA_DIR)
  if (mode) return join(root,'.data',mode)
  const matches=['demo','closed'].map(m=>directory(m,env)).filter(d=>existsSync(join(d,'shop.sqlite')))
  if (matches.length!==1) throw Error('Укажите SHOP_DATA_DIR или выполните npm run demo для новой установки.')
  return matches[0]
}
export function ensurePrivate(dir) {
  mkdirSync(dir,{recursive:true,mode:0o700})
  const rel=relative(realpathSync(join(root,'public')),realpathSync(dir))
  if (!(rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel))) throw Error('Храните данные вне public.')
}
export const inspectInstall=db=>inspectStore(db,builtinModules())
export function readMode(file) {
  const db=new DatabaseSync(file,{readOnly:true})
  try { return transaction(db,false,()=>inspectInstall(db).mode) }
  finally { db.close() }
}
function pilot(env) {
  const origin=env.SHOP_ORIGIN
  return {market:env.SHOP_MARKET,currency:env.SHOP_CURRENCY,termsVersion:Number(env.SHOP_TERMS_VERSION),
    https:!!(env.SHOP_TLS_KEY&&env.SHOP_TLS_CERT&&origin?.startsWith('https://')&&
      URL.canParse(origin)&&new URL(origin).origin===origin),
    telegram:env.SHOP_TG_BRIDGE==='1',categories:env.SHOP_TG_CATEGORIES?.split(',')??[]}
}
export function openInstall(dir,{mode,ownerPassword,env=process.env}={}) {
  ensurePrivate(dir)
  const file=join(dir,'shop.sqlite')
  if (existsSync(file)) {
    const saved=readMode(file)
    if (mode&&mode!==saved) throw Error('Другой режим установки. Выберите отдельный каталог данных.')
    mode=saved
  } else if (!mode||!ownerPassword) throw Error('Для новой установки нужны режим и пароль владельца.')
  return createShop({file,mode,ownerPassword,fulfillmentKey:configuredKey(env)??'',
    pilot:mode==='pilot'?pilot(env):undefined})
}
