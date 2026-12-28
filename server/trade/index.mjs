import { stock, receive, ledgerActions } from './ledger.mjs'
import { orderActions } from './orders.mjs'
import { counterActions } from './counter.mjs'
import { own, eventCurrent, sales, readActions } from './read.mjs'
export { migrations } from './delivery.mjs'
export { schema } from './schema.mjs'
export { texts } from './texts.mjs'

export const services = { stock, receive, own, eventCurrent, sales }
export const actions = { ...ledgerActions, ...readActions, ...orderActions, ...counterActions }
