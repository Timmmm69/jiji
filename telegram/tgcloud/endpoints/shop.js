import { mini } from '../lib/runtime.js'

export default async function (input, ctx) {
  return mini(input, ctx?.initData)
}
