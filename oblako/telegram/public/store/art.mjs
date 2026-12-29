// All drawings are local vectors. The resource ID selects a print, never a URL.
const inks = {
  'зелёный':['#225446','#c1d59b','#f8eacb','#dee4d8'],
  'графитовый':['#323b46','#a9bbb9','#ffe2ad','#e1e1dd'],
  'песочный':['#d9b988','#f9e8ca','#482c21','#efe6d8'],
  'синий':['#344f76','#91b7cf','#f3edd9','#dbe3eb'],
  'терракотовый':['#ac4d36','#eb9870','#fff1c9','#eeddd2'],
  'молочный':['#f3e9cf','#d7754a','#274636','#e3dfd3'],
  'мятный':['#9bc6b2','#e3efce','#143f39','#dceae0'],
  'бордовый':['#763848','#d4867e','#fce7c4','#ebdcd8']
}
function seed(value) {
  let n = 17
  for (const ch of String(value)) n = (n * 31 + ch.codePointAt(0)) >>> 0
  return n
}
const repeat = (n, f) => Array.from({length:n}, (_,i) => f(i)).join('')
export function materials() {
  return `<svg class="st-defs" width="0" height="0" aria-hidden="true" focusable="false"><defs>
    <linearGradient id="st-spine">
      <stop stop-opacity=".35"/><stop offset=".16" stop-color="white" stop-opacity=".24"/>
      <stop offset=".42" stop-opacity=".03"/><stop offset=".64" stop-opacity=".2"/>
      <stop offset=".78" stop-color="white" stop-opacity=".1"/><stop offset="1" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="st-shine">
      <stop stop-opacity=".25"/><stop offset=".3" stop-color="white" stop-opacity=".25"/>
      <stop offset=".45" stop-color="white" stop-opacity=".1"/><stop offset=".75" stop-opacity="0"/>
      <stop offset="1" stop-opacity=".38"/>
    </linearGradient>
    <linearGradient id="st-lit" x2=".8" y2="1">
      <stop stop-color="#fffef3" stop-opacity=".35"/><stop offset=".55" stop-opacity="0"/><stop offset="1" stop-opacity=".09"/>
    </linearGradient>
    <pattern id="st-weave" width="3" height="3" patternUnits="userSpaceOnUse">
      <path stroke="#fff" stroke-opacity=".12" stroke-width=".8" d="M0 1H3M1 0V3"/>
      <path stroke-opacity=".1" stroke="#241c16" stroke-width=".7" d="M0 2H3M2 0V3"/>
    </pattern>
    <pattern id="st-grain" width="43" height="41" patternUnits="userSpaceOnUse">
      ${repeat(75,i=>`<circle cx="${(i*i*71)%43}" cy="${(i*97)%41}" r="${.18+i%5*.12}" fill="${i%2?'#fff':'#242415'}" opacity=".13"/>`)}
    </pattern>
    <pattern id="st-grid" width="13" height="13" patternUnits="userSpaceOnUse">
      <path d="M0 13V0H13" fill="none" stroke="#60768b" stroke-opacity=".38"/>
    </pattern>
  </defs></svg>`
}

function print(which,a,b,base) {
  switch (which) {
    case 0: return `<circle cx="95" cy="96" r="43" fill="${b}"/>
      <path d="M0 115Q55 100 85 134T164 140V220H0Z" fill="${a}"/>
      <path d="M0 146Q48 160 95 120T164 113V220H0Z" fill="${base}"/>
      ${repeat(13,i=>`<path d="M0 ${156+5*i} q47 18 93 -17 t80 -24" stroke="${b}" fill="none" stroke-width="1.25"/>`)}`
    case 1: return `<g transform="translate(80 135) rotate(24)">
      <path d="M0 -58V90" stroke="${b}" stroke-width="2"/>
      ${repeat(4,i=>`<g transform="translate(0 ${i*27-41})"><path d="M0 10Q-42 12 -49 -21Q-6 -20 0 10" fill="${b}"/>
        <path d="M0 -2Q4 -32 48 -37Q43 -4 0 -2" fill="${a}"/></g>`)}
      </g>`
    case 2: return `<g transform="translate(88 137)">
      ${repeat(20,i=>`<ellipse rx="7.5" ry="34" cy="-31" transform="rotate(${i*18})" fill="${i%2?a:b}"/>`)}
      <circle r="14" fill="${base}"/><circle r="10" fill="${b}"/></g>`
    case 3: return `<g transform="translate(22 70)">${repeat(9,i=>`<g transform="translate(${i%3*42+21} ${Math.floor(i/3)*42+21}) rotate(${i*90})">
      <path fill="${i%2?a:b}" d="M-21 -21H21A42 42 0 0 1 -21 21Z"/>
      <circle cx="11" cy="11" r="8" fill="${i%2?b:a}"/></g>`)}</g>`
    case 4: return `<path d="M26 220V130a59 59 0 0 1 118 0V220Z" fill="${a}"/>
      ${repeat(9,i=>`<path d="M${30+i*4} 220V130a${55-i*4} ${55-i*4} 0 0 1 ${110-i*8} 0V220" fill="none" stroke="${base}" stroke-width="2"/>`)}
      <circle cx="85" cy="159" r="17" fill="${b}"/>`
    default: return `<g transform="translate(87 135)">${repeat(17,i=>`<ellipse rx="62" ry="29" transform="rotate(${i*10.59})" stroke="${i%3?b:a}" stroke-width="1.35" fill="none"/>`)}</g>`
  }
}

