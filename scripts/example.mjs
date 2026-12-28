import { mkdirSync, writeFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
import { headers, row, workbook } from '../tests/goods/workbook.mjs'

const series = ['Первая','Вторая','Третья','Третья','Четвёртая','Четвёртая','Пятая','Пятая','Проба Extreme','Проба Extreme','Проба Extreme','Проба V2','Проба V2']
const flavors = ['Банан','Киви','Лимон','Яблоко','Клубника','Груша','Вишня','Персик','Арбуз','Манго','Малина','Мята','Дыня']
const counts = [1,2,2,2,2,2,2,2,2,1,2,1,1]
const lines = series.map((name,i) => [
  'Жидкость '+name+' [30ML 20MG '+(name.endsWith('Extreme')?'EXTRA HARD':'HARD')+'] ('+flavors[i]+')',
  counts[i],250
])
for (const [ohm,qty] of [['0.4',2],['0.6',1]]) {
  lines.push(['Картридж с испарителем Проба Грань SERIES 3ML COREX 3.0 '+ohm+'ohm [4шт в упаковке] (3 ML)',qty,750])
}
lines.push(['Пластинки Партия [60 portions] (Образец)',2,150],['Устройство Пример Вариант 3 (Зелёный)',1,2150])
const book = workbook(row(7,headers)+lines.map(([title,qty,cost],i) =>
  row(i+8,['EXAMPLE',title,qty,'шт',cost,qty*cost])).join(''))

// Seven simple color swatches, generated offline.
function number(n) {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
function chunk(name,data) {
  const body = Buffer.concat([Buffer.from(name),data])
  return Buffer.concat([number(data.length),body,number(crc32(body))])
}
function cover(rgb) {
  const header = Buffer.concat([number(128),number(128),Buffer.from([8,2,0,0,0])])
  const pixels = Buffer.alloc(128*(1+128*3))
  for (let y=0;y<128;y++) {
    for (let x=0;x<128;x++) {
      const light = Math.hypot(x-44,y-34)/180
      const factor = (x>=46 && x<82 && y>=40 && y<108 || x>=53 && x<75 && y>=18 && y<40) ? 0.92 : 0.24
      const color = rgb.map(v=>255-(255-v)*factor*(0.65+light*0.45))
      pixels.set(color,y*385+1+3*x)
    }
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))])
}
const source = new URL('../.data/source/',import.meta.url)
mkdirSync(new URL('../',source),{recursive:true})
// Never overwrite an existing source directory.
mkdirSync(source)
mkdirSync(new URL('covers/',source))
const palette = [[70,132,180],[70,155,117],[148,99,209],[200,126,87],[192,80,115],[228,158,50],[65,133,128]]
palette.forEach((rgb,i)=>writeFileSync(new URL('covers/'+(i+1)+'.png',source),cover(rgb),{flag:'wx'}))
writeFileSync(new URL('invoice.xlsx',source),book,{flag:'wx'})
console.log('Тестовый набор создан. Для запуска выполните npm run local.')
