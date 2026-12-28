import { DatabaseSync } from 'node:sqlite'
import { openShop } from './runtime.mjs'
import * as goods from '../goods/index.mjs'
import * as trade from '../trade/index.mjs'
import * as store from '../store/index.mjs'
import * as telegram from '../telegram/index.mjs'

export const builtinModules=()=>({goods,trade,store,telegram})
export function createShop(options) {
  return openShop(options,()=>new DatabaseSync(options.file),builtinModules)
}
