import { eligible } from '../lib/age.js'
import { receive } from '../lib/runtime.js'

export default async function (payload, ctx) {
  if(payload?.data!=='stop'&&!await eligible(payload?.from?.id))return
  await receive('callback_query', payload, ctx?.update?.update_id)
}
