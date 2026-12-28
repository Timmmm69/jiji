import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { openShop } from './runtime.mjs'
import * as goods from '../goods/index.mjs'
import * as trade from '../trade/index.mjs'
import * as store from '../store/index.mjs'
import * as telegram from '../telegram/index.mjs'

export const builtinModules=()=>({goods,trade,store,telegram})
export function createShop(options) {
  let key=options.fulfillmentKey??process.env.SHOP_FULFILLMENT_KEY
  const fulfillmentKey=allowCreate=>{
    if (typeof key==='function') return key()
    if (key||options.mode!=='demo') return key
    if (options.file===':memory:') return key=randomBytes(32).toString('hex')
    const path=options.file+'.fulfillment-key'
    if (!existsSync(path)) {
      if (!allowCreate) return
      try { writeFileSync(path,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600}) }
      catch (e) { if (e.code!=='EEXIST') throw e }
    }
    return key=readFileSync(path,'utf8').trim()
  }
  return openShop({...options,fulfillmentKey},()=>new DatabaseSync(options.file),builtinModules)
}
