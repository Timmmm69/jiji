import {icon} from './art.mjs'
import {normalize} from './normalize.mjs'
import {pathOf,merge,unitPrice} from './model.mjs'

export async function item(s) {
  const {ui,t,x,button,one,link,area}=s
  const {coverId,measurement,variantName}=ui.localStore ?? {}
  const fetchItem=id=>ui.call('catalog.item',{seriesId:s.id,...(id?{variantId:id}:{})})
  const [data]=await Promise.all([fetchItem(s.variantId),s.ready])
  if(!s.live())return
  let variants=data.variants, v=variants.find(o=>o.id===data.selectedId),seq=0
  let stale=false
  const selectionTitle=()=>s.local?variantName(v):t('variants')
  function choices(list) {
    return `<div class="st-choices" role="group" aria-label="${selectionTitle()}">${list.map(o=>
      button('select',`<span>${o.id===v.id?icon('done'):''}${x(o.label)}</span>${s.local?
        `<span class="st-quote"><b>${s.money(o.price)}</b>${s.compactStock(o)}</span>`:s.stock(o)}`,
        'st-option',`aria-pressed="${v.id===o.id}" data-id="${x(o.id)}"`)).join('')}</div>`
  }
  function draw(added=false,qty=1) {
    const category=ui.config.categories.find(c=>c.id===v.categoryId)
    const count=s.lines.find(l=>l.variantId===v.id)?.qty||0
    const max=Math.min(100000,v.free)-count
    document.title=v.title+' · '+ui.config.name
    s.show(`<article class="st-item">
      <div class="st-art">${s.local && coverId(v)?
        button('zoom',s.artwork(v)+icon('search'),'st-zoom','aria-label="Увеличить обложку"'):s.artwork(v)}${s.heart(v)}</div>
      <div class="st-summary"><small>${[category?.title,s.local && v.title.toLowerCase().includes(v.brand?.toLowerCase())?null:v.brand].filter(Boolean).map(x).join(' · ')}</small>
      <h1>${x(v.title)}</h1><div class="st-label">${x(v.label)}</div>
      <div class="st-price"><b>${s.money(v.price)}</b>${s.stock(v)}</div></div>
      <div class="st-detail">
      <h2>${selectionTitle()}</h2>
      ${variants.length<=6?choices(variants):button('choices',t('allVariants',{count:variants.length})+icon('next'),'st-secondary')}
      ${count?`<p>${t('inCart',{qty:count})}</p>`:''}
      ${added?`<div role="status" class="st-added">${icon('done')}${t('added')}</div>`:''}
      <form data-form="add" class="st-buy" novalidate>
      ${v.free && max>0 && !s.pending?`${s.step(qty,max)}<button class="st-primary" ${stale?'disabled':''}>${icon('cart')}${t('add')}</button>`:''}
      ${s.pending || count?link('#/cart',t('goCart')+icon('next'),max<=0||s.pending?'st-primary':'st-link'):''}
      ${!v.free && ui.config.features.saved?button('hunt',icon('bookmark')+t('saveSearch'),'st-primary'):''}</form>
      ${v.description?`<p>${x(v.description)}</p>`:''}
      ${category?`<dl>${category.fields.filter(f=>v.attrs[f.id]).map(f=>
        `<div><dt>${x(f.title)}</dt><dd>${s.local?x(measurement(v.attrs[f.id],f)):x(v.attrs[f.id])+(f.unit && /^\d+([.,]\d+)?$/.test(v.attrs[f.id])?' '+x(f.unit):'')}</dd></div>`).join('')}</dl>`:''}
      ${s.local && coverId(v)?'<p class="st-note">Обложка общая для серии. Вкус и характеристики указаны отдельно.</p>':''}</div></article>
      ${!v.free && ui.config.features.alternatives?`<div class="st-alts"><h2>${t('alternatives')}</h2>
      <form data-form="budget" class="st-buttons"><label>${t('budget')}<input inputmode="decimal" name="budget" maxlength="17"></label>
      <button class="st-secondary">${t('showSearch')}</button></form>
      <div role="status" class="st-matches"></div></div>`:''}`)
    if (stale) warn()
  }
  s.actions.zoom=()=>s.open(x(v.title),s.artwork(v)+`<p>${x(v.label)}</p>`,'st-zoom-dialog')
  s.actions.choices=()=>{
    s.open(selectionTitle(),`<input type="search" data-focus aria-label="${t('variantSearch')}" placeholder="${t('variantSearch')}"><div class="st-choice-list">${choices(variants)}</div>`)
    one('input',s.dialog).oninput=e=>{
      const subset=variants.filter(o=>normalize(o.label).includes(normalize(e.target.value)))
      one('.st-choice-list').innerHTML=subset.length?choices(subset):t('noMatch')
    }
  }
  s.actions.select=el=>{
    const change=()=>{
      ++seq
      v=variants.find(o=>o.id===el.dataset.id)
      history.replaceState(history.state,'',pathOf(v))
      draw()
      one('.st-option[aria-pressed=true], [data-action=choices]',area)?.focus({preventScroll:true})
    }
    if (s.isOpen()) s.close(change)
    else change()
  }
  s.forms.add=form=>{
    const input=one('input',form)
    if (stale || s.pending || !input || !form.isConnected) return
    const result=merge(s.lines,v,Number(input.value))
    if (!/^\d+$/.test(input.value) || result==='invalidQty') return s.error(t('invalidQty',{max:input.dataset.max}),input)
    if (typeof result==='string') return s.error(t(result)+link('#/cart',t('goCart'),'st-link'))
    if (s.commit(result)) {
      draw(true)
      one('.st-buy a',area)?.focus({preventScroll:true})
    }
  }
  s.actions.minus=()=>step(-1)
  s.actions.plus=()=>step(1)
  function step(delta) {
    const field=one('.st-step input')
    field.value=Math.max(1,Math.min(Number(field.dataset.max),(parseInt(field.value,10)||0)+delta))
    field.dispatchEvent(new Event('input',{bubbles:true}))
  }
  s.on(area,'input',e=>{
    if(!e.target.matches('.st-step input'))return
    one('[data-action=minus]').disabled=+e.target.value<=1
    one('[data-action=plus]').disabled=+e.target.value>=+e.target.dataset.max
  })
  s.actions.hunt=()=>{
    const field=one('[name=budget]',area)
    const max=field?.value.trim()?unitPrice(field.value):undefined
    if (max===null) return s.error(t('invalidPrice'),field)
    s.saveSearch({variantId:v.id,max},null,v)
  }
  s.forms.budget=async form=>{
    const field=form.elements.budget
    const max=unitPrice(field.value)
    if (max==null) return s.error(t('invalidPrice'),field)
    const ticket=++seq
    const {items}=await ui.call('catalog.alternatives',{variantId:v.id,max})
    if (!s.live()||ticket!==seq)return
    one('.st-matches').innerHTML=items.length?`<p>${t('alternativesWhy')}</p>${s.grid(items,true)}`:t('noAlternatives')
  }
  function warn(){
    const add=one('.st-buy button.st-primary:not([data-action])',area)
    if(add)add.disabled=true
    s.error(t('stale')+button('retry',t('retry'),'st-link'))
  }
  s.stale=()=>{stale=true;++seq;warn()}
  s.cartChanged=()=>{++seq;draw()}
  s.recheck=async()=>{
    const ticket=++seq
    try {
      const fresh=await fetchItem(v.id)
      if(!s.live()||ticket!==seq)return
      const qty=one('.st-step input')?.value||1
      if (!stale && JSON.stringify(fresh.variants)===JSON.stringify(variants)) return
      variants=fresh.variants
      const next=variants.find(o=>o.id===v.id)
      const changed=next.version!==v.version || next.price!==v.price || next.free!==v.free
      v=next
      stale=false
      draw(false,Math.min(Number(qty)||1,Math.max(1,v.free-(s.lines.find(l=>l.variantId===v.id)?.qty||0))))
      if (changed) s.toast(t('changed'))
    } catch(err) {
      if (!s.live() || ticket!==seq) return
      if (err.code==='NOT_FOUND') return s.actions.retry()
      if (err.code==='UNAVAILABLE') return s.stale()
      throw err
    }
  }
  draw()
}
