import {icon,cover,logo} from './art.mjs'
import {pathOf,controls,nearest} from './model.mjs'
import {hasPhoto, photoCover, photoTools} from './gallery.mjs'

export function components(s) {
  const {ui} = s, x = ui.escape
  const local = ui.mode==='local'
  const {localCover,measurement,specs,variantCount}=ui.localStore ?? {}
  const raw = (k,vars) => ui.t('store.'+k, vars)
  const t = (k,vars) => x(raw(k,vars))
  const money = p => x(ui.money(p))
  const date = d => new Date(d).toLocaleString('ru-RU',{timeZone:ui.config.timezone,day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',timeZoneName:'short'})
  const button = (action,label,cls='',attrs='') => `<button type="button" class="${cls}" data-action="${action}" ${attrs}>${label}</button>`
  const round = (action,glyph,label=action,attrs='') => button(action,icon(glyph),'st-round',`aria-label="${t(label)}" ${attrs}`)
  const link = (href,label,cls='') => `<a href="${x(href)}" class="${cls}">${label}</a>`
  const stock = v => `<span class="st-stock ${v.free?'':'st-out'}">${v.free===1?t('last'):v.free?t('available',{count:v.free}):t('soldOut')}</span>`
  const category = v => ui.config.categories.find(c=>c.id===v.categoryId)
  const artwork = v => local?localCover(v,x,category(v)):hasPhoto(v) ? photoCover(x,v,true) : cover(v,x)
  const compactStock = v => v.free?`<span class="st-stock"><span class="st-sr">В наличии </span>${x(v.free)} шт.</span>`:stock(v)
  const heartIcon = on => icon('saved',on)
  const heart = v => {
    if (!ui.config.features.saved) return ''
    const on = s.saved.favorites.some(f=>f.id===v.id)
    const title=v.title+' · '+v.label
    const state=s.savedLoading?'disabled aria-busy="true" aria-label="Проверяем избранное"':
      `aria-pressed="${on}" aria-label="${t(on?'unfavorite':'favorite',{title})}"`
    return button('favorite',heartIcon(on),'st-heart',`${state} data-id="${x(v.id)}" data-title="${x(title)}"`)
  }
  const quick = (v,available) => {
    if (!v.free || !available) return ''
    const line=s.lines?.find(l=>l.variantId===v.id)
    const attr=`data-id="${x(v.id)}"`
    const select=available>1 || v.note
    const action=select?'chooseVariant':line?'quickRemove':'quickAdd'
    const label=select?'Выбрать':line?'Убрать · '+line.qty+' шт.':t('add')
    return `<div class="st-quick">${s.pending ? link('#/cart',t('goCart'),'st-secondary') :
      button(action,(select?'':icon(line?'done':'cart'))+label,'st-secondary',attr)}
      <small role="alert" hidden></small></div>`
  }
  const extra = n => 'Ещё '+n+' '+(n%100>=11&&n%100<=14?'вариантов':n%10===1?'вариант':n%10>=2&&n%10<=4?'варианта':'вариантов')
  const card = (v,choose=false,count=0,available=0) => local ? `<article class="st-card" data-series="${x(v.seriesId)}">
    <a href="${x(pathOf(v))}" data-product="${x(v.id)}">
      ${artwork(v)}
      <h2>${x(v.title)}</h2>
      ${specs(v,category(v),x)}
      <span class="st-label">${x(v.label)}</span>
      <span class="st-pricing"><b>${money(v.price)}</b>${compactStock(v)}</span>
      ${count===1?`<span class="st-compare">Подробнее${icon('next')}</span>`:''}
      ${choose?`<span class="st-link">${t('choose')}${icon('next')}</span>`:''}
    </a>${heart(v)}
    ${count>1?button('compare',variantCount(v,count)+icon('next'),'st-compare',`data-id="${x(v.seriesId)}" aria-label="${x(v.title)} · ${variantCount(v,count)}"`):''}
    </article>` : `<article class="st-card" data-series="${x(v.seriesId)}">
    <a href="${x(pathOf(v))}" data-product="${x(v.id)}">
      <span class="st-frame">${hasPhoto(v)?photoCover(x,v,!count):cover(v,x)}
        <small class="st-media-kind">${hasPhoto(v)?v.imageScope==='series'?'Фото серии':'':'Иллюстрация'}</small></span>
      <div class="st-card-title"><h2>${x(v.title)}</h2>
        ${count>1?`<span class="st-count" title="${t('variantCount',{count})}">${extra(count-1)}</span>`:''}</div>
      <span class="st-label">${x(v.label)}</span>
      <span class="st-pricing"><b>${money(v.price)}</b>${stock(v)}</span>
      ${choose?`<span class="st-link">${t('choose')}${icon('next')}</span>`:''}
    </a>${heart(v)}${count?photoTools(v):''}${quick(v,available)}</article>`
  const grid = (items,choose=false) => `<div class="st-grid">${items.map(v=>card(v,choose)).join('')}</div>`
  const empty = (glyph,key,info,actions=link('#/catalog',t('returnCatalog'),'st-primary')) =>
    `<div class="st-empty">${icon(glyph)}<h2>${t(key)}</h2><p>${t(info)}</p>${actions}</div>`
  const label = p => {
    if (local && p.key==='categoryId' && !ui.config.categories.some(c=>c.title===p.label)) return 'Недоступная категория'
    if (local && p.key==='attrs') {
      const field=ui.config.categories.flatMap(c=>c.fields).find(f=>f.id===p.field)
      return [field?.title,measurement(p.value,field)].filter(Boolean).join(' · ')
    }
    return p.label || (['min','max'].includes(p.key)
      ? raw(p.key==='min'?'priceFrom':'priceTo',{price:ui.money(p.value)}) : raw(p.key==='variantId'?'exact':'includeZero'))
  }
  const describe = (query,variant) => controls(query,ui.config.categories)
    .map(p=>p.key==='variantId' && variant ? variant.title+' · '+variant.label : label(p)).join(' · ') || raw('allProducts')
  const nav = () => {
    const count = s.lines.reduce((n,l)=>n+l.qty,0)
    const current = ({item:'catalog',order:'orders'})[s.page] || s.page
    const pages = ['catalog',...(ui.config.features.saved?['saved']:[]),'cart','orders']
    return `<nav class="st-nav" aria-label="${t('nav')}"><div>${pages.map(k=>
      `<a href="#/${k}" ${current===k?'aria-current="page"':''}><span>${icon(k)}${k==='cart' && count?`<b aria-label="${t('orderCount',{count})}">${count}</b>`:''}${k==='orders' && s.unread?.()?'<b class="st-unread" role="img" aria-label="Непрочитанное обновление"></b>':''}</span>${t(k)}</a>`).join('')}</div></nav>`
  }
  const header = (extra='') => `<header class="st-head ${extra?'st-home':''}">
    ${s.page==='catalog'?'':round('back','back')}
    ${link('#/catalog',(local?'<span class="st-mark" aria-hidden="true"></span>':logo(ui.config.logo))+'<span>'+x(ui.config.name)+'</span>','st-wordmark')}
    ${extra}
    ${local?`<div class="st-head-actions">${link('#/help',icon('help')+t('help'),'st-guide')}</div>
      <small class="st-test">Цены демонстрационные · Заявки тестовые</small>`:`
    <div class="st-head-actions">${link('#/help',icon('help')+t('help'),'st-help')}
    ${round('menu','menu')}</div>`}</header>`
  const activeOrder = () => {
    const a = nearest(s.orders), o = a[0]
    if (!o) return ''
    return link('#/order/'+encodeURIComponent(o.id),icon('watch')+
      `<span>${t('orderNumber',{number:o.number})} · ${t(o.status)}${a.length>1?' · '+t('activeOrders',{count:a.length}):''}</span>${icon('next')}`,'st-active')
  }
  const step = (qty,max,key='')=>`<div class="st-step" data-line="${x(key)}">
    ${round('minus','minus','minus',qty<=1?'disabled':'')}
    <input inputmode="numeric" type="text" pattern="[0-9]*" maxlength="6" value="${x(qty)}" data-max="${max}" aria-label="${t('quantity')}">
    ${round('plus','plus','plus',qty>=max?'disabled':'')}</div>`
  return {local,x,raw,t,money,date,button,round,link,card,grid,empty,label,describe,nav,header,activeOrder,step,stock,compactStock,heart,heartIcon,quick,artwork}
}
