import {icon} from './art.mjs'
import {normalize} from './normalize.mjs'
import {pathOf,merge,unitPrice,priceInput} from './model.mjs'
import {hasPhoto,gallery,bindGallery} from './gallery.mjs'
import {deliveryInfo} from './fulfillment.mjs'

export function shareAddress(v,bot,location) {
  const route=pathOf(v)
  if (/^[a-z0-9_]{5,32}$/i.test(bot || '') && /^#\/item\/[\w-]{1,128}\/[\w-]{1,128}$/.test(route)) {
    const token=btoa(route).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
    return 'https://t.me/'+bot+'?startapp='+token
  }
  return location.origin+location.pathname+route
}

export function codeLabel(v) {
  if (v.sku) return 'Артикул '+v.sku
  const code=v.variantCode
  if (!code) return ''
  return 'Код варианта '+(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(code)?code.slice(0,8)+'…':code)
}

export async function item(s) {
  const {ui,t,x,button,one,link,area}=s
  const {coverId,measurement,variantName}=ui.localStore ?? {}
  const fetchItem=id=>ui.call('catalog.item',{seriesId:s.id,...(id?{variantId:id}:{})})
  const cached=s.draft.preview
  delete s.draft.preview
  if (!s.local && cached?.v.id===s.variantId && cached?.v.seriesId===s.id &&
      cached?.version===ui.config.version && Date.now()-cached.stamp<30000) {
    const preview=cached.v
    s.show(`<article class="st-item"><div class="st-art">${s.artwork(preview)}</div>
      <div class="st-summary"><h1>${x(preview.title)}</h1><p>${x(preview.label)}</p>
      <p class="st-loading" role="status">${t('refreshing')}</p></div></article>`)
  }
  let data
  try { data=await fetchItem(s.variantId) }
  catch (error) {
    if (!s.live() || !s.variantId || error.code!=='NOT_FOUND') throw error
    const rest=await fetchItem()
    if (!s.live()) return
    const other=rest.variants.filter(o=>o.free>0)
    if (!other.length) throw error
    s.show(`<section class="st-narrow"><h1>${t('unavailable')}</h1><p>Выберите другой вариант серии «${x(other[0].title)}».</p>
      <div class="st-choices">${other.map(o=>link(pathOf(o),x(o.label)+' · '+s.money(o.price)+' '+s.stock(o),'st-option')).join('')}</div>
      ${link('#/catalog',t('returnCatalog'),'st-link')}</section>`)
    return
  }
  if(!s.live())return
  let variants=data.variants, v=variants.find(o=>o.id===data.selectedId),seq=0
  let stale=false,loadedAt=Date.now(),changing=false,checking=false
  let observer,resize
  const syncPhotos=s.local?null:bindGallery(s,()=>v)
  s.savedReady=()=>{
    const alert=one('.st-auxiliary',area)
    if (alert) alert.innerHTML=s.savedFailed?'Не удалось проверить избранное. '+button('retryFavorites',t('retry'),'st-link'):''
  }
  s.abort.signal.addEventListener('abort',()=>{observer?.disconnect();resize?.disconnect()},{once:true})
  function observeBuy() {
    observer?.disconnect()
    resize?.disconnect()
    const form=one('.st-buy',area),bar=one('.st-floating',area)
    if (!bar || !form || typeof IntersectionObserver!=='function') return
    const sync=()=>{
      const qty=one('input',form)?.value
      one('small',bar).textContent=v.label+' · '+qty+' шт.'
      const total=v.price*Number(qty)
      one('b',bar).textContent=Number.isSafeInteger(total) && total>0?ui.money(total):ui.money(v.price)
    }
    form.oninput=sync
    sync()
    const observe=()=>{
      observer?.disconnect()
      const nav=one('.st-footer').offsetHeight
      const top=one('.st-head')?.offsetHeight || 0
      observer=new IntersectionObserver(([entry])=>{
        if (!form.isConnected) return
        bar.hidden=entry.isIntersecting && entry.intersectionRatio>=.9
        s.layout()
      },{rootMargin:'-'+top+'px 0px -'+nav+'px 0px',threshold:[0,.9]})
      observer.observe(one('button.st-primary',form))
    }
    resize=new ResizeObserver(observe)
    resize.observe(one('.st-footer'))
    observe()
  }
  const selectionTitle=()=>s.local?variantName(v):t('variants')
  function choices(list) {
    return `<div class="st-choices" role="group" aria-label="${selectionTitle()}">${list.map(o=>
      button('select',`<span>${o.id===v.id?icon('done'):''}${x(o.label)}</span>${s.local?
      `<span class="st-quote"><b>${s.money(o.price)}</b>${s.compactStock(o)}</span>`:
      `<span class="st-quote"><b>${s.money(o.price)}</b>${s.stock(o)}</span>`}`,
        'st-option',`aria-pressed="${v.id===o.id}" data-id="${x(o.id)}"`)).join('')}</div>`
  }
  function draw(added=false,qty=1) {
    const category=ui.config.categories.find(c=>c.id===v.categoryId)
    const count=s.lines.find(l=>l.variantId===v.id)?.qty||0
    const max=Math.min(100000,v.free)-count
    document.title=v.title+' · '+ui.config.name
    const ready=v.free && max>0 && !s.pending
    const code=v.sku || v.variantCode
    const sku=!s.local && code?button('copySku',x(codeLabel(v))+' '+icon('copy'),'st-code-link',
      'title="'+x(code)+'" aria-label="Скопировать '+(v.sku?'артикул ':'код варианта ')+x(code)+'"'):''
    const fields=(category?.fields || []).filter(f=>v.attrs[f.id])
    const facts=list=>list.length?`<dl>${list.map(f=>
      `<div><dt>${x(f.title)}</dt><dd>${s.local?x(measurement(v.attrs[f.id],f)):x(v.attrs[f.id])+(f.unit && /^\d+([.,]\d+)?$/.test(v.attrs[f.id])?' '+x(f.unit):'')}</dd></div>`).join('')}</dl>`:''
    const key=fields.filter(f=>s.local || f.filter || variants.some(o=>o.attrs[f.id]!==v.attrs[f.id]))
    const secondary=fields.filter(f=>!key.includes(f))
    const description=v.description?.trim() || ''
    const text=description.length>145 ? `<p class="st-desc">${x(description.slice(0,145).replace(/\s+\S*$/,''))}…</p>
      ${button('description','Читать полностью','st-link','aria-expanded="false"')}` : description?`<p>${x(description)}</p>`:''
    s.show(`<article class="st-item${hasPhoto(v)?' st-photographic':''}">
      <div class="st-art">${s.local && coverId(v)?
        button('zoom',s.artwork(v)+icon('search'),'st-zoom','aria-label="Увеличить обложку"'):
        s.local?s.artwork(v):gallery(s,v)+(!hasPhoto(v)?'<small>Иллюстрация</small>':'')}${s.heart(v)}</div>
      <div class="st-summary"><small>${[category?.title,s.local && v.title.toLowerCase().includes(v.brand?.toLowerCase())?null:v.brand].filter(Boolean).map(x).join(' · ')}</small>
        <h1>${x(v.title)}</h1><div class="st-label">${x(v.label)}</div>${sku}
      <div class="st-price"><b>${s.money(v.price)}</b>${s.stock(v)}</div></div>
      <div class="st-detail">
      <div class="st-auxiliary" role="status"></div>
      <h2>${selectionTitle()}</h2>
      ${variants.length<=6?choices(variants):button('choices',t('allVariants',{count:variants.length})+icon('next'),'st-secondary')}
        ${v.note?`<p class="st-condition" role="note"><strong>Особенности варианта «${x(v.label)}»</strong><br>${x(v.note)}
          ${hasPhoto(v) && v.imageScope==='variant'?button('openPhoto','Посмотреть фото варианта','st-link'):''}</p>`:''}
      ${count?`<p>${t('inCart',{qty:count})}</p>`:''}
      ${added?`<div role="status" class="st-added">${icon('done')}${t('added')}</div>`:''}
        <div class="st-buy-error" role="alert" hidden></div>
        <form id="st-add" data-form="add" class="st-buy" novalidate>
          ${ready?`${s.step(qty,max)}<button class="st-primary" ${stale?'disabled':''}>${icon('cart')}${count?'Добавить ещё':t('add')}</button>`:''}
      ${s.pending || count?link('#/cart',t('goCart')+icon('next'),max<=0||s.pending?'st-primary':'st-link'):''}
      ${!v.free && ui.config.features.saved?button('hunt',icon('bookmark')+t('saveSearch'),'st-primary'):''}</form>
      ${!s.local && !v.free && ui.config.features.saved?'<small>Поиск сохранит выбранный вариант. Сохранение не даёт брони и не гарантирует поступление.</small>':''}
        ${ready && !s.local?`<small>Товар остаётся свободным до отправки заявки.</small>
          <div class="st-floating" hidden><div><small></small><b></b></div>
            <button type="submit" form="st-add" class="st-primary" ${stale?'disabled':''}>${count?'Добавить ещё':t('add')}</button></div>`:''}
        ${!s.local && count && v.hasExtras && s.complements?button('complements','Дополнить покупку','st-secondary'):''}
        ${!s.local?`<div class="st-buttons st-social">${button('share','Поделиться','st-link')}${button('ask','Спросить о варианте','st-link')}</div>`:''}
        ${text}${facts(key)}
        ${secondary.length?`<details class="st-topic"><summary>Все характеристики</summary>${facts(secondary)}</details>`:''}
        ${s.local?'':deliveryInfo(s,v)}
      ${s.local && coverId(v)?'<p class="st-note">Обложка общая для серии. Вкус и характеристики указаны отдельно.</p>':''}</div></article>
      ${!v.free && ui.config.features.alternatives?`<div class="st-alts"><h2>${t('alternatives')}</h2>
        <form data-form="budget" class="st-buttons"><label>${t('budget')}<input inputmode="decimal" name="budget" maxlength="17" value="${priceInput(v.price)}"></label>
      <button class="st-secondary">${t('showSearch')}</button></form>
      <div role="status" class="st-matches"></div></div>`:''}`)
    if (stale) warn()
    s.savedReady()
    if (!s.local) {
      syncPhotos(changing)
      observeBuy()
      if (!v.free && ui.config.features.alternatives) queueMicrotask(()=>{
        if (s.live() && !stale) s.run(()=>s.forms.budget(one('[data-form=budget]',area)))
      })
    }
  }
  s.actions.zoom=()=>s.open(x(v.title),s.artwork(v)+`<p>${x(v.label)}</p>`,'st-zoom-dialog')
  s.actions.description=el=>{
    const expanded=el.getAttribute('aria-expanded')==='true'
    const description=v.description.trim()
    one('.st-desc',area).textContent=expanded?description.slice(0,145).replace(/\s+\S*$/,'')+'…':description
    el.setAttribute('aria-expanded',String(!expanded))
    el.textContent=expanded?'Читать полностью':'Свернуть'
  }
  s.actions.copySku=el=>s.copy(v.sku || v.variantCode,el)
  s.actions.complements=()=>s.complements?.(v.id)
  s.actions.ask=()=>{
    const contact=ui.config.contact || ''
    const draft='Здравствуйте! Подскажите, пожалуйста, по товару «'+v.title+'», вариант «'+v.label+'»'+
      (v.sku?' (арт. '+v.sku+')':v.variantCode?' (код варианта '+v.variantCode+')':'')+'. '
    s.open('Спросить о варианте',`<div class="st-stack">
      <label class="st-field">Ваш вопрос<textarea data-focus rows="5" maxlength="1200">${x(draft)}</textarea></label>
      <small>Проверьте текст и отправьте его самостоятельно.</small>
      ${button('copyQuestion','Скопировать вопрос','st-secondary')}
      ${contact?'<p>'+x(contact)+'</p>':'<p>'+t('noContact')+'</p>'}
      ${/^@[a-z0-9_]{5,32}$/i.test(contact)?button('questionLink','Открыть чат в Telegram','st-primary'):''}
      ${link('#/help',t('menuHelp'),'st-link')}</div>`)
  }
  s.actions.copyQuestion=el=>s.copy(one('textarea',s.dialog).value,el)
  s.actions.questionLink=()=>{
    const user=ui.config.contact
    if (!/^@[a-z0-9_]{5,32}$/i.test(user)) return
    const url='https://t.me/'+user.slice(1)+'?text='+encodeURIComponent(one('textarea',s.dialog).value)
    if (window.Telegram?.WebApp?.openTelegramLink) window.Telegram.WebApp.openTelegramLink(url)
    else window.open(url,'_blank','noopener,noreferrer')
  }
  s.actions.share=async()=>{
    const title=v.title+' · '+v.label
    const url=shareAddress(v,ui.config.fulfillment?.bot,location)
    if (window.Telegram?.WebApp?.openTelegramLink && url.startsWith('https://t.me/')) {
      window.Telegram.WebApp.openTelegramLink('https://t.me/share/url?url='+encodeURIComponent(url)+'&text='+encodeURIComponent(title))
      return
    }
    if (navigator.share) {
      try { await navigator.share({title,text:title,url}); return }
      catch (err) { if (err.name==='AbortError') return }
    }
    if (!s.live()) return
    s.open('Поделиться',`<p>${x(title)}</p><p>${x(url)}</p>${button('copyProduct','Скопировать ссылку','st-primary')}`)
    s.actions.copyProduct=el=>s.copy(url,el)
  }
  s.actions.choices=()=>{
    s.open(selectionTitle(),`<input type="search" data-focus aria-label="${t('variantSearch')}" placeholder="${t('variantSearch')}"><div class="st-choice-list">${choices(variants)}</div>`)
    one('input',s.dialog).oninput=e=>{
      const subset=variants.filter(o=>normalize(o.label).includes(normalize(e.target.value)))
      one('.st-choice-list').innerHTML=subset.length?choices(subset):t('noMatch')
    }
  }
  s.actions.select=el=>{
    const change=async()=>{
      if (checking || changing || v.id===el.dataset.id) return
      const selected=variants.find(o=>o.id===el.dataset.id)
      if (!selected) return
      const ticket=++seq
      changing=true
      try {
        if (hasPhoto(selected) && !selected.thumbs) {
          el.setAttribute('aria-busy','true')
          const next=await fetchItem(selected.id)
          if (!s.live() || ticket!==seq) return
          variants=next.variants
          v=variants.find(o=>o.id===next.selectedId)
          loadedAt=Date.now()
          stale=false
        } else v=selected
        history.replaceState(history.state,'',pathOf(v))
        s.haptic?.('selection')
        draw()
        one('.st-option[aria-pressed=true], [data-action=choices]',area)?.focus({preventScroll:true})
      } catch(err) {
        if (!s.live() || ticket!==seq) return
        if (err.code==='NOT_FOUND') return s.actions.retry()
        if (err.code==='UNAVAILABLE') return s.stale()
        throw err
      } finally {
        changing=false
        el.removeAttribute('aria-busy')
      }
    }
    if (s.isOpen()) s.close(()=>s.run(change))
    else return change()
  }
  const buyError=message=>{
    const el=one('.st-buy-error',area)
    if (!el) return s.error(message)
    el.hidden=false
    el.innerHTML=message
    el.scrollIntoView({block:'center'})
  }
  s.forms.add=async form=>{
    const input=one('input',form)
    if (stale || changing || checking || s.pending || !input || !form.isConnected) return
    const result=merge(s.lines,v,Number(input.value))
    if (!/^\d+$/.test(input.value) || result==='invalidQty') return s.error(t('invalidQty',{max:input.dataset.max}),input)
    if (typeof result==='string') return buyError(t(result)+link('#/cart',t('goCart'),'st-link'))
    if (!s.local && Date.now()-loadedAt>30000) {
      checking=true
      const controls=Array.from(area.querySelectorAll('.st-buy button,.st-floating button,.st-buy input')).filter(el=>!el.disabled)
      controls.forEach(el=>el.disabled=true)
      form.setAttribute('aria-busy','true')
      const submit=one('button.st-primary',form)
      const text=submit.innerHTML
      submit.textContent='Проверяем…'
      try {
        if (!await s.recheck(true) || stale || !s.live() || !form.isConnected || s.pending) return
      } finally {
        checking=false
        submit.innerHTML=text
        form.removeAttribute('aria-busy')
        if (!stale) controls.forEach(el=>el.disabled=false)
      }
    }
    if (s.commit(result)) {
      const offscreen=one('.st-floating',area)?.hidden===false
      draw(true)
      s.haptic?.('success')
      if (offscreen) s.toast(t('added')+' · '+x(v.label))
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
    if (!form?.isConnected) return
    const field=form.elements.budget
    const max=unitPrice(field.value)
    if (max==null) return s.error(t('invalidPrice'),field)
    const matches=one('.st-matches',area)
    const ticket=++seq
    matches.innerHTML='<p class="st-loading">Ищем доступные варианты…</p>'
    try {
      const {items}=await ui.call('catalog.alternatives',{variantId:v.id,max})
      if (!s.live()||ticket!==seq)return
      const previous=history.state?.alternatives
      const gone=previous?.source===v.id && previous.max===max && previous.ids.some(id=>!items.some(o=>o.id===id))
      s.save({alternatives:{source:v.id,max,ids:items.map(o=>o.id)}})
      matches.innerHTML=(gone?'<p>Подборка изменилась. Часть вариантов больше не подходит.</p>':'')+
        (items.length?`<p>Те же характеристики в пределах бюджета.</p>${s.grid(items,true)}`:t('noAlternatives')+' Попробуйте изменить бюджет.')
    } catch (err) {
      if (s.live() && ticket===seq && !s.blocked(err)) matches.innerHTML=s.errorText(err)+button('retryBudget',t('retry'),'st-link')
    }
  }
  s.actions.retryBudget=()=>s.forms.budget(one('[data-form=budget]',area))
  function warn(){
    const add=one('.st-buy button.st-primary:not([data-action])',area)
    if(add)add.disabled=true
    const floating=one('.st-floating button',area)
    if(floating)floating.disabled=true
    buyError(t('stale')+button('retry',t('retry'),'st-link'))
  }
  s.stale=()=>{stale=true;++seq;warn()}
  s.cartChanged=()=>{++seq;draw()}
  s.recheck=async(beforeAdd=false)=>{
    if (changing || (checking && !beforeAdd)) return
    const ticket=++seq
    try {
      const fresh=await fetchItem(v.id)
      if(!s.live()||ticket!==seq)return
      loadedAt=Date.now()
      const qty=one('.st-step input')?.value||1
      if (!stale && JSON.stringify(fresh.variants)===JSON.stringify(variants)) {
        if (!s.local && !v.free && ui.config.features.alternatives) await s.forms.budget(one('[data-form=budget]',area))
        return true
      }
      variants=fresh.variants
      const next=variants.find(o=>o.id===v.id)
      if (!next) return s.actions.retry()
      const changed=next.version!==v.version || next.price!==v.price || next.free!==v.free
      v=next
      stale=false
      draw(false,Math.min(Number(qty)||1,Math.max(1,v.free-(s.lines.find(l=>l.variantId===v.id)?.qty||0))))
      if (changed) {
        s.toast(t('changed'))
        if (!s.local) buyError(t('changed')+' · '+s.money(v.price)+' · '+s.stock(v)+'. Проверьте выбор.')
      }
    } catch(err) {
      if (!s.live() || ticket!==seq) return
      if (err.code==='NOT_FOUND') return s.actions.retry()
      if (err.code==='UNAVAILABLE') return s.stale()
      throw err
    }
  }
  draw()
}
