import {icon} from './art.mjs'
import {categoryQuery,controls,without,pathOf,unitPrice,priceInput} from './model.mjs'
import {normalize,rank} from './normalize.mjs'

function filters(s,q,facets) {
  const {ui,t,x,button} = s
  const {measurement}=ui.localStore ?? {}
  const fields = new Map()
  for (const c of ui.config.categories) {
    if (q.categoryId && q.categoryId!==c.id) continue
    for (const f of c.fields) if(f.filter && facets.attrs[f.id]?.length) fields.set(f.id,f)
  }
  return `<form class="st-filters" data-form="filters">
    <label class="st-check"><input type="checkbox" name="inStock" ${q.inStock===false?'':'checked'}>${t('onlyStock')}</label>
    <fieldset><legend>${t('price')}</legend><div class="st-pair">${['min','max'].map(key=>
      `<label>${t(key)}<input name="${key}" maxlength="17" inputmode="decimal" value="${priceInput(q[key])}"></label>`).join('')}</div></fieldset>
    <label class="st-field">${t('brand')}<select name="brand"><option value="">${t('anyBrand')}</option>
      ${facets.brands.map(b=>`<option ${q.brand===b?'selected':''}>${x(b)}</option>`).join('')}</select></label>
    ${Array.from(fields.values(),f=>`<details open><summary>${x(f.title)}</summary>
      ${facets.attrs[f.id].length>8?`<input type="search" data-filter-query aria-label="${t('filterValues')}" placeholder="${t('filterValues')}">`:''}
      ${facets.attrs[f.id].map(v=>`<label class="st-check"><input type="checkbox" data-field="${x(f.id)}" value="${x(v)}" ${q.attrs?.[f.id]?.includes(v)?'checked':''}>${s.local?x(measurement(v,f)):x(v)+(f.unit && /^\d+([.,]\d+)?$/.test(v)?' '+x(f.unit):'')}</label>`).join('')}
    </details>`).join('')}
    <div class="st-filter-end"><small role="alert" hidden></small><button class="st-primary">${t('apply')}</button>
    ${button('reset',t('reset'),'st-link')}</div>
  </form>`
}

