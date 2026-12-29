import { prompt } from '../lib/age.js'
import { receive } from '../lib/runtime.js'
import { staffCommand } from '../lib/staff.js'

export default async function (payload, ctx) {
  if(await staffCommand(payload,ctx?.update?.update_id))return
  if(!await prompt(payload))return
  await receive('message', payload, ctx?.update?.update_id)
}
