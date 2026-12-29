// Shared by the server, saved searches and suggestions on the current storefront.
const units = { ohm:'ом', ohms:'ом', 'ω':'ом', ml:'мл', mm:'мм', cm:'см', mg:'мг', g:'г' }
const unitPattern = /(?<![\p{L}\d.])(\d+)(?:\.(\d+))?\s*(ом|ohms?|ω|мл|ml|мм|mm|см|cm|мг|mg|г|g)(?![\p{L}\d])/gu

// Trim fractional zeros only on measurements. Model/version numbers stay literal.
function measurement(_, whole, fraction, unit) {
  const digits = fraction?.replace(/0+$/, '')
  return whole + (digits ? '.' + digits : '') + ' ' + (units[unit] || unit)
}

export function normalize(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replaceAll('ё', 'е')
    .replace(/(\d),(?=\d)/g, '$1.')
    .replace(/(?<![\p{L}\d])а(?=[0-9](?![\p{L}\d]))/gu, 'a')
    .replace(unitPattern, measurement)
    .replace(/\s+/gu, ' ').trim()
}

export function withUnit(value, field) {
  const text = normalize(value)
  return field?.unit && /^\d+(?:\.\d+)?$/.test(text) ? normalize(text + ' ' + field.unit) : text
}

function words(text) {
  return text.match(/[\p{L}\d]+(?:\.\d+)*/gu) || []
}

function measuredTerm(values, term) {
  if (!/^\d+\.\d*0$/.test(term)) return false
  const number = term.replace(/\.?0+$/, '')
  return values.some(text => [...text.matchAll(unitPattern)].some(([pair]) => pair.startsWith(number + ' ')))
}

export function rank(offer, query, category) {
  const q = normalize(query)
  if (!q) return 0
  const code=offer.sku || offer.variantCode
  if (code && String(code).toLowerCase() === query.trim().toLowerCase()) return 6
  const label = normalize(offer.label)
  const title = normalize(offer.title)
  const attrs = []
  const aliases = []
  for (const [id, value] of Object.entries(offer.attrs || {})) {
    const field = category?.fields?.find(field => field.id === id)
    attrs.push(withUnit(value, field))
    if (field && value) aliases.push(normalize(field.title), ...(field.aliases || []).map(normalize))
  }
  const values = [label, title, ...attrs, normalize(offer.brand), normalize(category?.title), ...aliases]
  const terms = words(q)
  if (!terms.length) return -1
  const parts = values.flatMap(words)
  // Keep adjacent numbers and units together. A different field cannot supply the unit.
  for (const pair of q.matchAll(/(?<![\p{L}\d.])\d+(?:\.\d+)? (?:ом|мл|мм|см|мг|г)(?![\p{L}\d])/gu)) {
    if (!values.some(text => (' ' + words(text).join(' ') + ' ').includes(' ' + pair[0] + ' '))) return -1
  }
  let inDescription = false
  const model = words(normalize(offer.attrs?.model))
  for (const term of terms) {
    const strict = /\d/.test(term)
    if (parts.some(part => part === term || (!strict && !model.includes(part) && part.startsWith(term)))) continue
    if (strict && measuredTerm(values, term)) continue
    // A technical number in free text is not a specification of the selected variant.
    if (strict || !words(normalize(offer.description)).some(part => part.startsWith(term))) return -1
    inDescription = true
  }
  if (inDescription) return 0
  if (q === label || q === normalize(offer.attrs?.model)) return 5
  if (q === title) return 4
  if (attrs.includes(q)) return 3
  if (terms.every(term => parts.includes(term))) return 2
  return 1
}

// Prices require both an explicit bound and a currency. Keep article numbers,
// measurements, currencies of other shops and model names as search terms.
export function priceQuery(query, currency) {
  if (!query.q) return query
  const next = {...query}
  const text = query.q.replace(/(^|\s)(от|до)\s+(\d{1,13})(?:[.,](\d{1,2}))?\s*(₽|руб\.?|byn|rub|usd|eur|€|\$|[a-z]{3})(?=\s|$)/giu,
    (part,space,bound,whole,cents='',unit) => {
      const code = unit.toUpperCase()
      const requested = ({'₽':'RUB','РУБ':'RUB','РУБ.':'RUB','€':'EUR','$':'USD'})[code] || code
      if (currency ? requested !== currency : !['RUB','BYN','USD','EUR'].includes(requested)) return part
      next[bound.toLowerCase() === 'от' ? 'min' : 'max'] = Number(whole+cents.padEnd(2,'0'))
      return space
    })
  if (text === query.q) return query
  next.q = text.trim().replace(/\s+/g,' ') || undefined
  return next
}
