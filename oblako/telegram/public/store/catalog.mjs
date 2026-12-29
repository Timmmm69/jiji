import {icon} from './art.mjs'
import {categoryQuery,controls,without,pathOf,merge,different} from './model.mjs'
import {normalize,rank,priceQuery} from './normalize.mjs'
import {motion} from './interaction.mjs'
import {bindCards} from './gallery.mjs'
import {filters,readFilters,summarize,narrowValues,seriesCount,filterMemory} from './filters.mjs'

export async function catalog(s) {
  const {ui,t,x,button,round,one,on,area,draft,record} = s
  const {liquidSummary,variantName,shelf}=ui.localStore ?? {}
  const categories=ui.config.categories.filter(c=>c.active)
  s.memory=filterMemory(draft.scope)
  const remembered=s.local ? undefined : s.memory.read()
  s.narrow=matchMedia('(max-width:45rem)').matches
  const applyPhotos=bindCards(s)
  let q=record.query || draft.catalog?.query || remembered || {}
  let filterDraft,filterRequest=0,previewController
  const searchHint=()=>{
    const category=categories.find(c=>c.id===q.categoryId)
    const names=category?.fields?.filter(f=>f.filter).slice(0,2).map(f=>f.title.toLowerCase())
    return names?.length ? ['Название',...names].join(', ') : s.raw('searchHint')
  }
  let depth=record.depth || draft.catalog?.depth || 16
  let data, token=0, preview=0, timer, filterTimer, composing=false, index=-1, hints=[], stale=false
  let edit=record.edit || null
  let dismissed=false, pendingText
  let editingFilters=false
  const search = `<form role="search" class="st-search" data-form="search">
    <button class="st-round" aria-label="${t('showSearch')}">${icon('search')}</button>
    <input type="text" id="st-search" autocomplete="off" enterkeyhint="search" aria-label="${t('search')}" placeholder="${x(searchHint())}" maxlength="200" value="${x(q.q)}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="st-hints">
    ${round('clearSearch','close','clearSearch',q.q?'':'hidden')}<kbd>/</kbd>
    <div id="st-hints" role="listbox" aria-label="${t('suggestions')}" hidden></div></form>
    ${button('filters',icon('filters')+'<b></b>','st-round st-mobile-filters','aria-label="'+t('filters')+'"')}`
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
  const cached=draft.catalog
  const sameQuery=cached?.data && !edit && JSON.stringify(q)===JSON.stringify(cached.query)
  if (sameQuery && !s.local && Date.now()-cached.stamp<30000) {
    // Never restore a Mini App shelf before verifying this exact session.
    await ui.refresh({checkIdentity:true})
    if (s.live() && ui.config.version===cached.version) {
      data=cached.data
      stale=true
    }
  }
  if (!data) {
    try { data=await fetchData(q,depth) }
    catch(err) {
      if (err.code!=='UNAVAILABLE' || !sameQuery || ui.surface!=='web') throw err
      data=cached.data;stale=true
    }
  }
  if (!s.live()) return
  s.show(`<div class="st-categories"></div><div class="st-orders"></div>
    <div class="st-live st-sr" role="status"></div><div class="st-results"></div>`,search)
  const input=one('#st-search'), list=one('#st-hints'), results=one('.st-results')
  const typed=()=>priceQuery({...q,q:input.value.trim()||undefined},ui.config.currency)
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
    filterDraft=null
    ++filterRequest
    const currentHint=searchHint()
    input.setAttribute('placeholder',currentHint)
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
    const mobile=one('.st-mobile-filters',area)
    mobile.querySelector('b').textContent=n || ''
    mobile.setAttribute('aria-label',s.raw('filters')+(n?', выбрано групп: '+n:''))
    const canSave=ui.config.features.saved && (edit||parts.some(p=>p.key!=='inStock'))
    const sorts=['relevance','asc','desc','title',...(s.local?[]:['newest'])]
    const chooseSort=`<label class="st-sort">${icon('sort')}<select aria-label="${t('sort')}">${sorts.map(v=>`<option value="${v}" ${q.sort===v?'selected':''}>${v==='newest'?'Сначала новые':t(v)}</option>`).join('')}</select></label>`
    const chips=parts.map((p,i)=>p.key==='categoryId'&&!edit?'':button('clear',x(s.label(p))+icon('close'),'st-chip',`aria-label="${t('clearFilter',{label:s.label(p)})}" data-index="${i}"`)).join('')
    const {total,suggestion}=data
    const items=s.local?shelf(data,q,parts):data.items
    const saveButton=canSave?button('saveSearch',icon('bookmark')+t(edit?'saveEdit':'saveSearch'),'st-link'):''
    const showAll=button('reset',t('resetAll'),'st-link')
    const empty=!parts.length ? `<div class="st-empty">${icon('catalog')}<h2>${t('emptyCatalog')}</h2><p>Новых товаров пока нет. Загляните позже.</p></div>` :
      s.empty('search','zero','zeroInfo',`<p>${x(s.describe(q,exact))}</p>`+
        (suggestion?button('suggest',t('searchInstead',{query:suggestion}),'st-link'):'')+
        (s.local && q.inStock!==false?button('showAll','Показать и закончившиеся','st-link'):'')+saveButton+showAll)
    results.innerHTML=`<aside><div class="st-row"><h2>${icon('filters')}${t('filters')}${count}</h2></div>${filters(s,q,data.facets)}</aside>
      <section class="st-shelf">
        <div class="st-tools"><h1>${parts.length?'Найдено серий':t('catalog')} <small>${total}</small></h1>
        ${button('filters',icon('filters')+t('filters')+count,'st-filter-btn')}${chooseSort}</div>
        ${s.local?liquidSummary(data,parts):''}
        ${edit?`<p>${t('editInfo')}</p>`:''}
        ${parts.length||edit?`<div class="st-chips">${chips}${items.length?saveButton+(parts.length?showAll:''):''}${edit?button('stopEdit',t('cancel'),'st-link'):''}</div>`:''}
        <div class="st-auxiliary" role="status"></div>
        ${items.length?`<div class="st-grid${total===1&&!s.local?' st-single':''}">${items.map(i=>s.card(i.variant,false,i.variantCount,i.availableCount)).join('')}</div>`:empty}
        ${items.length<total?`<div class="st-more">${button('more',t('more')+icon('plus'),'st-secondary')}<small>${t('progress',{loaded:items.length,total})}</small></div>`:''}
        ${s.local?'':`<div class="st-catalog-note">Бронь начнётся после отправки заявки. ${s.link('#/help','Условия получения','st-link')}</div>`}
      </section>`
    applyPhotos(items)
    one('.st-filters .st-primary',area).textContent=seriesCount(total)
    if (!edit && !stale) {
      draft.catalog={query:q,depth,data,stamp:Date.now(),version:ui.config.version}
      if (s.memory.enabled) s.memory.set(true,q)
    }
    s.savedReady()
    s.layout()
    s.save({query:q,depth,edit})
    if (stale) s.stale()
  }
  s.stale=()=>{
    stale=true
    area.classList.add('st-stale')
    one('.st-error',area).hidden=false
    one('.st-error',area).innerHTML=t('stale')+' Последний результат — '+x(s.describe(q))+'. '+button('retry',t('retry'),'st-link')
    for (const el of area.querySelectorAll('.st-quick button')) el.disabled=true
  }
  s.savedReady=()=>{
    const aux=one('.st-auxiliary',area)
    if (!aux) return
    aux.innerHTML=!s.savedLoading?'':s.savedFailed?
      'Не удалось проверить избранное. '+button('retryFavorites',t('retry'),'st-link'):'Проверяем избранное…'
    for (const el of area.querySelectorAll('[data-action=saveSearch]')) el.disabled=!!s.savedLoading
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
    const changed=JSON.stringify(q)!==JSON.stringify(next)
    const active=document.activeElement
    ++preview
    results.setAttribute('aria-busy','true')
    one('.st-live').textContent=mode==='more'?'Загружаем ещё…':'Обновляем результаты…'
    const more=one('[data-action=more]',area)
    if (more && mode==='more') {more.disabled=true;more.textContent='Загружаем…'}
    const typedText=input.value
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
      if (mode==='typing' && typedText===input.value && normalize(input.value)!==normalize(q.q)) {
        input.value=q.q || ''
        one('[data-action=clearSearch]').hidden=!input.value
      }
      if (mode==='change' && changed) s.haptic('selection')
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
      if (more?.isConnected && mode==='more') {more.disabled=false;more.innerHTML=t('more')+icon('plus')}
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
  const cancelPreview=()=>{
    clearTimeout(filterTimer)
    ++preview
    previewController?.abort()
  }
  const reloadFilter=async(form,next,categoryChanged=false)=>{
    cancelPreview()
    const seq=++filterRequest
    const remember=form.elements.remember?.checked
    const submit=one('.st-primary',form)
    submit.disabled=true
    submit.textContent='Проверяем…'
    try {
      const page=await ui.call('catalog.search',{...next,limit:1})
      if (!s.live() || !form.isConnected || filterRequest!==seq) return
      const panel=form.parentElement
      filterDraft=next
      form.outerHTML=filters(s,next,page.facets)
      const newForm=one('.st-filters',panel)
      if (newForm.elements.remember) newForm.elements.remember.checked=remember
      one('.st-primary',newForm).textContent=seriesCount(page.total)
      if (categoryChanged) one('[name=category]:checked',newForm)?.closest('details')?.querySelector('summary')?.focus()
      else one('input',newForm)?.focus()
    } finally {
      if (form.isConnected && seq===filterRequest) {submit.disabled=false;submit.textContent=s.raw('apply')}
    }
  }
  on(s.root,'keydown',e=>{
    if (e.key!=='Enter' || e.isComposing || !e.target.matches('[data-filter-query]')) return
    e.preventDefault()
    one('label:not([hidden]) input',e.target.closest('details'))?.click()
  })
  on(s.root,'input',e=>{
    const form=e.target.closest('.st-filters')
    if (!form) return
    editingFilters=true
    if (e.target.matches('[data-filter-query]')) {
      narrowValues(e.target)
      return
    }
    if (e.target.closest('details')) summarize(e.target.closest('details'))
    const next=readFilters(s,filterDraft || typed(),form)
    cancelPreview()
    const seq=preview
    const submit=one('.st-primary',form)
    submit.disabled=!next
    submit.innerHTML=t('apply')
    if (!next) return
    const cat=one('[name=category]:checked',form)
    if (cat && cat.value!==(next.categoryId||'')) {
      return s.run(()=>reloadFilter(form,categoryQuery(next,categories.find(c=>c.id===cat.value)),true))
    }
    filterTimer=setTimeout(()=>s.run(async()=>{
      const request=previewController=new AbortController()
      try {
        const res=await ui.call('catalog.search',{...next,limit:1},undefined,request.signal)
        if(seq===preview && form.isConnected) submit.textContent=seriesCount(res.total)
      } catch (err) { if (!request.signal.aborted && seq===preview) throw err }
    }),160)
  })
  on(window,'resize',updateBelt)
  s.forms.search=()=>{
    if (composing) return
    const glass=one('.st-search button')
    if (motion() && glass.animate) {
      glass.getAnimations().forEach(a=>a.cancel())
      glass.animate([{transform:'scale(1)'},{transform:'scale(.9)',offset:.45},{transform:'scale(1)'}],{duration:180,easing:'ease-out'})
    }
    return type(true)
  }
  s.forms.filters=form=>{
    const next=readFilters(s,filterDraft || typed(),form)
    if (!next) return one('[aria-invalid]',form)?.focus()
    cancelPreview()
    if (form.elements.remember && !s.memory.set(form.elements.remember.checked,next)) {
      s.toast('Не удалось изменить настройки хранения на устройстве.')
    }
    return s.isOpen()?s.close(()=>s.run(()=>apply(next))):apply(next)
  }
  const findRow=id=>data.items.find(row=>row.variant.id===id)
  function updateButton(id,added=false) {
    const row=findRow(id)
    const card=Array.from(area.querySelectorAll('.st-card')).find(el=>el.dataset.series===row?.seriesId)
    const host=card?.querySelector('.st-quick')
    if (!host) return
    const focused=host.contains(document.activeElement)
    host.outerHTML=s.quick(row.variant,row.availableCount)
    const next=card.querySelector('.st-quick button')
    if (focused) next?.focus({preventScroll:true})
    if (added && next && motion()) next.classList.add('st-added-pop')
  }
  s.cartChanged=()=>data.items.forEach(row=>updateButton(row.variant.id))
  async function quick(el,remove=false) {
    const id=el.dataset.id
    const v=findRow(id)?.variant
    const row=el.closest('.st-quick')
    const error=one('small',row)
    if (!v || stale || s.pending || !el.isConnected) return
    const showError=description=>{
      error.hidden=false
      error.innerHTML=description+' '+s.link('#/cart',t('goCart'),'st-link')
    }
    if (remove) {
      const old=s.lines.find(l=>l.variantId===id)
      if (!old || !s.commit(s.lines.filter(l=>l!==old))) return
      updateButton(id)
      s.toast('Убрано из корзины · '+x(v.label),()=>s.run(async()=>{
        const {items}=await ui.call('catalog.cart',{ids:[id]})
        if (!s.live()) return
        if (s.pending || different(old,items[0])) return s.error(t('checkCart'))
        const next=merge(s.lines,items[0],old.qty)
        if (typeof next==='string') return s.error(t(next))
        if (s.commit(next)) updateButton(id,true)
      }))
      return
    }
    const original=el.innerHTML
    error.hidden=true
    el.disabled=true
    el.setAttribute('aria-busy','true')
    el.textContent='Добавляем…'
    try {
      const result=await ui.call('catalog.item',{seriesId:v.seriesId,variantId:id,summary:true})
      if (!s.live() || stale || s.pending || !el.isConnected) return
      const fresh=result.variants.find(item=>item.id===id)
      if (!fresh?.free || fresh.price!==v.price || fresh.version!==v.version ||
        fresh.note || result.variants.filter(o=>o.free>0).length!==1) {
        error.hidden=false
        error.innerHTML=t('changed')+' '+s.link(pathOf(v),'Проверить вариант','st-link')
        return
      }
      const next=merge(s.lines,fresh,1)
      if (typeof next==='string') return showError(t(next))
      if (s.commit(next)) {
        updateButton(id,true)
        s.haptic('success')
        s.toast(t('added')+'. Бронь начнётся после отправки заявки.')
      }
    } catch(err) {
      if (s.live() && !s.blocked(err) && el.isConnected) showError(err.code==='NOT_FOUND'?t('unavailable'):s.errorText(err))
    } finally {
      el.disabled=stale
      el.removeAttribute('aria-busy')
      el.innerHTML=original
    }
  }
  const rememberPreview=v=>{
    if (!s.local && !stale && v) draft.preview={v,stamp:Date.now(),version:ui.config.version}
  }
  on(area,'pointerdown',e=>{
    const link=e.target.closest('[data-product]')
    if (link) rememberPreview(findRow(link.dataset.product)?.variant)
  })
  on(area,'keydown',e=>{
    if (e.key==='Enter') rememberPreview(findRow(e.target.closest('[data-product]')?.dataset.product)?.variant)
  })
  Object.assign(s.actions,{
    quickAdd:el=>s.once('quick:'+el.dataset.id,()=>quick(el)),
    quickRemove:el=>s.once('quick:'+el.dataset.id,()=>quick(el,true)),
    chooseVariant:el=>{
      const row=findRow(el.dataset.id)
      if (row) {rememberPreview(row.variant);s.go(pathOf(row.variant))}
    },
    clearValues:el=>{
      const input=one('[data-filter-query]',el.closest('details'))
      input.value=''
      narrowValues(input)
      input.focus()
    },
    forget:el=>{
      if (!s.memory.set(false)) return s.error('Не удалось удалить запомненные условия.')
      el.closest('form').elements.remember.checked=false
      el.hidden=true
    },
    resetDraft:el=>reloadFilter(el.closest('form'),q.sort?{sort:q.sort}:{}),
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
      b.scrollTo({left:b.scrollLeft>=end-2?0:Math.min(end,next?.offsetLeft??end),behavior:motion()?'smooth':'instant'})
      updateBelt()
    },
    more:()=>s.once('more',()=>apply(q,depth+16,'more')),
    clearSearch:()=>{input.value='';input.focus();return type(true)},
    clear:el=>apply(without(typed(),parts[el.dataset.index])),
    filters:async()=>{
      if (normalize(input.value)!==normalize(q.q)) await apply(typed())
      if (!s.live() || s.isOpen()) return
      s.open(t('filters'),filters(s,q,data.facets),'st-filter-dialog')
      s.onClose=()=>{editingFilters=false;filterDraft=null;++filterRequest;cancelPreview()}
      one('.st-primary',s.dialog).textContent=seriesCount(data.total)
    },
    reset:()=>apply(q.sort?{sort:q.sort}:{}),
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
      if (idle()) s.stale()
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
      const results=await Promise.allSettled([ui.call('order.mine').then(r=>s.orders=r.orders),ui.config.features.saved?s.loadSaved():null])
      for (const result of results) if (result.status==='rejected' && result.reason?.code!=='UNAVAILABLE') throw result.reason
    } catch(err) {
      if(err.code==='UNAVAILABLE' && s.live())return s.stale()
      throw err
    }
    if (s.live() && !s.isOpen() && !composing && seq===token && normalize(input.value)===normalize(q.q)) return apply(q,depth,'refresh')
  }
  s.abort.signal.addEventListener('abort',()=>{
    labels?.disconnect()
    clearTimeout(timer); cancelPreview()
    area.classList.remove('st-stale')
  },{once:true})
  draw()
  if (stale && sameQuery && Date.now()-cached.stamp<30000) {
    one('.st-error',area).textContent='Проверяем наличие…'
    s.run(s.checkStock)
  }
}