function readFilters(s,q,form) {
  const obj = {...q}
  delete obj.min; delete obj.max; delete obj.attrs; delete obj.inStock; delete obj.brand
  const {min,max,brand,inStock} = form.elements
  const error = form.querySelector('[role=alert]')
  const invalid = (key,field) => {
    error.hidden=false
    error.textContent=s.raw(key)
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
  if (brand.value) obj.brand=brand.value
  if (!inStock.checked) obj.inStock=false
  for (const field of form.querySelectorAll('[data-field]:checked')) {
    obj.attrs ||= Object.create(null)
    ;(obj.attrs[field.dataset.field] ||= []).push(field.value)
  }
  return obj
}

export async function catalog(s) {
  const {ui,t,x,button,round,one,on,area,draft,record} = s
  const {liquidSummary,variantName,shelf}=ui.localStore ?? {}
  const categories=ui.config.categories.filter(c=>c.active)
  let q=record.query || draft.catalog?.query || {}
  let depth=record.depth || draft.catalog?.depth || 16
  let data, token=0, preview=0, timer, filterTimer, composing=false, index=-1, hints=[], stale=false
  let edit=record.edit || null
  let dismissed=false, pendingText
  let editingFilters=false
  const search = `<form role="search" class="st-search" data-form="search">
    <button class="st-round" aria-label="${t('showSearch')}">${icon('search')}</button>
    <input type="text" id="st-search" autocomplete="off" enterkeyhint="search" aria-label="${t('search')}" placeholder="${t('searchHint')}" maxlength="200" value="${x(q.q)}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="st-hints">
    ${round('clearSearch','close','clearSearch',q.q?'':'hidden')}<kbd>/</kbd>
    <div id="st-hints" role="listbox" aria-label="${t('suggestions')}" hidden></div></form>`
  const fetchData = async (query,n,extend=false) => {
    // Fetch only the next page when extending the same shelf. If its boundary
    // shifted, reconcile the whole range as we do on a return to the catalog.
    if (extend && data.items.length && !stale) {
      const offset=data.items.length-1
      const page=await ui.call('catalog.search',{...query,offset,limit:Math.min(100,n-offset)})
      const seen=new Set(data.items.map(item=>item.seriesId))
      if (page.total===data.total && page.items.length>1 && page.items[0].seriesId===data.items[offset].seriesId &&
          page.items.slice(1).every(item=>!seen.has(item.seriesId))) {
        return {...page,items:data.items.slice(0,offset).concat(page.items)}
      }
    }
    const result=await ui.call('catalog.search',{...query,limit:Math.min(100,n)})
    while (s.live() && result.items.length < Math.min(n,result.total)) {
      const offset=result.items.length
      const page=await ui.call('catalog.search',{...query,offset,limit:Math.min(100,n-offset)})
      if (!page.items.length) break
      result.items.push(...page.items)
    }
    return result
  }
  try { [data]=await Promise.all([fetchData(q,depth),s.ready]) }
  catch(err) {
    if (err.code!=='UNAVAILABLE' || !draft.catalog?.data || ui.surface!=='web' ||
      JSON.stringify(q)!==JSON.stringify(draft.catalog.query)) throw err
    data=draft.catalog.data;stale=true
  }
  if (!s.live()) return
  s.show(`<div class="st-categories"></div><div class="st-orders"></div>
    <div class="st-live st-sr" role="status"></div><div class="st-results"></div>`,search)
  const input=one('#st-search'), list=one('#st-hints'), results=one('.st-results')
  const typed=()=>({...q,q:input.value.trim()||undefined})
  function updateBelt() {
    const box=one('.st-categories')
    if (!box?.firstElementChild) return
    const belt=box.firstElementChild, btn=box.lastElementChild
    btn.hidden=belt.scrollWidth<=box.clientWidth+1
    const end=!btn.hidden && belt.scrollLeft+belt.clientWidth>=belt.scrollWidth-2
    if (btn.classList.contains('st-previous')!==end) {
      btn.classList.toggle('st-previous',end)
      btn.setAttribute('aria-label',s.raw(end?'previousCategory':'nextCategory'))
    }
  }
  // Font size and the language of the labels can change independently of
  // viewport width. Recheck the overflow affordance after either reflows.
  const labels=typeof ResizeObserver==='function'?new ResizeObserver(updateBelt):null
  let parts=[]
  function draw() {
    editingFilters=false
    const catBox=one('.st-categories')
    const cats = [{id:'',title:s.raw('all')},...categories]
    catBox.innerHTML=`<div role="group" aria-label="${t('categories')}">${cats.map(c=>
      button('category',(c.id&&!s.local?icon(c.id):'')+x(c.title),'st-category',`aria-pressed="${(q.categoryId||'')===c.id}" data-id="${x(c.id)}"`)).join('')}</div>
      ${round('nextCategory','next','nextCategory','hidden')}`
    const belt=catBox.firstElementChild
    labels?.disconnect()
    for(const button of belt.children) labels?.observe(button)
    updateBelt()
    const selected=belt.querySelector('[aria-pressed=true]')
    if (selected) belt.scrollLeft=Math.max(0,selected.offsetLeft-(belt.clientWidth-selected.offsetWidth)/2)
    belt.onscroll=updateBelt
    updateBelt()
    one('.st-orders').innerHTML=s.activeOrder()
    one('.st-live').textContent=s.raw('seriesCount',{count:data.total})
    parts=controls(q,categories)
    const exact=s.saved.searches.find(r=>r.variant?.id===q.variantId)?.variant
    if (exact) parts.find(p=>p.key==='variantId').label=exact.title+' · '+exact.label
    const n=new Set(parts.filter(p=>!['q','categoryId'].includes(p.key)).map(p=>p.field||(['min','max'].includes(p.key)?'price':p.key))).size
    const count=n?`<b>${n}</b>`:''
    const canSave=ui.config.features.saved && (edit||parts.some(p=>p.key!=='inStock'))
    const chooseSort=`<label class="st-sort">${icon('sort')}<select aria-label="${t('sort')}">${['relevance','asc','desc','title'].map(v=>`<option value="${v}" ${q.sort===v?'selected':''}>${t(v)}</option>`).join('')}</select></label>`
    const chips=parts.map((p,i)=>p.key==='categoryId'&&!edit?'':button('clear',x(s.label(p))+icon('close'),'st-chip',`aria-label="${t('clearFilter',{label:s.label(p)})}" data-index="${i}"`)).join('')
    const {total,suggestion}=data
    const items=s.local?shelf(data,q,parts):data.items
    results.innerHTML=`<aside><div class="st-row"><h2>${icon('filters')}${t('filters')}${count}</h2></div>${filters(s,q,data.facets)}</aside>
      <section class="st-shelf">
        <div class="st-tools"><h1>${t('catalog')} <small>${total}</small></h1>
        ${button('filters',icon('filters')+t('filters')+count,'st-filter-btn')}${chooseSort}</div>
        ${s.local?liquidSummary(data,parts):''}
        ${edit?`<p>${t('editInfo')}</p>`:''}
        ${chips||canSave?`<div class="st-chips">${chips}${canSave?button('saveSearch',icon('bookmark')+t(edit?'saveEdit':'saveSearch'),'st-link'):''}${edit?button('stopEdit',t('cancel'),'st-link'):''}</div>`:''}
        ${items.length?`<div class="st-grid">${items.map(i=>s.card(i.variant,false,i.variantCount)).join('')}</div>`:s.empty('search',parts.length?'zero':'emptyCatalog','zeroInfo',
          (suggestion?button('suggest',t('searchInstead',{query:suggestion}),'st-link'):'')+
          (s.local && q.inStock!==false?button('showAll','Показать и закончившиеся','st-link'):'')+button('reset',t('resetAll'),'st-primary'))}
        ${items.length<total?`<div class="st-more">${button('more',t('more')+icon('plus'),'st-secondary')}<small>${t('progress',{loaded:items.length,total})}</small></div>`:''}
      </section>`
    one('.st-filters .st-primary',area).innerHTML=t('applyCount',{count:total})
    if (!edit) draft.catalog={query:q,depth,data:ui.surface==='web'?data:null}
    s.save({query:q,depth,edit})
    if (stale) s.stale()
  }
  s.stale=()=>{
    stale=true
    area.classList.add('st-stale')
    one('.st-error',area).hidden=false
    one('.st-error',area).innerHTML=t('stale')+button('retry',t('retry'),'st-link')
  }
  function suggest(items) {
    hints=items.slice(0,4)
    index=-1
    list.hidden=!hints.length
    input.setAttribute('aria-expanded',String(!list.hidden))
    input.removeAttribute('aria-activedescendant')
    list.innerHTML=hints.map((v,i)=>`<div role="option" aria-selected="false" id="st-hint-${i}" data-action="hint" data-index="${i}"><b>${x(v.title)}</b><span>${x(v.label)}</span></div>`).join('')
  }
  async function apply(next,n=16,mode='change') {
    clearTimeout(timer)
    const seq=++token
    const active=document.activeElement
    ++preview
    results.setAttribute('aria-busy','true')
    pendingText=normalize(next.q)
    if (mode!=='typing') {suggest([]);input.value=next.q||''}
    one('[data-action=clearSearch]').hidden=!input.value
    try {
      const fresh=await fetchData(next,n,mode==='more')
      if (!s.live() || seq!==token) return
      const keep=mode==='refresh'||mode==='more'
      if (keep) s.remember()
      const record=history.state||{}
      const oldCount=data.items.length
      q=next; data=fresh; depth=n;stale=false
      area.classList.remove('st-stale')
      one('.st-error',area).hidden=true
      if (!keep) s.save({anchor:null,scroll:0,index:null,offset:null,focus:null,searchFocus:false})
      draw()
      if (keep) s.restore(record)
      if (mode==='more') results.querySelectorAll('[data-product]')[oldCount]?.focus()
      if (mode==='change' && !active.isConnected && document.activeElement===document.body) {
        const selector=active.matches('.st-category')?'.st-category[aria-pressed=true]':
          active.matches('.st-sort select')?'.st-sort select':active.matches('[data-action=filters]')?'[data-action=filters]':'h1'
        const target=one(selector,area)
        if (target?.matches('h1')) target.tabIndex=-1
        target?.focus({preventScroll:true})
      }
      if (mode==='typing' && !dismissed && document.activeElement===input && q.q) suggest(data.items.map(i=>i.variant))
      if (mode==='change') scrollTo(0,0)
    } catch(err) {
      if (seq===token && s.live()) {
        if (err.code==='UNAVAILABLE') s.stale()
        else throw err
      }
    } finally {
      if(seq===token) { results.removeAttribute('aria-busy');pendingText=undefined }
    }
  }
  function type(immediate=false) {
    clearTimeout(timer)
    const text=input.value.trim()
    one('[data-action=clearSearch]').hidden=!text
    if (normalize(text)===normalize(q.q) && !stale) {
      if (pendingText!==undefined) { ++token;pendingText=undefined }
      suggest([])
      results.removeAttribute('aria-busy')
      return
    }
    if (immediate && pendingText===normalize(text)) { dismissed=true;suggest([]);return }
    const next=typed()
    if (immediate) return apply(next)
    const local=data.items.map(i=>i.variant).map(v=>({v,score:rank(v,text,categories.find(c=>c.id===v.categoryId))}))
    suggest(text?local.filter(p=>p.score>=0).sort((a,b)=>b.score-a.score).map(p=>p.v):[])
    timer=setTimeout(()=>s.run(()=>apply(next,16,'typing')),270)
  }
  on(input,'compositionstart',()=>{composing=true; clearTimeout(timer);++token})
  on(input,'compositionend',()=>{composing=false;type()})
  on(input,'input',()=>{
    dismissed=false
    if (pendingText===normalize(input.value) && !composing) return
    pendingText=undefined
    ++token
    if(!composing)type()
  })
  on(input,'keydown',e=>{
    if(e.key==='Escape') { e.preventDefault();dismissed=true;suggest([]);return }
    if (!hints.length || composing) return
    if (e.key==='Enter' && index>=0) {e.preventDefault();openHint(index);return}
    if (!['ArrowDown','ArrowUp'].includes(e.key)) return
    e.preventDefault()
    index=(index+(e.key==='ArrowDown'?1:index<0?0:-1)+hints.length)%hints.length
    for (const [i,opt] of [...list.children].entries()) opt.setAttribute('aria-selected',String(i===index))
    input.setAttribute('aria-activedescendant','st-hint-'+index)
    list.children[index].scrollIntoView({block:'nearest'})
  })
  function openHint(i) {
    const target=hints[i]
    if (!target) return
    s.save({query:{...q,q:input.value.trim()},depth:16})
    s.go(pathOf(target))
  }
  on(list,'pointerdown',e=>e.preventDefault())
  on(input,'blur',()=>suggest([]))
  // A sticky apply bar can cover the next checkbox even while the browser
  // considers it inside the viewport. Keep the whole label in the visible gap.
  on(s.root,'focusin',e=>{
    const form=e.target.closest('.st-filters')
    if (!form || !e.target.matches(':focus-visible') || e.target.closest('.st-filter-end')) return
    const panel=form.closest('dialog')
    const bar=one('.st-filter-end',form)
    const top=panel?one('.st-modal-head',panel).getBoundingClientRect().bottom:0
    const bottom=getComputedStyle(bar).position==='sticky' ? bar.getBoundingClientRect().top :
      panel?panel.getBoundingClientRect().bottom:one('.st-footer').getBoundingClientRect().top
    const rect=(e.target.closest('.st-check')||e.target).getBoundingClientRect()
    if (rect.top<top+6 || rect.bottom>bottom-6) {
      const delta=(rect.top+rect.bottom-top-bottom)/2
      if (panel) panel.scrollBy(0,delta)
      else window.scrollBy(0,delta)
    }
  })
  on(area,'change',e=>{if(e.target.matches('.st-sort select'))s.run(()=>apply({...typed(),sort:e.target.value}))})
  on(s.root,'input',e=>{
    const form=e.target.closest('.st-filters')
    if (!form) return
    editingFilters=true
    if (e.target.matches('[data-filter-query]')) {
      for(const l of e.target.closest('details').querySelectorAll('label')) l.hidden=!normalize(l.textContent).includes(normalize(e.target.value))
      return
    }
    const next=readFilters(s,typed(),form)
    clearTimeout(filterTimer)
    const seq=++preview
    const submit=one('.st-primary',form)
    submit.disabled=!next
    submit.innerHTML=t('apply')
    if (!next) return
    filterTimer=setTimeout(()=>s.run(async()=>{
      const res=await ui.call('catalog.search',{...next,limit:1})
      if(seq===preview && form.isConnected) submit.innerHTML=t('applyCount',{count:res.total})
    }),160)
  })
  on(window,'resize',updateBelt)
  s.forms.search=()=>{if(!composing)return type(true)}
  s.forms.filters=form=>{
    const next=readFilters(s,typed(),form)
    if (!next) return one('[aria-invalid]',form)?.focus()
    return s.isOpen()?s.close(()=>s.run(()=>apply(next))):apply(next)
  }
  Object.assign(s.actions,{
    hint:el=>openHint(+el.dataset.index),
    showAll:()=>apply({...typed(),inStock:false}),
    compare:el=>{
      const row=data.items.find(i=>i.seriesId===el.dataset.id)
      if (!row?.variants?.length) return row && s.go(pathOf(row.variant))
      s.open(x(row.title),`<h3>${variantName(row.variant)}</h3>
        <div class="st-choices">${row.variants.map(v=>s.link(pathOf(v),
          `<span>${x(v.label)}</span><span class="st-quote"><b>${s.money(v.price)}</b>${s.compactStock(v)}</span>${icon('next')}`,
          'st-option')).join('')}</div>`,'st-compare-dialog')
    },
    suggest:()=>apply({...q,q:data.suggestion}),
    category:el=>{
      const next=categoryQuery(typed(),categories.find(c=>c.id===el.dataset.id))
      if (JSON.stringify(next.attrs)!==JSON.stringify(q.attrs)) s.toast(t('removedFields'))
      return apply(next)
    },
    nextCategory:()=>{
      const b=one('.st-categories>div')
      const end=b.scrollWidth-b.clientWidth
      const next=[...b.children].find(el=>el.offsetLeft+el.offsetWidth>b.scrollLeft+b.clientWidth+1)
      b.scrollLeft=b.scrollLeft>=end-2?0:Math.min(end,next?.offsetLeft??end)
      updateBelt()
    },
    more:()=>apply(q,depth+16,'more'),
    clearSearch:()=>{input.value='';input.focus();return type(true)},
    clear:el=>apply(without(typed(),parts[el.dataset.index])),
    filters:async()=>{
      if (normalize(input.value)!==normalize(q.q)) await apply(typed())
      if (!s.live() || s.isOpen()) return
      s.open(t('filters'),filters(s,q,data.facets),'st-filter-dialog')
      s.onClose=()=>{editingFilters=false;++preview;clearTimeout(filterTimer)}
      one('.st-primary',s.dialog).innerHTML=t('applyCount',{count:data.total})
    },
    reset:()=>s.isOpen()?s.close(()=>s.run(()=>apply({}))):apply({}),
    saveSearch:()=>s.saveSearch(typed(),edit,s.saved.searches.find(r=>r.variant?.id===q.variantId)?.variant),
    stopEdit:()=>{edit=null;s.save({edit});s.go('#/saved')}
  })
  s.checkStock=async()=>{
    const seq=token
    const idle=()=>s.live() && !s.isOpen() && !editingFilters && !composing &&
      seq===token && pendingText===undefined && normalize(input.value)===normalize(q.q)
    if (!idle()) return
    let next
    try { next=await fetchData(q,depth) }
    catch(err) {
      if (err.code!=='UNAVAILABLE') throw err
      if (idle() && !stale) s.stale()
      return
    }
    if (!idle() || (!stale && JSON.stringify(next)===JSON.stringify(data))) return
    s.remember()
    const record=history.state||{}
    data=next
    stale=false
    area.classList.remove('st-stale')
    one('.st-error',area).hidden=true
    draw()
    s.restore(record)
  }
  s.recheck=async()=>{
    if (composing || pendingText!==undefined || normalize(input.value)!==normalize(q.q)) return
    const seq=token
    try {
      await Promise.all([ui.call('order.mine').then(r=>s.orders=r.orders),ui.config.features.saved?s.loadSaved():null])
    } catch(err) {
      if(err.code==='UNAVAILABLE' && s.live())return s.stale()
      throw err
    }
    if (s.live() && !s.isOpen() && !composing && seq===token && normalize(input.value)===normalize(q.q)) return apply(q,depth,'refresh')
  }
  s.abort.signal.addEventListener('abort',()=>{
    labels?.disconnect()
    clearTimeout(timer); clearTimeout(filterTimer)
    area.classList.remove('st-stale')
  },{once:true})
  draw()
}
