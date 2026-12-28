import * as goods from '../server/goods/catalog.mjs'
import * as trade from '../server/trade/index.mjs'
import * as store from '../server/store/index.mjs'
import { actions, services, schema, migrations } from '../server/telegram/index.mjs'

// Do not link the demo seeder, local Telegram transport or Node delivery pump.
export function cloudModules() {
  return {goods,trade,store,telegram:{actions,services,schema,migrations}}
}
