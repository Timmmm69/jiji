import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ns, sheet, worksheet, title, headers, product, row, workbook } from './workbook.mjs'
import { parseInvoice } from '../../server/goods/xlsx.mjs'

const parse = (...args) => parseInvoice(workbook(...args).toString('base64'))
function fails(reason, ...args) {
  assert.throws(() => parse(...args), { reason })
}

test('Накладная по связи, без вспомогательного листа и реквизитов, контрольная формула пропускается', () => {
  const input = row(1, ['Ненужные сведения']) + row(7, headers) +
    row(8, [...product, { t: 'n', xml: '<f>1-1</f><v>0</v>' }]) +
    row(10, [null, 'Итого', 3, null, null, { t: 'n', xml: '<f>SUM(F8:F8)</f><v>0</v>' }])
  const result = parse(input)
  assert.deepEqual(result, {
    rows: [{ row: 8, title, unit: 'шт', docQty: 3, unitCost: 12150, lineTotal: 36450 }],
    profile: '7|B=наименование и характеристики|C=кол-во|D=ед.|E=цена|F=сумма'
  })
  assert.deepEqual(result, parse())
})

test('Перенос столбцов и заголовков меняет профиль, общий и встроенный текст остаются одной позицией', () => {
  const inline = { t: 'inlineStr', xml: '<is><r><t> Блокнот&#10;</t></r><r><t> А5 </t></r></is>' }
  const shared = { t: 's', xml: '<v>0</v>' }
  const moved = parse(row(6, ['Ед. изм.', 'Сумма', 'Количество', 'Цена', 'Товар']) +
    row(8, [shared, 364.50, '3.0', 121.50, inline]), {
    'xl/sharedStrings.xml': '<sst xmlns="' + ns + '"><si><r><t>ш</t></r><r><t>т</t></r></si></sst>'
  })
  assert.notEqual(moved.profile, parse().profile)
  assert.deepEqual(moved.rows, parse().rows)
})

test('Нет неоднозначного выбора листа, столбцов или неполной строки', () => {
  fails('sheet', undefined, {}, sheet('Другое'))
  fails('sheet', undefined, {}, sheet() + sheet('Накладная', 1))
  fails('headers', row(7, headers.slice(1, -1)))
  fails('headers', row(7, [...headers, 'Количество']))
  fails('empty', row(7, headers))
  for (const [index, field] of ['title', 'docQty', 'unit', 'unitCost', 'lineTotal'].entries()) {
    const data = value => row(7, headers) + row(8, product.with(index + 1, value))
    assert.throws(() => parse(data(null)), { reason: 'missing', row: 8, field })
    assert.throws(() => parse(data({ t: 'str', xml: '<f>1+2</f><v>3</v>' })), { reason: 'formula', row: 8, field })
  }
})

test('Второй блок с другими столбцами и ячейки с противоречивым типом не дают частичный приход', () => {
  const first=row(7,headers)+row(8,product)
  const gap=Array(7).fill(null)
  fails('headers',first+row(12,[...gap,...headers])+row(13,[...gap,...product]))
  for (const bad of [
    {t:'n',xml:'<is><t>3</t></is>'},
    {t:'inlineStr',xml:'<v>3</v>'},
    {t:'n',xml:'<v>3</v><v>3</v>'}
  ]) fails('xml',row(7,headers)+row(8,product.with(2,bad)))
  fails('value',first+row(9,[null,'Итого',{t:'b',xml:'<v>3</v>'},null,null,'364.50']))
})

test('Десятичные значения без округления, проверка цены, суммы строки и общего итога', () => {
  const input = (qty, cost, amount) => row(7, headers) + row(8, [null, title, qty, 'шт', cost, amount])
  for (const qty of [0, '1.5', -1, 100001, '1E5']) fails('value', input(qty, 1, 1))
  for (const cost of ['0.001', '-1', '4 2', 'NaN', '1e20', '90071992547409.92']) fails('value', input(1, cost, 1))
  fails('amount', input(3, '0.1', '0.31'))
  fails('amount', input(1, 5, 5) + row(9, [null, 'Итого', 1, null, null, '5.01']))
  fails('amount', input(1, '90071992547409.91', '90071992547409.91') + row(9, product))
  assert.equal(parse(input(3, '0.10', '0,30')).rows[0].lineTotal, 30)
  assert.equal(parse(input(1, '10 200,00', 10200)).rows[0].unitCost, 1020000)
})

