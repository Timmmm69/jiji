import { receive } from '../lib/runtime.js'

export default async function (payload, ctx) {
  await receive('my_chat_member', payload, ctx?.update?.update_id)
}
