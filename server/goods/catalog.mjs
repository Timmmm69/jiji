import * as products from './products.mjs'
import * as receipts from './receipts.mjs'
import * as channel from './channel.mjs'
import { mediaSchema, gallery, changeMedia } from './media.mjs'

export const schema = products.schema
export const migrations = [receipts.schema,channel.schema,receipts.aliasSchema,mediaSchema]
export const actions = {...products.actions,...receipts.actions,...channel.actions,
  'goods.gallery':{access:'content',run:gallery},
  'goods.changeMedia':{access:'content',write:true,run:changeMedia}
}
export const services = {
  get:products.get, all:products.all,
  ingest:channel.ingest, source:channel.source,
  hasVisible(c) {
    const ids=c.config.categories.filter(cat=>cat.active && cat.kind==='safe' && c.allowedCategories.includes(cat.id))
    return ids.some(cat=>!!c.db.prepare(`SELECT 1 FROM goods_series s JOIN goods_variants v ON v.seriesId=s.id
      WHERE s.kind='safe' AND s.categoryId=? AND v.published=1 AND v.price>0 AND v.price<=9007199254740991 LIMIT 1`).get(cat.id))
  },
  channelSafe(c) {
    const allowed = new Set(c.config.categories.filter(x=>x.kind==='safe').map(x=>x.id))
    const permitted = c.allowedCategories??['paper','tools']
    if (c.mode==='closed' || !receipts.invoicesSafe(c) || !channel.sourcesSafe(c)) return false
    if (c.cloud) {
      if (c.db.prepare("SELECT 1 FROM goods_series WHERE kind!='safe' OR categoryId NOT IN ('paper','tools') LIMIT 1").get()) return false
      return ['paper','tools'].every(id=>(allowed.has(id) && permitted.includes(id)) ||
        !c.db.prepare('SELECT 1 FROM goods_series WHERE categoryId=? LIMIT 1').get(id))
    }
    return c.db.prepare('SELECT DISTINCT kind,categoryId FROM goods_series').all()
        .every(r=>r.kind==='safe' && allowed.has(r.categoryId) && permitted.includes(r.categoryId))
  }
}