function book(n,[base,a,b],title,brand,mark) {
  const r = n%3===0 ? 4 : 10
  const size = mark==='A6'?.88:mark==='A4'?1.12:mark==='B5'?1.06:1
  const band = n%4===1
  const direction = [0,4,5].includes(n%6) ? -1 : 1
  return `<g transform="translate(170 162) rotate(${direction*(6+n%6)}) scale(${size}) translate(-83 -113)">
    <g class="st-paper">
      <rect x="1" y="7" width="164" height="220" rx="${r}" fill="${base}"/>
      <rect x="2" y="3" width="161" height="222" rx="${r}" fill="#fff6dc" stroke="#cdbfa6"/>
      <path d="M9 222H156M11 224H153" stroke="#9d8867" opacity=".43"/>
    </g>
    <path d="M115 220v23l5-4 5 4v-23" fill="${a}" stroke="#392917" stroke-opacity=".22"/>
    <svg width="164" height="220" viewBox="0 0 164 220" overflow="hidden">
      <rect width="164" height="220" rx="${r}" fill="${base}"/>
      ${print(n%6,a,b,base)}
      <rect width="164" height="220" rx="${r}" fill="url(#st-lit)" opacity=".46"/>
      <g fill="${b}" font-family="Georgia,serif">
        <text x="22" y="40" font-size="${Math.min(30,184/Math.max(1,title.length))}" font-weight="600" letter-spacing="-.8">${title}</text>
        <text x="23" y="55" font-size="7.5" font-family="Arial,sans-serif" letter-spacing="1.5">${brand}</text>
        <text x="140" y="55" font-family="Arial,sans-serif" font-size="7.5" text-anchor="end">${mark}</text>
      </g>
      <rect width="164" height="220" rx="${r}" fill="url(#st-weave)" opacity="${[.96,.25,.13,.44,.64,.32][n%6]}"/>
      <rect width="164" height="220" rx="${r}" fill="url(#st-grain)"/>
      <rect width="15" height="220" rx="3" fill="url(#st-spine)"/>
      <rect x=".5" y=".5" width="163" height="219" rx="${r}" stroke="#34281a" stroke-opacity=".15" fill="none"/>
    </svg>
    ${n%6===4?repeat(12,i=>`<g transform="translate(8 ${13+i*17.8})">
      <circle r="2.5" fill="#403729"/><path d="M0 0q-13-4-12 1t4 4" fill="none" stroke="#ece0c2" stroke-width="2"/></g>`):''}
    ${band?`<rect x="145" width="8" height="226" fill="${base}"/><rect x="145" width="8" height="226" fill="url(#st-shine)"/>`:''}
  </g>`
}
function pen(n,[base,a,b],title,brand,mark) {
  return `<g transform="rotate(${n%2?10:-9} 170 170)">
    <g transform="translate(-20 87)" class="st-paper">
      <rect width="260" height="340" rx="6" fill="#fff9e9"/>
      <rect width="260" height="340" rx="6" fill="url(#st-grid)"/>
      <path d="M27 54c90 -53 19 67 8 35s102 -40 94 -8s-75 66 -42 23q34 -30 60 -23" fill="none" stroke="${base}" stroke-width="2"/>
      <text x="56" y="143" font-size="23" font-family="Georgia,serif" font-style="italic" fill="#243c39">${title}</text>
      <text x="58" y="162" font-size="10" font-family="Arial,sans-serif" letter-spacing="1.4" fill="#34483b">${brand}   ${mark}</text>
    </g>
    <g transform="translate(207 178) rotate(${n%2?11:28}) translate(-15 -140)" class="st-pen">
      <path fill="#a79a7f" d="M12 268h6l-2 15h-2Z"/>
      <path fill="${base}" d="M2 216H28V238L18 270H12L2 238Z"/>
      <rect x="2" y="9" width="26" height="232" rx="8" fill="${base}"/>
      <rect x="2" y="9" width="26" height="232" rx="8" fill="url(#st-shine)"/>
      <rect x="2" y="100" width="26" height="4" fill="#c9b68e"/>
      ${repeat(9,i=>`<path d="M2 ${206+3*i}h26" stroke="${a}" stroke-opacity=".65"/>`)}
      <rect width="30" height="101" rx="7" fill="${base}"/>
      <rect width="30" height="101" rx="7" fill="url(#st-shine)"/>
      <rect x="5" y="7" width="7" height="80" rx="3.5" fill="#deccae" stroke="#625745"/>
      <text transform="translate(11 112) rotate(90)" font-size="9" letter-spacing="1" fill="${b}">${brand}</text>
    </g></g>`
}
export function cover(v,x) {
  const key = v.variantCover || v.seriesCover || v.title
  const motifs = new Map([['Лён',0],['Роща',2],['Отлив',4],['Клевер',3],['Мел',1],['Озеро',5],['Речной песок',2],['Вереск',1]])
  const hash = seed(key)
  const n = motifs.has(key) ? hash - hash%6 + motifs.get(key) : hash
  const ink = v.attrs.color?.toLowerCase()
  const palette = Object.hasOwn(inks,ink) ? inks[ink] : Object.values(inks)[n%8]
  const draw = v.categoryId === 'tools' ? pen : book
  const title = v.title.length > 15 ? v.title.split(' ')[0].slice(0,12) : v.title
  return `<svg class="st-cover" viewBox="0 0 340 340" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
    <rect width="340" height="340" fill="${palette[3]}"/>
    <rect width="340" height="340" fill="url(#st-lit)"/>
    <rect width="340" height="340" fill="url(#st-grain)" opacity=".7"/>
    <g>${draw(n,palette,x(title),x((v.brand||'').toUpperCase().slice(0,10)),x(v.attrs.format||v.attrs.size||''))}</g>
  </svg>`
}

