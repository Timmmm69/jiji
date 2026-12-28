import {icon} from './art.mjs'
import {normalize} from './normalize.mjs'
import {unitPrice,priceInput} from './model.mjs'

// Opt-in stores only applied conditions, never data, identity or an open draft.
// Ignore malformed browser storage before using any values in the UI.
export function filterMemory(scope) {
  const name='store:filters:'+scope
  let enabled=false
  return {
    get enabled(){return enabled},
    read(){
      try {
        const value=JSON.parse(localStorage.getItem(name))
        if (!value || typeof value!=='object' || Array.isArray(value)) return
        const q={}
        for (const k of ['brand','q','categoryId','variantId']) {
          if (typeof value[k]==='string' && value[k].length<=200) q[k]=value[k]
        }
        for (const k of ['min','max']) if (Number.isSafeInteger(value[k]) && value[k]>=0) q[k]=value[k]
        if (q.min>q.max) return
        if (['relevance','asc','desc','title','newest'].includes(value.sort)) q.sort=value.sort
        if (value.inStock===false) q.inStock=false
        const valid=v=>Array.isArray(v) && v.length && v.length<=500 && v.every(e=>typeof e==='string' && e.length<=200)
        if (!q.brand && valid(value.brands) && value.brands.length<=100) q.brands=value.brands
        if (value.attrs && typeof value.attrs==='object') {
          const attrs=Object.entries(value.attrs).filter(([k,v])=>/^[a-zA-Z][\w-]{0,63}$/.test(k) &&
            !Object.hasOwn(Object.prototype,k) && k!=='prototype' && valid(v))
          if (attrs.length && attrs.length<=64) q.attrs=Object.fromEntries(attrs)
        }
        enabled=true
        return q
      } catch { return }
    },
    set(remember,q){
      try {
        if (remember) localStorage.setItem(name,JSON.stringify(q))
        else localStorage.removeItem(name)
        enabled=remember
        return true
      } catch { return false }
    }
  }
}

export function filters(s,q,facets) {
  const {ui,t,x,button} = s
  const {measurement}=ui.localStore ?? {}
  const categories=ui.config.categories.filter(c=>c.active)
  const fields = new Map()
  for (const c of categories) {
    if (q.categoryId && q.categoryId!==c.id) continue
    for (const f of c.fields) if(f.filter && facets.attrs[f.id]?.length) fields.set(f.id,f)
  }
  const group=(title,rows,open=false)=>{
    if (!rows.length) return ''
    const selected=rows.filter(r=>r.checked && r.value).map(r=>r.label)
    const expanded=open || (!s.narrow && rows.length<=8)
    return `<details ${expanded?'open':''}><summary>${title}
        <span class="st-selection">${x(summary(selected))}</span>${icon('next')}</summary>
      ${rows.length>8?`<div class="st-refine"><input type="search" data-filter-query aria-label="${t('filterValues')}" placeholder="${t('filterValues')}">
          ${s.round('clearValues','close','clearSearch','hidden')}</div>`:''}
      <div class="st-value-list">${rows.map(r=>`<label class="st-check">
        <input type="${r.category?'radio':'checkbox'}" ${r.attr} value="${x(r.value)}" ${r.checked?'checked':''}>${x(r.label)}</label>`).join('')}</div>
      <p hidden role="status">Ничего не найдено. Измените запрос.</p>
    </details>`
  }
  const brands=q.brands || (q.brand?[q.brand]:[])
  const catRows=[{id:'',title:s.raw('all')},...categories].map(c=>({
    value:c.id,label:c.title,checked:c.id===(q.categoryId||''),category:true,attr:'name="category"'
  }))
  const currency=ui.config.currency
  return `<form class="st-filters" data-form="filters">
    <label class="st-check"><input type="checkbox" name="inStock" ${q.inStock===false?'':'checked'}>${t('onlyStock')}</label>
    <fieldset><legend>${t('price')}${currency?' · '+x(currency):''}</legend><div class="st-pair">${['min','max'].map(key=>
      `<label>${t(key)}<input name="${key}" maxlength="17" inputmode="decimal" placeholder="${key==='min'?'0,00':'10,50'}" value="${priceInput(q[key])}"></label>`).join('')}</div></fieldset>
    ${categories.length>8?group('Категория',catRows):''}
    ${Array.from(fields.values(),(f,i)=>group(x(f.title),facets.attrs[f.id].map(v=>({
      value:v,checked:q.attrs?.[f.id]?.includes(v),attr:'data-field="'+x(f.id)+'"',
      label:s.local?measurement(v,f):v+(f.unit && /^\d+([.,]\d+)?$/.test(v)?' '+f.unit:'')
    })),i===0)).join('')}
    ${group(t('brand'),[...new Set([...facets.brands,...brands])].map(v=>({
      value:v,label:v,checked:brands.includes(v),attr:'name="brand"'
    })))}
    ${s.local?'':`<label class="st-check"><input type="checkbox" name="remember" ${s.memory.enabled?'checked':''}>
      Запоминать запрос и фильтры на этом устройстве</label>
      ${s.memory.enabled?button('forget','Удалить запомненные условия','st-link'):''}`}
    <div class="st-filter-end"><small role="alert" hidden></small><button class="st-primary" aria-live="polite">${t('apply')}</button>
    ${button('resetDraft',t('reset'),'st-link')}</div>
  </form>`
}

const summary=values=>values.length?values.length+' · '+values.slice(0,2).join(', ')+(values.length>2?'…':''):''
export function summarize(details) {
  const values=[...details.querySelectorAll('input:checked')].filter(el=>el.value).map(el=>el.closest('label').textContent.trim())
  details.querySelector('.st-selection').textContent=summary(values)
}

export function narrowValues(input) {
  const parent=input.closest('details')
  const term=normalize(input.value)
  let count=0
  for (const label of parent.querySelectorAll('label')) {
    label.hidden=!normalize(label.textContent).includes(term)
    if (!label.hidden) count++
  }
  parent.querySelector('[data-action=clearValues]').hidden=!input.value
  parent.querySelector('[role=status]').hidden=count!==0
}

export function readFilters(s,q,form) {
  const obj = {...q}
  delete obj.min; delete obj.max; delete obj.attrs; delete obj.inStock; delete obj.brand; delete obj.brands
  const {min,max,inStock} = form.elements
  const error = form.querySelector('[role=alert]')
  const invalid = (key,field) => {
    error.hidden=false
    error.textContent=s.raw(key)+(key==='invalidPrice'?' Например, 10,50.':'')
    field.setAttribute('aria-invalid','true')
  }
  error.hidden=true
  for (const input of [min,max]) input.removeAttribute('aria-invalid')
  for (const input of [min,max]) {
    if (!input.value.trim()) continue
    const value=unitPrice(input.value)
    if (value==null) return invalid('invalidPrice',input)
    obj[input.name]=value
  }
  if (obj.max < obj.min) return invalid('invalidRange',max)
  const brands=Array.from(form.querySelectorAll('[name=brand]:checked'),el=>el.value)
  if (brands.length===1) obj.brand=brands[0]
  else if (brands.length>1) obj.brands=brands
  if (!inStock.checked) obj.inStock=false
  for (const field of form.querySelectorAll('[data-field]:checked')) {
    obj.attrs ||= Object.create(null)
    ;(obj.attrs[field.dataset.field] ||= []).push(field.value)
  }
  return obj
}

export function seriesCount(n) {
  const noun=n%100>=11&&n%100<=14?'серий':n%10===1?'серию':n%10>=2&&n%10<=4?'серии':'серий'
  return 'Показать '+n+' '+noun
}
