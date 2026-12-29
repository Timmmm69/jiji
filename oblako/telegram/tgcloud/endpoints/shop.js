import { age } from '../lib/age.js'
import { mini } from '../lib/runtime.js'

export default async function (input, ctx) {
  return age(input,ctx,mini)
}
