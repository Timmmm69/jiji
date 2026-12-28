import { receive } from '../lib/runtime.js'

export default async function (payload, ctx) {
  await receive('callback_query', payload, ctx?.update?.update_id)
}