const paths = {
  catalog:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  saved:'M12 21 4 13C-2 6 6-1 12 6c6-7 14 0 8 7Z',
  cart:'M4.5 8h15L21 21H3L4.5 8ZM8 10V6a4 4 0 0 1 8 0v4',
  orders:'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21ZM9 8h6M9 12h4',
  menu:'M3 6h18M3 12h18M3 18h18', search:'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0ZM15 15l6 6',
  back:'m14 5-7 7 7 7', next:'m10 5 7 7-7 7', close:'M5 5l14 14M19 5 5 19',
  filters:'M3 7h3m6 0h9M3 17h9m6 0h3M12 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM18 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  sort:'M7 4v16m-4-4 4 4 4-4M17 20V4m-4 4 4-4 4 4',
  plus:'M5 12h14M12 5v14', minus:'M5 12h14', done:'m4 12 5 5L20 6',
  trash:'M3 6h18m-15 0 1 15h10l1-15M9 6V3h6v3m-5 4v7m4-7v7',
  watch:'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0ZM12 7v5l3 2',
  copy:'M8 8h12v13H8zM16 5V3H4v13h1', bookmark:'M6 3h12v18l-6-4-6 4ZM9 9h6m-3-3v6',
  help:'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0ZM9 9a3 3 0 1 1 4 3q-1 .5-1 2m0 2.8v.2',
  paper:'M5 3h14v18H5zM8 3v18m3-13h5', tools:'m4 16 12-12 4 4L8 20l-5 1Zm9-9 4 4',
  key:'M11 13a5 5 0 1 0-1 1L3 21M6 18l2 2M9 15l2 2'
}
export function icon(id,filled=false) {
  return `<svg aria-hidden="true" focusable="false" class="st-icon" viewBox="0 0 24 24" fill="${filled?'currentColor':'none'}" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[id]||paths.catalog}"/></svg>`
}
// Local mark IDs only. An unrecognised resource keeps the default shop mark.
export function logo(resource) {
  const glyph=resource==='paper'?'paper':resource==='pen'?'tools':null
  if (glyph) return icon(glyph)
  return `<svg viewBox="0 0 42 42" aria-hidden="true" class="st-logo" fill="currentColor">
  <path d="M2 6Q21 6 21 22v12Q2 34 2 17Z"/><path d="M40 2C27 3 23 10 23 20v6c14-1 17-11 17-24Z"/>
  <path d="M23 36c0-7 7-11 16-11-1 9-7 13-16 13Z"/></svg>`
}