test('Лимиты на вход, распакованный объём, записи, листы, строки и ячейки', () => {
  for (const data of [null, '', 'не base64', Buffer.from('PK').toString('base64')]) {
    assert.throws(() => parseInvoice(data), { reason: 'file' })
  }
  assert.throws(() => parseInvoice(Buffer.alloc(4 * 1024 * 1024 + 1).toString('base64')), { reason: 'limit' })
  const forged = workbook()
  const header = forged.indexOf('PK\u0001\u0002')
  forged.writeUInt32LE(17 * 1024 * 1024, header + 24)
  assert.throws(() => parseInvoice(forged.toString('base64')), { reason: 'limit' })
  fails('limit', undefined, Object.fromEntries(Array.from({ length: 100 }, (_, i) => [i + '.xml', '<a/>'])))
  fails('limit', undefined, {}, sheet() + sheet('Другой', 1).repeat(8))
  fails('limit', undefined, { 'xl/worksheets/sheet1.xml': worksheet('<row/>'.repeat(5001)) })
  fails('limit', undefined, { 'xl/worksheets/sheet1.xml': worksheet('<row>' + '<c/>'.repeat(60001) + '</row>') })
  fails('limit', row(7, headers) + Array.from({ length: 501 }, (_, i) => row(i + 8, product)).join(''))
})

test('XML, DTD, макросы, вложения, ссылки и подмена размеров', () => {
  fails('xml', undefined, { 'xl/styles.xml': '<bad>' })
  fails('xml', row(7, headers) + row(8, product).replace('B8', 'A8'))
  fails('unsafe', undefined, { 'xl/styles.xml': '<!DOCTYPE a [<!ENTITY fake "x">]><a/>' })
  fails('unsafe', undefined, { 'xl/vbaProject.bin': 'x' })
  fails('unsafe', undefined, { '[Content_Types].xml': '<Types><Override ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>' })
  fails('unsafe', undefined, { 'xl/inside.xml': workbook() })
  fails('unsafe', undefined, { 'xl/worksheets/sheet1.xml': worksheet(row(1, [{ t: 'n', xml: '<f>[1]Sheet!J1</f><v>1</v>' }])) })
  fails('unsafe', undefined, { 'xl/worksheets/_rels/sheet1.xml.rels': '<Relationships><Relationship TargetMode="External" Target="outside"/></Relationships>' })
  const zip = workbook()
  const central = zip.indexOf('PK\u0001\u0002')
  zip.writeUInt32LE(1, central + 24)
  assert.throws(() => parseInvoice(zip.toString('base64')), { reason: 'file' })
})

function checkTotals({ rows }) {
  assert.equal(rows.length, 17)
  assert.equal(rows.reduce((n, r) => n + r.docQty, 0), 28)
  assert.equal(rows.reduce((n, r) => n + r.lineTotal, 0), 1020000)
  const stock = r => r.docQty * (r.title.includes('[4шт в упаковке]') ? 4 : 1)
  assert.equal(rows.reduce((n, r) => n + stock(r), 0), 37)
  assert.deepEqual(rows.filter(r => stock(r) > r.docQty).map(r => [r.docQty, stock(r), r.lineTotal / stock(r)]), [[2, 8, 18750], [1, 4, 18750]])
}

test('Синтетическая поставка с контрольными суммами', () => {
  const lines = Array.from({ length: 17 }, (_, i) => {
    const pack = i >= 15
    const quantity = i < 10 || i === 15 ? 2 : 1
    const cost = pack ? 750 : i < 10 ? 300 : i === 14 ? 350 : 400
    const name = 'Блокнот ' + i + (pack ? ' [4шт в упаковке]' : '')
    return row(i + 8, [null, name, quantity, 'шт', cost, cost * quantity])
  })
  checkTotals(parse(row(7, headers) + lines.join('')))
})

test('Контрольная книга SHOP_INVOICE_PATH', { skip: !process.env.SHOP_INVOICE_PATH }, () => {
  checkTotals(parseInvoice(readFileSync(process.env.SHOP_INVOICE_PATH, 'base64')))
})
