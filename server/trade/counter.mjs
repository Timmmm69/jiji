import { invalid, iso, positive, query, reason, string } from './common.mjs'
import { move } from './ledger.mjs'
import { quote } from './pricing.mjs'

export function sell(c, { lines, total }, order = null) {
  const saleId = c.id()
  c.db.prepare('INSERT INTO trade_sales(id,orderId,at,actorId,total) VALUES(?,?,?,?,?)')
    .run(saleId, order?.id ?? null, c.now, c.actor.id, total)
  const insert = c.db.prepare('INSERT INTO trade_sale_lines(saleId,variantId,title,qty,price) VALUES(?,?,?,?,?)')
  for (const { variantId, title, qty, price } of lines) {
    insert.run(saleId, variantId, title, qty, price)
    const delta = order?.status === 'transit' ? { transit: -qty }
      : { physical: -qty, reserved: order ? -qty : 0 }
    move(c, variantId, order ? 'complete' : 'sell', saleId, delta)
  }
  c.audit('stock.sell', saleId, { count: lines.length, total })
  return { saleId, total }
}

const saleLines = `SELECT l.variantId,l.title,l.qty,l.price,
  coalesce((SELECT sum(qty) FROM trade_returns r
    WHERE r.saleId=l.saleId AND r.variantId=l.variantId),0) returned
  FROM trade_sale_lines l WHERE l.saleId=?`

function list(c, input) {
  const q = query(c, input)
  const linesFor = c.db.prepare(saleLines + ' ORDER BY l.rowid')
  const rows = c.db.prepare('SELECT id,seq,at,total FROM trade_sales ORDER BY seq DESC').all()
  const sales = []
  for (const { id, seq, at, total } of rows) {
    const lines = linesFor.all(id).map(line => ({ ...line }))
    const number = String(seq).padStart(4, '0')
    if (!q || number.includes(q) || id.toLowerCase().includes(q) ||
        lines.some(line => line.title.toLowerCase().includes(q))) {
      sales.push({ id, number, at: iso(at), lines, total })
    }
  }
  return { sales }
}

// Returned goods remain isolated until this particular intake is inspected.
export function isolate(c, { saleId = null, orderId = null, variantId, title, qty }, note) {
  const returnId = c.id()
  c.db.prepare('INSERT INTO trade_returns(id,saleId,orderId,variantId,title,qty,at) VALUES(?,?,?,?,?,?,?)')
    .run(returnId, saleId, orderId, variantId, title, qty, c.now)
  const type = orderId ? 'receiveBack' : 'return'
  const { stock } = move(c, variantId, type, returnId,
    { physical: qty, isolated: qty, transit: orderId ? -qty : 0 }, note)
  c.audit('stock.' + type, returnId, { qty })
  return { returnId, stock }
}

function accept(c, input) {
  const saleId = string(c, input.saleId, 'saleId')
  const variantId = string(c, input.variantId, 'variantId')
  const qty = positive(c, input.qty, 'qty', 100000)
  const note = reason(c, input)
  const line = c.db.prepare(saleLines + ' AND l.variantId=?').get(saleId, variantId)
  if (!line) c.fail('NOT_FOUND')
  // A pending customer claim owns the intake. The counter must not receive
  // the same item independently and strand an approved claim.
  if (c.db.prepare(`SELECT 1 FROM trade_sales s JOIN trade_fulfillment f ON f.orderId=s.orderId
    WHERE s.id=? AND json_extract(f.data,'$.claim.variantId')=?
      AND json_extract(f.data,'$.claim.stage') IN ('requested','approved','received')`)
    .get(saleId,variantId)) c.fail('INVALID_STATE')
  if (input.expectedReturned !== undefined &&
      positive(c, input.expectedReturned, 'expectedReturned', 100000, 0) !== line.returned)
    c.fail('CONFLICT', { variantId, returned: line.returned })
  if (qty > line.qty - line.returned) invalid(c, 'qty', 'exceedsSale')
  return isolate(c, { saleId, variantId, title: line.title, qty }, note)
}

function pending(c) {
  const items = c.db.prepare(`SELECT r.id returnId,r.variantId,r.title,r.qty,coalesce(r.orderId,s.orderId) orderId
    FROM trade_returns r LEFT JOIN trade_sales s ON s.id=r.saleId
    WHERE r.decision IS NULL ORDER BY r.at,r.rowid`).all()
    .map(({orderId,...item}) => orderId?{...item,orderId}:item)
  return { items }
}

function inspect(c, input) {
  const returnId = string(c, input.returnId, 'returnId')
  const type = input.action
  if (!['release', 'discard'].includes(type)) invalid(c, 'action')
  const note = reason(c, input)
  const row = c.db.prepare('SELECT variantId,qty FROM trade_returns WHERE id=?').get(returnId)
  if (!row) c.fail('NOT_FOUND')
  if (!c.db.prepare('UPDATE trade_returns SET decision=? WHERE id=? AND decision IS NULL')
      .run(type, returnId).changes) c.fail('INVALID_STATE')
  const { stock } = move(c, row.variantId, type, returnId,
    { isolated: -row.qty, physical: type === 'discard' ? -row.qty : 0 }, note)
  c.audit('stock.' + type, returnId, { qty: row.qty })
  return { stock }
}

// A missing reply may mean a committed sale. Atomically close a still-unused
// key, so a delayed request cannot become a second sale after reconciliation.
function recoverSale(c) {
  const result = c.recoverResult(true)
  if (!result) return { sale: null }
  if (typeof result.saleId !== 'string') c.fail('KEY_REUSED')
  const row = c.db.prepare('SELECT seq,total FROM trade_sales WHERE id=? AND actorId=? AND orderId IS NULL')
    .get(result.saleId, c.actor.id)
  if (!row) c.fail('NOT_FOUND')
  const lines = c.db.prepare(saleLines + ' ORDER BY l.rowid').all(result.saleId)
  return { sale: { saleId: result.saleId, number: String(row.seq).padStart(4, '0'), total: row.total, lines } }
}

export const counterActions = {
  'stock.recover': { access: 'sell', write: true, cache: false, run: recoverSale },
  'stock.sell': { access: 'sell', write: true, run: (c, p) => sell(c, quote(c, p.lines, { counter: true })) },
  'stock.sales': { access: 'sell', run: list },
  'stock.return': { access: 'sell', write: true, run: accept },
  'stock.pending': { access: 'stock', run: pending },
  'stock.inspect': { access: 'stock', write: true, run: inspect }
}
