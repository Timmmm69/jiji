import { invalid, label, positive, string } from './common.mjs'
import { stock } from './ledger.mjs'

// An amendment is a complete replacement set. Already reserved units belong to
// this order. Reducing a line keeps its snapshot. Additional units require a
// current offer, either still matching that snapshot or explicitly accepted.
export function quote(c, requested, { previous = [], counter = false } = {}) {
  if (!Array.isArray(requested) || !requested.length || requested.length > 50)
    invalid(c, 'lines', 'length')
  const old = new Map(previous.map(line => [line.variantId, line]))
  const seen = new Set()
  const lines = []
  const differences = []
  let total = 0
  let changed = false
  for (const input of requested) {
    const variantId = string(c, input?.variantId, 'variantId')
    if (seen.has(variantId)) invalid(c, 'variantId', 'duplicate')
    seen.add(variantId)
    const qty = positive(c, input.qty, 'qty', 100000)
    const stored = old.get(variantId)
    const product = c.s.goods.get(c, variantId)
    if (!product || (!counter && !c.visible(product))) c.fail('NOT_FOUND')
    const retained = stored && qty <= stored.qty
    const price = retained ? stored.price : product.price
    const free = stock(c, variantId).free + (stored?.qty ?? 0)
    if (!stored || input.price !== undefined) positive(c, input.price, 'price')
    if (!stored || input.version !== undefined) positive(c, input.version, 'version')
    const priceChanged = !price || (input.price ?? stored?.price) !== price
    const versionChanged = !retained && (input.version ?? stored?.version) !== product.version
    if (priceChanged || versionChanged || qty > free) {
      changed ||= priceChanged || versionChanged
      differences.push({ variantId, price, version: product.version, free })
      continue
    }
    total = positive(c, total + qty * price, 'total')
    lines.push(retained ? { ...stored, qty } : {
      variantId, qty, price, title: label(product), version: product.version, attrs: product.attrs
    })
  }
  if (differences.length) c.fail(changed ? 'OFFER_CHANGED' : 'OUT_OF_STOCK', { lines: differences })
  return { lines, total }
}
