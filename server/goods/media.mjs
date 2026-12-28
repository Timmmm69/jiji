import { clean, current, invalid } from './products.mjs'

export const mediaSchema = `
CREATE TABLE goods_gallery (
  entity TEXT PRIMARY KEY, body TEXT NOT NULL CHECK(json_valid(body)), thumb TEXT NOT NULL,
  count INTEGER NOT NULL CHECK(count BETWEEN 1 AND 6)
) STRICT;
CREATE TABLE goods_details (
  variantId TEXT PRIMARY KEY REFERENCES goods_variants(id),
  publishedAt INTEGER, note TEXT NOT NULL DEFAULT '', extras TEXT NOT NULL DEFAULT '[]'
) STRICT;
`

export function gallery(c, { id, scope }) {
  if (!['series','variant'].includes(scope) || typeof id!=='string') invalid(c,'scope')
  const row = c.db.prepare('SELECT seriesId FROM goods_variants WHERE id=?').get(id)
  if(!row) c.fail('NOT_FOUND')
  const entity=scope+':'+(scope==='series'?row.seriesId:id)
  return { frames: JSON.parse(c.db.prepare('SELECT body FROM goods_gallery WHERE entity=?').get(entity)?.body || '[]') }
}

function photo(c,value,limit) {
  if(typeof value!=='string'||value.length>limit||!/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value)) invalid(c,'image')
  const data=Buffer.from(value.slice(23),'base64')
  if(data.length<60||data.at(-2)!==255||data.at(-1)!==217) invalid(c,'image')
  return value
}

export function changeMedia(c,{id,version,scope,frames,note,extras}) {
  if(c.mode==='local'||c.mode==='closed') c.fail('CHANNEL_CLOSED')
  const item=current(c,id,version)
  if(item.kind!=='safe'||(c.cloud&&!c.cloud.categories.includes(item.categoryId))) c.fail('CHANNEL_CLOSED')
  if(!['series','variant'].includes(scope)||!Array.isArray(frames)||frames.length>6) invalid(c,'gallery')
  const entity=scope+':'+(scope==='series'?item.seriesId:id)
  const rows=frames.map(frame=>({image:photo(c,frame?.image,120000),thumb:photo(c,frame?.thumb,4500)}))
  const body=JSON.stringify(rows)
  if(body.length>430000) invalid(c,'gallery','size')
  if(rows.length) c.db.prepare(`INSERT INTO goods_gallery VALUES(?,?,?,?) ON CONFLICT(entity)
    DO UPDATE SET body=excluded.body,thumb=excluded.thumb,count=excluded.count`).run(entity,body,rows[0].thumb,rows.length)
  else c.db.prepare('DELETE FROM goods_gallery WHERE entity=?').run(entity)
  if(scope==='variant') {
    if(!Array.isArray(extras)||extras.length>8||extras.some(v=>typeof v!=='string'||v===id||
        !c.db.prepare("SELECT 1 FROM goods_variants v JOIN goods_series s ON s.id=v.seriesId WHERE v.id=? AND s.kind='safe'").get(v))) invalid(c,'extras')
    c.db.prepare(`INSERT INTO goods_details(variantId,note,extras) VALUES(?,?,?)
      ON CONFLICT(variantId) DO UPDATE SET note=excluded.note,extras=excluded.extras`)
      .run(id,clean(c,note??'','note',400,true),JSON.stringify([...new Set(extras)]))
    c.db.prepare('UPDATE goods_variants SET version=version+1 WHERE id=?').run(id)
  } else c.db.prepare('UPDATE goods_variants SET version=version+1 WHERE seriesId=?').run(item.seriesId)
  c.audit('goods.gallery',id,{version:version+1,count:rows.length,kind:scope})
  return {version:version+1}
}
