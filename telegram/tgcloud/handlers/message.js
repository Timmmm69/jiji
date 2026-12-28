import { receive } from '../lib/runtime.js'

export default async function (payload, ctx) {
  await receive('message', payload, ctx?.update?.update_id)
}
