import {norm} from './products.mjs'

export const compact = s => s.replace(/\s+/gu,' ').trim()
const pack = /\[\s*(\d+)\s*шт\.?\s*в\s*упаковке\s*\]/iu
const withoutPack = s => compact(s.replace(pack,''))
const units = s => norm(s).replace(/(\d),(\d)/g,'$1.$2')
  .replace(/(\d)\s*(?:мл|ml)/gu,'$1ml').replace(/(\d)\s*(?:мг|mg)/gu,'$1mg')
  .replace(/(\d)\s*(?:ом|ohm|ω)/gu,'$1ohm').replace(/\s*([()[\]])\s*/gu,'$1')
// NFKC in 1.0.0 stored the number sign as "No" in some supplier aliases.
const unnumber = s => s.replace(/\(\s*(?:(?:№|No)\s*)?\d+[\s.)-]+(?=\p{L}[^()]*\)$)/iu,'(')
export const aliasKey = s => units(unnumber(withoutPack(s)))
const words = s => s && s===s.toUpperCase() && /[А-ЯЁ]/u.test(s)
  ? s.toLowerCase().replace(/^./u,v=>v.toUpperCase()).replace(/\bv(\d+)/gu,'V$1').replace(/ extreme$/u,' Extreme') : s
const present = attrs => Object.fromEntries(Object.entries(attrs).filter(([,v])=>v))
const match = (s,re) => s.match(re)?.[1]?.trim() ?? ''

// The printed category prefix, series, marking and variant are separate. Numbers
// are removed only from the extracted flavor/color, never from the series.
export function describe(original,unit) {
  const title = unnumber(withoutPack(original))
  const factor = Number(original.match(pack)?.[1]??1)
  const option = match(title,/\(([^()]*)\)$/u)
  const label = words(compact(option.replace(/\[.*\]$/u,'')))
  const description = match(option,/\[([^\]]+)\]/u)
  const prefix = compact(title.replace(/\([^()]*\)$/u,''))
  const spec = match(prefix,/\[([^\]]+)\]$/u)
  const head = compact(prefix.replace(/\[[^\]]+\]$/u,''))
  const draft = (categoryId,brand,name,label,attrs,missing=false) => ({
    factor, needsFactor:factor!==1 || !/^(?:шт\.?|штук[аи]?|ед\.?|pcs?)$/iu.test(unit) ||
      /упак|фасов|(?:\d+\s*шт)/iu.test(title),
    product:{categoryId,brand,title:name,label,attrs:present(attrs),description}, missing
  })
  const liquid = head.match(/^(?:премиальная )?жидкость (.+)$/iu)
  if (liquid) {
    const name = words(liquid[1])
    const volume = match(spec,/(\d+(?:[.,]\d+)?\s*(?:ml|мл))/iu)
    const strength = match(spec,/(\d+(?:[.,]\d+)?\s*(?:mg|мг))/iu)
    const mark = compact(spec.replace(volume,'').replace(strength,''))
    return draft('liquid',name.split(' ')[0],name,label,{flavor:label,volume,strength,mark},!label||!volume||!strength)
  }
  const plate = head.match(/^(?:никотиновые )?пластин(?:ки|ы) (.+)$/iu)
  if (plate) return draft('plate',plate[1].split(' ')[0],plate[1],label,{flavor:label,mark:spec},!label)
  const cartridge = head.match(/^картридж (?:с испарителем )?(\S+) (.+)$/iu)
  if (cartridge) {
    const [,,model] = cartridge
    const volume = match(model,/(\d+(?:[.,]\d+)?\s*(?:мл|ml))/iu)
    const resistance = match(model,/(\d+(?:[.,]\d+)?)\s*(?:ом|ohm|Ω)/iu).replace('.',',')
    const compatibility = compact(model.split(/\d+(?:[.,]\d+)?\s*(?:мл|ml)/iu)[0]).replace(/ series$/iu,'')
    const version = match(model,/(?:мл|ml)\s+(.+?)\s+\d+(?:[.,]\d+)?\s*(?:ом|ohm|Ω)/iu)
    return draft('cartridge',cartridge[1],compatibility,resistance+' Ом',
      {compatibility,version,volume,resistance},!compatibility||!resistance||!volume)
  }
  const device = head.match(/^(?:многоразовый испаритель|устройство) (\S+) (.+)$/iu)
  if (device) return draft('device',device[1],device[2].split(',')[0],label,{model:device[2],color:label},!label)
  const stationery = head.match(/^(блокнот|тетрадь|ручка|линер|карандаш) (\S+) (.+)$/iu)
  if (stationery) {
    const book = /блокнот|тетрадь/iu.test(stationery[1])
    const key = book?'format':'size'
    return draft(book?'paper':'tools',stationery[2],stationery[3], [spec,label].filter(Boolean).join(' · '),
      {[key]:spec,color:label},!label || !spec)
  }
  return draft('','',head,label,{},true)
}

const shared = {
  liquid:['volume','strength','mark'],plate:['mark'],cartridge:['compatibility','version','volume'],device:['model']
}
const identity = p => [p.categoryId,units(p.brand),units(p.title)]
export const seriesKey = p => JSON.stringify([...identity(p),...(shared[p.categoryId]??[]).map(k=>units(p.attrs[k]??''))])
const attrKey = p => Object.keys(p.attrs).sort().map(k=>[k,units(p.attrs[k])])
export const optionKey = p => JSON.stringify([attrKey(p),p.attrs.color||p.attrs.flavor||p.attrs.resistance?'':units(p.label)])
export const variantKey = p => JSON.stringify([seriesKey(p),optionKey(p)])
const group = (map,k,p) => {
  if (!map.has(k)) map.set(k,[])
  map.get(k).push(p)
}

export function catalog(products) {
  const byId = new Map(), byVariant = new Map(), bySeries = new Map(), byName = new Map()
  for (const p of products) {
    byId.set(p.id,p)
    group(byVariant,variantKey(p),p)
    group(bySeries,seriesKey(p),p)
    group(byName,units(p.title),p)
  }
  return {byId,byVariant,bySeries,byName}
}

export function suggestions(c,index,product,alias) {
  const known = index.byId.get(alias?.variantId)
  const exact = index.byVariant.get(variantKey(product))??[]
  const peers = index.bySeries.get(seriesKey(product))??[]
  const sameName = (index.byName.get(units(product.title))??[]).filter(x=>x.categoryId===product.categoryId)
  const series = new Set(peers.map(x=>x.seriesId))
  const match = known ?? (exact.length===1 ? exact[0] : null)
  const ambiguous = !match && (exact.length>1 || series.size>1 ||
    sameName.some(x=>units(x.label)===units(product.label) || !product.label))
  const candidates = [...new Set([known,...exact,...peers,...sameName].filter(Boolean))].slice(0,8)
    .map(({id,title,label,attrs,brand,version,seriesId})=>({id,title,label,attrs,brand,version,seriesId,physical:c.s.trade.stock(c,id).physical}))
  return {match,ambiguous,candidates,seriesId:series.size===1 ? peers[0].seriesId : null}
}
