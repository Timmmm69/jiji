import { invalid, iso, positive, reason, string } from './common.mjs'

export function stock(c, variantId) {
  const balance = c.db.prepare(`SELECT physical,reserved,isolated,transit,free
    FROM trade_stock WHERE variantId=?`).get(variantId)
  return balance ? { ...balance } : { physical: 0, reserved: 0, isolated: 0, transit: 0, free: 0 }
}

// All mutations, including compensations, pass the same non-negative balance check.
export function move(c, variantId, type, entityId, delta, note = '', receipt = {}) {
  const before = stock(c, variantId)
  const { physical = 0, reserved = 0, isolated = 0, transit = 0 } = delta
  const next = {
    physical: before.physical + physical, reserved: before.reserved + reserved,
    isolated: before.isolated + isolated, transit: before.transit + transit
  }
  next.free = next.physical - next.reserved - next.isolated
  if (!Object.values(next).every(Number.isSafeInteger)) invalid(c, 'qty', 'overflow')
  if (Object.values(next).some(n => n < 0)) c.fail('OUT_OF_STOCK', { variantId, free: before.free })
  const id = c.id()
  c.db.prepare(`INSERT INTO trade_movements
    (id,variantId,at,actorId,type,entityId,reason,physical,reserved,isolated,transit,receiptId,receiptRow,cost)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, variantId, c.now, c.actor.id, type, entityId,
      note, physical, reserved, isolated, transit, receipt.receiptId ?? null, receipt.row ?? null, receipt.amount ?? null)
  return { id, before, stock: next }
}

export function receive(c, input) {
  const variantId = string(c, input.variantId, 'variantId')
  const receiptId = string(c, input.receiptId, 'receiptId')
  const row = typeof input.row === 'string' ? string(c, input.row, 'row') :
    String(positive(c, input.row, 'row', Number.MAX_SAFE_INTEGER, 0))
  const qty = positive(c, input.qty, 'qty', 100000)
  const amount = positive(c, input.amount, 'amount', Number.MAX_SAFE_INTEGER, 0)
  const product = c.s.goods.get(c, variantId)
  if (!product) c.fail('NOT_FOUND')
  if (c.db.prepare('SELECT 1 FROM trade_movements WHERE receiptId=? AND receiptRow=?').get(receiptId, row))
    c.fail('DUPLICATE')
  const result = move(c, variantId, 'receive', receiptId, { physical: qty }, '', { receiptId, row, amount })
  if (result.before.free === 0 && product.published && product.price > 0)
    c.s.store?.arrive(c, variantId, 'restock', result.id)
  return result.stock
}

function adjust(c, input) {
  const variantId = string(c, input.variantId, 'variantId')
  const type = input.action
  if (type !== 'count' && type !== 'writeoff') invalid(c, 'action')
  const qty = positive(c, input.qty, 'qty', 100000, type === 'count' ? 0 : 1)
  const note = reason(c, input)
  if (!c.s.goods.get(c, variantId)) c.fail('NOT_FOUND')
  const receiptId = input.receiptId == null ? null : string(c, input.receiptId, 'receiptId')
  if (receiptId && !c.db.prepare(`SELECT 1 FROM trade_movements
      WHERE receiptId=? AND variantId=? AND type='receive'`).get(receiptId, variantId)) c.fail('NOT_FOUND')
  const current = stock(c, variantId)
  if (input.expectedStock !== undefined) {
    for (const [field, value] of Object.entries(current)) {
      const expected = positive(c, input.expectedStock?.[field], 'expectedStock', Number.MAX_SAFE_INTEGER, 0)
      if (expected !== value) c.fail('CONFLICT', { variantId, stock: current })
    }
  }
  const previous = current.physical
  const physical = type === 'count' ? qty - previous : -qty
  const result = move(c, variantId, type, c.id(), { physical }, note, { receiptId })
  c.audit('stock.' + type, variantId, { from: previous, to: result.stock.physical, delta: physical })
  return { stock: result.stock }
}

function history(c, input) {
  const id = string(c, input.variantId, 'variantId')
  if (!c.s.goods.get(c, id)) c.fail('NOT_FOUND')
  const rows = c.db.prepare(`SELECT at,type,entityId,actorId,reason,physical,reserved,isolated,transit
    FROM trade_movements WHERE variantId=? ORDER BY seq DESC`).all(id)
  return { items: rows.map(({ at, physical, reserved, isolated, transit, ...info }) =>
    ({ ...info, at: iso(at), delta: { physical, reserved, isolated, transit } })) }
}

export const ledgerActions = {
  'stock.adjust': { access: 'stock', write: true, run: adjust },
  'stock.history': { access: 'stock', run: history }
}
