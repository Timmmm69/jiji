// Only application code supplies tag and attribute names. Data is always a text node.
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag)
  for (const [name, value] of Object.entries(attrs || {})) {
    if (name === 'value' || value == null || value === false) continue
    if (name.startsWith('on')) el.addEventListener(name.slice(2), value)
    else el.setAttribute(name, value === true ? '' : String(value))
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue
    // Separate anonymous flex/grid items even when two snippets are plain text.
    if (['string','number'].includes(typeof child) && /\bd-(row|split|grid|stack)\b/.test(attrs?.class||'')) {
      el.append(h('span',null,child))
    } else el.append(child)
  }
  if (attrs?.value != null) el.value = attrs.value
  return el
}

export const row = (...children) => h('div', {class:'d-row'}, children)
export const split = (...children) => h('div', {class:'d-split'}, children)
export const stack = (...children) => h('div', {class:'d-stack'}, children)
export const grid = (...children) => h('div', {class:'d-grid'}, children)
export const card = (...children) => h('section', {class:'d-card d-stack'}, children)
export const note = text => h('p', {class:'d-muted'}, text)
export const title = text => h('h2', null, text)
export const btn = (text,handler,kind='',attrs={}) => h('button', {
  type:'button', class:kind, onclick:handler, ...attrs
}, text)
export const submit = text => h('button', {type:'submit', class:'primary'}, text)
export const field = (label,control,hint) => h('label', {class:'d-field'},
  h('span', null, label), control, hint && h('small', {class:'d-muted'}, hint))
export const check = (label, checked, onChange) => h('label', {class:'d-check'},
  h('input', {type:'checkbox', checked, onchange:e=>onChange?.(e.target.checked)}), label)
export const select = (items,value,onChange) => h('select', {value,onchange:e=>onChange?.(e.target.value)},
  items.map(([id,label])=>h('option',{value:id},label)))
export const day = (iso, timeZone='UTC') => iso ? new Date(iso).toLocaleString('ru-RU', {
  timeZone, day:'2-digit', month:'short', year:'numeric',hour:'2-digit',minute:'2-digit'
}) : '—'
export const form = (ctx,fn,...children) => h('form', {class:'d-stack',
  onsubmit:e=>{ e.preventDefault(); ctx.run(fn) }
}, children)
export const reason = () => h('textarea',{required:true,rows:2,maxlength:240})
export const badge = text => h('span',{class:'d-pill'},text)

const glyphs = {
  refresh:'M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5m-4 5a8 8 0 0 0 14 4l3-3m0 5v-5h-5',
  mark:'M4 3h12l4 4v14H4zM15 3v5h5M8 11h4M8 15h8',
  document:'M4 3h12l4 4v14H4zM15 3v5h5M8 12h4M8 16h8',
  papers:'M5 5h12v16H5zM8 8h6m-6 3h6m-6 6h3m-2-15h11v15',
  home:'M3 4h7v8H3zM14 4h7v4h-7zM3 16h7v4H3zM14 12h7v8h-7z',
  orders:'M5 5h14v16H5zM9 3h6v4H9zM9 11h6M9 15h4',
  products:'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10M7.5 5l9 4',
  register:'M3 10h18v11H3zM7 3h10v7H7zM7 14h2m3 0h1m3 0h1M7 17h10',
  menu:'M4 6h16M4 12h16M4 18h16', intake:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  sales:'M4 5h16v14H4zM7 9h10M7 13h4', inspection:'M9 5H5v16h14V5h-4M9 3h6v4H9zM9 14l2 2 4-5',
  settings:'M4 6h9m4 0h3M13 4v4M4 12h4m4 0h8M8 10v4M4 18h10m4 0h2m-6-2v4',
  reports:'M4 20V10m6 10V4m6 16v-6m5 6H2',
  team:'M16 21v-2a6 6 0 0 0-12 0v2M14 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M17 4q5 3 0 6m1 4q3 1 3 6',
  audit:'M3 12a9 9 0 1 0 3-7L3 8m0-5v5h5m4-1v6l3 2',
  inbox:'M3 5h18v14H3zM3 6l9 7 9-7', arrow:'M9 6l6 6-6 6',
  close:'M5 5l14 14M5 19 19 5', plus:'M12 4v16m-8-8h16', back:'M14 5l-7 7 7 7',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  check:'M4 12l5 5L20 6', signOut:'M10 3H4v18h6m-1-9h12m-5-5 5 5-5 5',
  price:'M3 3h9l9 9-9 9-9-9zM9 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0'
}
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
  const path = document.createElementNS(svg.namespaceURI,'path')
  svg.setAttribute('viewBox','0 0 24 24')
  svg.setAttribute('aria-hidden','true')
  svg.setAttribute('class','d-icon')
  path.setAttribute('d',glyphs[name] || glyphs.arrow)
  svg.append(path)
  return svg
}

export function ask(root,t,title,body,label,danger=false) {
  return new Promise(resolve=>{
    const dialog = h('dialog',{'aria-labelledby':'d-title',class:'d-dialog'},
      stack(h('h2',{id:'d-title'},title),h('div',{class:'d-copy'},body),
        split(btn(t('cancel'),()=>dialog.close(),'quiet',{autofocus:true}),
          btn(label,()=>dialog.close('yes'),danger?'danger':'primary'))))
    dialog.addEventListener('close',()=>{
      dialog.remove()
      resolve(dialog.returnValue==='yes')
    },{once:true})
    root.append(dialog)
    dialog.showModal()
  })
}
