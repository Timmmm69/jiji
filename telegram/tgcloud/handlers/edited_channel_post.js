import { receive } from '../lib/runtime.js'

export default async function (payload, ctx) {
  await receive('edited_channel_post', payload, ctx?.update?.update_id)
}
