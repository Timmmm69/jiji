// The local installation supplies the offers and artwork. No inventory or
// supplier filenames are part of the web client.
export function coverId(v) {
  return [v.variantCover,v.seriesCover].find(id=>typeof id==='string' && /^[1-7]$/.test(id))
}

export function localCover(v,x,category) {
  const id=coverId(v)
  if (id) return `<img class="st-cover" src="/local-covers/${id}.png" alt="" decoding="async" width="1254" height="1254">`
  // Accessories have specifications, not reference photographs. Present
  // the defining attribute instead of fabricating packaging.
  const {resistance,color,mark}=v.attrs
  const brand=v.brand && !v.title.toLowerCase().includes(v.brand.toLowerCase()) ? v.brand : null
  const value=brand || (resistance ? measurement(resistance,{unit:'Ом'}) : color || mark || v.label)
  return `<span class="st-cover st-specimen" aria-hidden="true"><span>${x(category?.title || v.brand)}</span><b>${x(value)}</b></span>`
}

export function measurement(value,field) {
  const size=/^(\d+(?:[.,]\d+)?)\s*(ML|MG)$/i.exec(value)
  if (size) return size[1].replace('.',',')+'\u00a0'+(size[2].toLowerCase()==='ml'?'мл':'мг')
  return field?.unit && /^\d+([.,]\d+)?$/.test(value) ? value+' '+field.unit : value
}

export function variantName(v) {
  return v.attrs.resistance ? 'Сопротивление' : v.attrs.color ? 'Цвет' : v.attrs.flavor ? 'Вкус' : 'Вариант'
}

export function specs(v,category,x) {
  const values=(category?.fields || []).filter(f=>!['flavor','color','resistance'].includes(f.id) && v.attrs[f.id])
    .map(f=>measurement(v.attrs[f.id],f)).filter(value=>!v.title.toLowerCase().includes(value.toLowerCase()))
    .map(value=>value.startsWith(v.title+', ')?value.slice(v.title.length+2):value)
  return values.length ? `<span class="st-specs">${values.map(value=>`<span>${x(value)}</span>`).join('')}</span>` : ''
}

function plural(n,one,few,many) {
  const last=n%10
  const word=n%100>=11 && n%100<=14 ? many : last===1 ? one : last>=2 && last<=4 ? few : many
  return n+' '+word
}

export function variantCount(v,n) {
  if (v.attrs.flavor) return plural(n,'вкус','вкуса','вкусов')
  if (v.attrs.color) return plural(n,'цвет','цвета','цветов')
  return plural(n,'вариант','варианта','вариантов')
}

// The complete, unfiltered shelf follows the order of the supplied covers.
// Leave paginated responses, ranked matches, and explicit sorts untouched.
export function shelf({items,total},query,parts) {
  if (items.length!==total || (query.sort && query.sort!=='relevance') || parts.some(p=>p.key!=='categoryId')) return items
  const position=i=>Number(coverId(i.variant)) || Infinity
  return [...items].sort((a,b)=>position(a)-position(b))
}

export function liquidSummary(data,parts) {
  if (data.total!==data.items.length || parts.some(p=>p.key!=='categoryId')) return ''
  const rows=data.items.filter(i=>i.variant.categoryId==='liquid')
  if (!rows.length || rows.some(i=>i.variantCount!==i.variants?.length)) return ''
  const available=rows.flatMap(i=>i.variants).filter(v=>v.free>0)
  const bottles=available.reduce((sum,v)=>sum+v.free,0)
  const counts=[plural(rows.length,'серия','серии','серий'),plural(available.length,'вкус','вкуса','вкусов'),plural(bottles,'флакон','флакона','флаконов')]
  return `<div class="st-inventory"><b>Жидкости</b><span>${counts.join(' · ')}</span></div>`
}
