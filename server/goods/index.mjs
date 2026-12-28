import { services as catalog } from './catalog.mjs'
import { seed } from './demo.mjs'

export { schema, migrations, actions } from './catalog.mjs'
export const services = {...catalog,seed}
