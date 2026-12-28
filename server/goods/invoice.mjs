import { SaxesParser } from 'saxes'

const xmlDecoder = new TextDecoder('utf-8', { fatal: true })
const clean = value => value.replace(/\s+/gu, ' ').trim()

export class InvoiceError extends Error {
  constructor(reason, row, field) {
    super(reason)
    this.reason = reason
    if (row) this.row = row
    if (field) this.field = field
  }
}

export function reject(reason, row, field) {
  throw new InvoiceError(reason, row, field)
}

function xml(raw, budget, { open, close, text } = {}) {
  const parser = new SaxesParser({ xmlns: true, position: false })
  const stack = []
  let attributes = 0, formula = ''
  parser.on('error', () => reject('xml'))
  parser.on('doctype', () => reject('unsafe'))
  parser.on('processinginstruction', () => reject('unsafe'))
  parser.on('attribute', () => { if (++attributes > 128) reject('limit') })
  parser.on('opentag', ({ local, attributes: attrs }) => {
    attributes = 0
    if (stack.length >= 64 || ++budget.nodes > 300000) reject('limit')
    if (local === 'row' && ++budget.rows > 5000) reject('limit')
    if (local === 'c' && ++budget.cells > 60000) reject('limit')
    if (local === 'sheet' && ++budget.sheets > 8) reject('limit')
    if (['externalReference', 'externalLink', 'oleObject', 'hyperlink', 'ddeLink'].includes(local)) reject('unsafe')
    if (local === 'Relationship') {
      const target = attrs.Target?.value
      if (!target || (attrs.TargetMode && attrs.TargetMode.value !== 'Internal') ||
          /[:\\]|^\s*\/\//.test(target) || /externalLink|hyperlink|oleObject|vbaProject|macrosheet/i.test(attrs.Type?.value)) reject('unsafe')
    }
    if (/macroEnabled|vbaProject|macroSheet|oleObject/i.test(attrs.ContentType?.value)) reject('unsafe')
    open?.(local, attrs, stack.at(-1))
    stack.push(local)
  })
  parser.on('closetag', () => {
    const tag = stack.pop()
    if (tag === 'f') {
      // Ссылка может быть непосредственно в формуле без записи в .rels.
      if (/(?:HYPERLINK|WEBSERVICE|RTD)\s*\(|:\/{2}|\\\\/iu.test(formula) ||
          (formula.includes('!') && (formula.includes('[') || formula.includes('|')))) reject('unsafe')
      formula = ''
    }
    close?.(tag, stack.at(-1))
  })
  function value(part) {
    if (stack.at(-1) === 'f') {
      formula += part
      if (formula.length > 8192) reject('limit')
    } else text?.(part, stack.at(-1), stack.at(-2))
  }
  parser.on('text', value)
  parser.on('cdata', value)
  let source
  try { source = xmlDecoder.decode(raw) } catch { reject('xml') }
  parser.write(source).close()
}

function worksheet(files, budget) {
  const workbook = files.get('xl/workbook.xml')
  const rels = files.get('xl/_rels/workbook.xml.rels')
  if (!workbook || !rels || !files.has('[Content_Types].xml')) reject('file')
  let id, path
  xml(workbook(), budget, { open(tag, attrs, parent) {
    if (tag !== 'sheet' || parent !== 'sheets' || clean(attrs.name?.value || '').toLowerCase() !== 'накладная') return
    if (id || (attrs.state && attrs.state.value !== 'visible')) reject('sheet')
    id = Object.values(attrs).find(attr => attr.local === 'id')?.value
    if (!id) reject('sheet')
  } })
  if (!id) reject('sheet')
  xml(rels(), budget, { open(tag, attrs) {
    if (tag !== 'Relationship' || attrs.Id?.value !== id) return
    if (path || !attrs.Type?.value.endsWith('/worksheet')) reject('sheet')
    const target = attrs.Target.value
    path = target.startsWith('/') ? target.slice(1) : 'xl/' + target
    if (!/^xl\/worksheets\/[\w.-]+\.xml$/.test(path) || !files.has(path)) reject('sheet')
  } })
  if (!path) reject('sheet')
  return path
}

function sharedStrings(raw, budget) {
  const strings = []
  let item
  xml(raw, budget, {
    open(tag, _, parent) {
      if (tag !== 'si') return
      if (parent !== 'sst') reject('xml')
      if (strings.length >= 60000) reject('limit')
      item = ''
    },
    text(part, tag, parent) {
      if (item !== undefined && tag === 't' && (parent === 'si' || parent === 'r')) {
        item += part
        if (item.length > 4096) reject('limit')
      }
    },
    close(tag) {
      if (tag === 'si') {
        strings.push(item)
        item = undefined
      }
    }
  })
  return strings
}

const aliases = {
  title: ['наименование и характеристики', 'наименование', 'название', 'товар', 'наименование товара'],
  docQty: ['кол-во', 'количество', 'кол-во шт', 'кол.'],
  unit: ['ед.', 'ед', 'ед. изм.', 'ед.изм.', 'ед. изм', 'единица', 'единица измерения'],
  unitCost: ['цена', 'цена за ед.', 'цена за единицу', 'закупочная цена'],
  lineTotal: ['сумма', 'сумма строки', 'стоимость', 'сумма по строке']
}
const fields = Object.keys(aliases)
const supported = cell => ['s', 'inlineStr', 'str', 'n'].includes(cell.type)

function headers(row, cells) {
  const found = {}, repeated = new Set()
  for (const [column, cell] of cells) {
    const label = cell.value.toLowerCase()
    const field = fields.find(key => aliases[key].includes(label))
    if (!field) continue
    if (found[field]) repeated.add(field)
    found[field] = { column, label, formula: cell.formula }
  }
  if (!fields.every(field => found[field])) return null
  if (repeated.size) reject('headers', row, [...repeated][0])
  for (const field of fields) if (found[field].formula) reject('formula', row, field)
  return found
}

// Десятичный текст → целые без промежуточной двоичной дроби и округления.
function number(value, row, field) {
  const parts = /^(\d{1,16}|\d{1,3}(?: \d{3}){1,5})(?:[.,](\d{1,2})0*)?$/.exec(value)
  if (!parts) reject('value', row, field)
  const whole = parts[1].replaceAll(' ', '')
  const fraction = (parts[2] || '').padEnd(2, '0')
  const qty = field === 'docQty'
  const result = Number(qty ? whole : whole + fraction)
  if (!Number.isSafeInteger(result) || result <= 0 || (qty && (fraction !== '00' || result > 100000))) reject('value', row, field)
  return result
}

function invoiceRows() {
  const rows = []
  let columns, profile, ended = false, quantity = 0, amount = 0
  function add(row, cells) {
    if (!columns) {
      if (row > 100) reject('headers')
      columns = headers(row, cells)
      if (columns) profile = [row, ...fields.map(f => columns[f].column + '=' + columns[f].label)].join('|')
      return
    }
    // A second table can sit completely outside the first table's columns.
    if (headers(row, cells)) reject('headers', row)
    const get = field => cells.get(columns[field].column)
    if (!fields.some(f => get(f)?.value || get(f)?.formula)) return
    if (ended) reject('headers', row)
    const title = get('title')
    const total = /^(?:итого(?: по видимым строкам)?|всего)\s*:?$/iu
    if (!title?.formula && !get('unit')?.value && !get('unitCost')?.value && !get('unit')?.formula && !get('unitCost')?.formula &&
        (total.test(title?.value) || (!title?.value && [...cells.values()].some(c => total.test(c.value))))) {
      for (const [key, expected] of [['docQty', quantity], ['lineTotal', amount]]) {
        const cell = get(key)
        if (!cell?.value || cell.formula) continue
        if (!supported(cell)) reject('value', row, key)
        if (number(cell.value, row, key) !== expected) reject('amount', row, key)
      }
      ended = true
      return
    }
    if (rows.length >= 500) reject('limit', row)
    const entry = { row }
    for (const field of fields) {
      const cell = get(field)
      if (cell?.formula) reject('formula', row, field)
      if (!cell?.value) reject('missing', row, field)
      if (!supported(cell)) reject('value', row, field)
      if (field === 'title' || field === 'unit') {
        if (cell.value.length > (field === 'unit' ? 32 : 512)) reject('limit', row, field)
        if (cell.value.startsWith('=')) reject('formula', row, field)
        entry[field] = cell.value
      } else entry[field] = number(cell.value, row, field)
    }
    amount += entry.lineTotal
    quantity += entry.docQty
    if (entry.docQty * entry.unitCost !== entry.lineTotal || !Number.isSafeInteger(amount)) reject('amount', row, 'lineTotal')
    rows.push(entry)
  }
  function result() {
    if (!columns) reject('headers')
    if (!rows.length) reject('empty')
    return { rows, profile }
  }
  return { add, result }
}

function readSheet(raw, strings, budget) {
  const invoice = invoiceRows()
  let row = 0, cells, cell, column
  xml(raw, budget, {
    open(tag, attrs, parent) {
      if (tag === 'row') {
        if (parent !== 'sheetData' || cells || !/^[1-9]\d{0,6}$/.test(attrs.r?.value) || +attrs.r.value <= row) reject('xml')
        row = +attrs.r.value
        cells = new Map()
      } else if (tag === 'c') {
        const address = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(attrs.r?.value)
        if (parent !== 'row' || !cells || !address || +address[2] !== row || cells.has(address[1])) reject('xml')
        if (cells.size >= 256) reject('limit', row)
        column = address[1]
        cell = { type: attrs.t?.value || 'n', value: '', formula: false }
      } else if (cell && tag === 'f') cell.formula = true
      else if (cell && (tag === 'v' || tag === 'is')) {
        if (cell.content || parent !== 'c' || (tag === 'is') !== (cell.type === 'inlineStr')) reject('xml')
        cell.content = tag
      }
    },
    text(part, tag, parent) {
      if (!cell || !((tag === 'v' && parent === 'c') || (tag === 't' && (parent === 'is' || parent === 'r')))) return
      cell.value += part
      if (cell.value.length > 4096) reject('limit', row)
    },
    close(tag) {
      if (tag === 'c') {
        if (cell.type === 's' && cell.value) {
          if (!/^\d{1,5}$/.test(cell.value) || strings[+cell.value] === undefined) reject('xml')
          cell.value = strings[+cell.value]
        }
        cell.value = clean(cell.value)
        cells.set(column, cell)
        cell = undefined
      } else if (tag === 'row') {
        invoice.add(row, cells)
        cells = undefined
      }
    }
  })
  return invoice.result()
}

export function readInvoice(files) {
  const budget = { nodes: 0, rows: 0, cells: 0, sheets: 0 }
  const path = worksheet(files, budget)
  let strings = []
  for (const [name, read] of files) {
    if (name === path || name === 'xl/workbook.xml' || name === 'xl/_rels/workbook.xml.rels') continue
    if (name === 'xl/sharedStrings.xml') strings = sharedStrings(read(), budget)
    else if (!name.endsWith('/')) xml(read(), budget)
    else if (read().length) reject('unsafe')
  }
  return readSheet(files.get(path)(), strings, budget)
}
