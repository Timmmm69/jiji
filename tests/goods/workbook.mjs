import { zipSync } from 'fflate'

const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageNs = 'http://schemas.openxmlformats.org/package/2006'
const sheet = (name = 'Накладная', index = 2) => '<sheet name="' + name + '" r:id="r' + index + '" sheetId="' + index + '"/>'
const worksheet = rows => '<worksheet xmlns="' + ns + '"><sheetData>' + rows + '</sheetData></worksheet>'
const title = 'Блокнот А5'
const headers = ['Код', 'Наименование и характеристики', 'Кол-во', 'Ед.', 'Цена', 'Сумма']
const product = ['IGNORED', title, 3, 'шт', '121,50', '364.50']

function row(i, data) {
  const cells = data.map((value, j) => {
    if (value == null) return ''
    const ref = String.fromCharCode(65 + j) + i
    const content = typeof value === 'object' ? value : { t: typeof value === 'string' ? 'str' : 'n', xml: '<v>' + value + '</v>' }
    return '<c r="' + ref + '" t="' + content.t + '">' + content.xml + '</c>'
  })
  return '<row r="' + i + '">' + cells.join('') + '</row>'
}

function workbook(data = row(7, headers) + row(8, product), extra = {}, sheets = sheet('Приёмка', 1) + sheet()) {
  const files = {
    '[Content_Types].xml': '<Types xmlns="' + packageNs + '/content-types"><Default ContentType="application/xml" Extension="xml"/>' +
      '<Override ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml" PartName="/xl/workbook.xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="' + packageNs + '/relationships"><Relationship Id="root" Type="' + rel + '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<workbook xmlns="' + ns + '" xmlns:r="' + rel + '"><sheets>' + sheets + '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="' + packageNs + '/relationships">' +
      '<Relationship Id="r1" Type="' + rel + '/worksheet" Target="/xl/worksheets/sheet1.xml"/>' +
      '<Relationship Id="r2" Type="' + rel + '/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': worksheet(row(1, headers) + row(2, product)),
    'xl/worksheets/sheet2.xml': worksheet(data),
    ...extra
  }
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([key, value]) => [key, Buffer.from(value)]))))
}

export { ns, sheet, worksheet, title, headers, product, row, workbook }
