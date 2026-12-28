import {icon} from './art.mjs'
import {pathOf} from './model.mjs'
import {engage,channels,receiving,notificationOptions} from './engagement.mjs'
export {invite} from './engagement.mjs'

export const answers = pages => pages.filter(p=>p.body?.trim())
export function setup(s) {
  const {ui,t,x,raw,button,link,dialog,one,draft}=s
  const web=ui.surface==='web' || s.local
  const busy=new Set()
  s.once=async (name,task)=>{
    if (busy.has(name)) return
    busy.add(name)
    try { return await task() } finally { busy.delete(name) }
  }
  let revision=0
  engage(s)
  s.loadSaved=async()=>{
    const ticket=++revision
    const data=await ui.call('saved.list')
    if (s.live() && ticket===revision) s.saved=data
  }
  s.actions.menu=()=>s.open(t('menu'),`<div class="st-menu">
    ${link('#/help',icon('help')+t('menuHelp')+icon('next'))}
    ${s.accountMenu?.()||''}
    ${web&&!s.local?button('recovery',icon('key')+t('recovery')+icon('next')):''}
    </div>${contact(s)}`)
  s.actions.recovery=()=>{
    const show=()=>s.open(t('recovery'),`<p>${t('recoveryInfo')}</p>
      <div class="st-code">${button('issueCode',t('issueCode'),'st-secondary')}</div>
      <form data-form="restore" class="st-stack"><h3>${t('restore')}</h3><p>${t('restoreInfo')}</p>
      <label>${t('recoveryToken')}<input type="password" name="token" maxlength="512" autocomplete="off"></label>
      <button class="st-primary">${t('restoreConfirm')}</button></form>`)
    if (web && !s.local) s.isOpen()?s.close(show):show()
  }
  s.actions.issueCode=()=>s.once('issue',async()=>{
    const box=one('.st-code',dialog)
    const {token}=await ui.call('auth.recovery')
    if (!box.isConnected) return
    box.innerHTML=`<p>${t('tokenWarning')}</p><input readonly aria-label="${t('recoveryToken')}" value="${x(token)}">${button('copyCode',icon('copy')+t('copy'),'st-link')}`
  })
  s.forms.restore=form=>s.once('restore',async()=>{
    const field=form.elements.token
    if (!field.value.trim()) return s.error(t('tokenRequired'),field)
    await ui.call('auth.restore',{token:field.value.trim()})
    draft.contact=''
    history.replaceState(null,'','#/orders')
    location.reload()
  })
  s.copy=async (value,btn)=>{
    try {
      await navigator.clipboard.writeText(value)
      if(!btn.isConnected||btn.dataset.copied)return
      const children=[...btn.childNodes]
      btn.dataset.copied='yes'
      btn.textContent=raw('copied')
      setTimeout(()=>{btn.replaceChildren(...children);delete btn.dataset.copied},2000)
    }
    catch {
      const field=document.createElement('textarea')
      field.readOnly=true; field.value=value;field.setAttribute('aria-label',raw('copy'))
      btn.after(field);field.select()
      s.error(t('manualCopy'))
    }
  }
  s.actions.copyCode=btn=>s.copy(one('.st-code input',dialog).value,btn)
  s.actions.copyContact=btn=>s.copy(ui.config.contact,btn)
  function favorite(id,active) {
    return s.once('fav:'+id,async()=>{
      await ui.call('saved.favorite',{variantId:id,active})
      await s.loadSaved()
      if (!s.live()) return
      if (s.page==='saved') {
        const index=[...s.area.querySelectorAll('.st-heart')].findIndex(el=>el.dataset.id===id)
        s.drawSaved()
        const hearts=s.area.querySelectorAll('.st-heart')
        const next=hearts[Math.min(index,hearts.length-1)] || one('[data-tab][aria-pressed=true]',s.area)
        next?.focus({preventScroll:true})
      }
      else for(const el of s.area.querySelectorAll('.st-heart')) {
        if (el.dataset.id!==id) continue
        const title=el.closest('article,.st-item')?.querySelector('h2,h1')?.textContent||''
        const name=el.closest('article,.st-item')?.querySelector('.st-label')?.textContent||''
        el.setAttribute('aria-pressed',String(active))
        el.setAttribute('aria-label',raw(active?'unfavorite':'favorite',{title:title+' · '+name}))
        el.innerHTML=icon('saved',active)
      }
      s.toast(t(active?'favoriteAdded':'favoriteRemoved'),active?null:()=>favorite(id,true))
    })
  }
  s.actions.favorite=el=>favorite(el.dataset.id,el.getAttribute('aria-pressed')!=='true')
  s.saveSearch=(query,id,variant)=>{
    const {sort,inStock,limit,offset,...criteria}=query
    if (!Object.values(criteria).some(v=>v!=null && v!=='')) return s.error(t('criteriaRequired'))
    const old=s.saved.searches.find(row=>row.id===id)
    s.open(t(id?'editSearch':'saveSearch'),`<form data-form="save" class="st-stack">
      <b>${x(s.describe(criteria,variant))}</b><p>${t('savedInfo')}</p>
      ${web?'':`<label class="st-check"><input type="checkbox" name="notify" ${old?.notify?'checked':''}>${t('notification')}</label>`}
      ${web?'':notificationOptions(s,old)}
      <button class="st-primary">${t(id?'saveEdit':'saveSearch')}</button></form>`)
    s.forms.save=form=>s.once('save',async()=>{
      const p={query:criteria}
      if (id) Object.assign(p,{id,revision:old?.revision})
      if (!web) Object.assign(p,{notify:form.elements.notify.checked,cadence:form.elements.cadence.value,once:form.elements.once.checked})
      const {existing,search}=await ui.call('saved.save',p)
      if (!form.isConnected) return
      draft.tab='searches'
      s.close(()=>{
        s.save({edit:null})
        s.go('#/saved',false,{tab:'searches',highlight:search.id,flash:existing&&!id?'existingSearch':'savedSearch'})
      })
    })
  }
}

function contact(s) {
  const {ui,t,x,button}=s
  if (s.local) return ''
  return `<div class="st-contact"><h3>${t('shopContact')}</h3>
    <b>${x(ui.config.contact)||t('noContact')}</b><p>${x(ui.config.hours)}</p>
    ${channels(s)}${ui.config.contact?button('copyContact',icon('copy')+t('copyContact'),'st-link'):''}</div>`
}
export function help(s) {
  const {ui,t,x,button}=s
  const pages=answers(ui.config.pages)
  s.show(`<div class="st-narrow"><div class="st-row"><h1>${t('menuHelp')}</h1>
    ${pages.length?button('expand',t('expand'),'st-link'):''}</div>
    ${receiving(s)}${!s.local&&ui.config.fulfillment?'<h2>Правила магазина</h2>':''}
    ${pages.map(p=>`<details class="st-topic"><summary>${x(p.title)}</summary><p>${x(p.body)}</p></details>`).join('') || t('emptyHelp')}
    ${contact(s)}${ui.surface==='web'&&!s.local?button('recovery',icon('key')+t('recovery'),'st-secondary'):''}</div>`)
  s.actions.expand=el=>{
    const topics=[...s.area.querySelectorAll('.st-topic:not([hidden])')]
    const open=topics.some(d=>!d.open)
    topics.forEach(d=>d.open=open)
    el.innerHTML=t(open?'collapse':'expand')
  }
}

export async function saved(s) {
  await s.ready
  if(!s.live())return
  const {ui,t,x,button,link,draft,record}=s
  const tabKeys=['favorites','searches','arrivals']
  if(ui.surface==='mini'&&window.__jijiArrivals){draft.tab='arrivals';window.__jijiArrivals=false}
  if (tabKeys.includes(record.tab)) draft.tab=record.tab
  const web=ui.surface==='web' || s.local
  function searchRow(row) {
    const {id,query,variant,paused,count,notify}=row
    const field=`data-id="${x(id)}"`
    return `<article class="st-row-card" data-search="${x(id)}">
      <h2>${x(s.describe(query,variant))}</h2>
      <p>${paused?t('paused'):count?t('matches',{count}):t('noMatch')}</p>
      ${!web&&notify?`<p>${row.once?'Одно сообщение · ':''}${row.cadence==='daily'?'Раз в день в 18:00':row.cadence==='daytime'?'С 09:00 до 21:00':'В любое время'} · ${x(ui.config.timezone)}</p>`:''}
      ${row.preview?.length?`<details class="st-topic"><summary>В наличии сейчас</summary>${row.preview.map(v=>link(pathOf(v),x(v.title+' · '+v.label)+' · '+s.money(v.price),'st-link')).join('')}</details>`:''}
      <div class="st-buttons">
      ${button('view',t('viewResults'),'st-primary',field)}
      ${button('edit',t('change'),'st-secondary',field)}
      ${button('pause',t(paused?'resumeSearch':'pause'),'st-link',field)}
      ${web?'':button('notify',t(notify?'notifyOff':'notifyOn'),'st-link',field)+button('frequency','Частота сообщений','st-link',field)}
      ${button('deleteSearch',icon('trash')+t('remove'),'st-link',field)}</div></article>`
  }
  function arrivalRow(a) {
    const matches=s.saved.searches.filter(r=>a.searches.includes(r.id))
    return `<article class="st-row-card">
      <small>${a.query?'По предпочтениям':t(a.kind==='new'?'newArrival':'restock')} · ${x(s.date(a.at))}</small>
      ${!web?`<div class="st-thumb">${s.artwork(a.variant)}</div>`:''}
      <h2>${x(a.variant.title)} · ${x(a.variant.label)}</h2>
      ${a.query?`<p>${x(s.describe(a.query))}</p>`:''}
      ${matches.map(r=>`<p>${t('because',{label:s.describe(r.query,r.variant)})}</p>`).join('')}
      <div class="st-row"><b>${s.money(a.variant.price)}</b>${s.stock(a.variant)}${link(pathOf(a.variant),t('viewResults'),'st-secondary')}</div></article>`
  }
  s.drawSaved=()=>{
    if(!s.live())return
    const {favorites,searches,arrivals,picks=[]}=s.saved
    const suggestions=picks.filter(p=>!arrivals.some(a=>a.variant.id===p.variant.id))
    const emptyArrivals=()=>web?s.empty('watch','arrivalEmpty','arrivalInfo'):
      `<div class="st-empty"><h2>${!searches.length&&!s.saved.profile?'Настройте подборку':!s.saved.profile&&searches.every(r=>r.paused)?'Все поиски на паузе':'Новых совпадений пока нет'}</h2>
      <p>${s.saved.profile?'Здесь появятся подходящие новинки за последние семь дней.':'Сохраните запрос в каталоге или укажите предпочтения.'}</p>
      ${searches.length?button('tab','Проверить поиски','st-secondary','data-tab="searches"'):link('#/catalog',t('returnCatalog'),'st-primary')}</div>`
    const tab=draft.tab
    s.save({tab})
    s.show(`<h1>${t('saved')}</h1>
      <div class="st-tabs" role="group" aria-label="${t('saved')}">${tabKeys.map(k=>button('tab',t(k)+' <small>'+(s.saved[k].length+(k==='arrivals'?suggestions.length:0))+'</small>',
        'st-category',`data-tab="${k}" aria-pressed="${k===tab}"`)).join('')}</div>
      ${tab==='favorites'?favorites.length?s.grid(favorites):s.empty('saved','favoritesEmpty','favoritesInfo'):
        `<div class="st-narrow">${tab==='searches'?
          `<div class="st-buttons">${button('newSearch','Добавить поиск','st-secondary')}</div>${s.botState?.()||''}`+
          (searches.map(searchRow).join('')||s.empty('bookmark','searchesEmpty','searchesInfo')):
          (web?'':button('preferences','Мои предпочтения','st-secondary'))+
          (arrivals.map(arrivalRow).join('')+suggestions.map(p=>arrivalRow({...p,searches:[]})).join('')||emptyArrivals())}</div>`}`)
  }
  const get=el=>s.saved.searches.find(r=>r.id===el.dataset.id)
  const update=(el,field)=>s.once(el.dataset.id,async()=>{
    const row=get(el)
    await ui.call('saved.update',{id:row.id,revision:row.revision,[field]:!row[field]})
    await s.loadSaved()
    if(!s.live())return
    s.drawSaved()
    const target=[...s.area.querySelectorAll('[data-action]')].find(n=>n.dataset.id===row.id && n.dataset.action===el.dataset.action)
    target?.focus({preventScroll:true})
  })
  Object.assign(s.actions,{
    newSearch:()=>s.go('#/catalog',false,{query:{},searchFocus:true}),
    frequency:el=>{
      const r=get(el)
      s.open('Настройки поиска',`<form data-form="frequency" class="st-stack">${notificationOptions(s,r)}
      <button class="st-primary">Сохранить</button></form>`)
      one('details',s.dialog).open=true
      s.forms.frequency=form=>s.once('frequency',async()=>{
        await ui.call('saved.update',{id:r.id,revision:r.revision,once:form.elements.once.checked,cadence:form.elements.cadence.value})
        await s.loadSaved()
        if(s.live())s.close(()=>s.drawSaved())
      })
    },
    tab:el=>{draft.tab=el.dataset.tab;s.save({scroll:0,returnLink:null});s.drawSaved();s.one('[data-tab][aria-pressed=true]').focus()},
    view:el=>{const r=get(el);s.go(r.variant?pathOf(r.variant):'#/catalog',false,{query:r.query,depth:16})},
    edit:el=>{
      const r=get(el)
      s.go('#/catalog',false,{edit:r.id,depth:16,query:r.query})
    },
    pause:el=>update(el,'paused'),notify:el=>update(el,'notify'),
    deleteSearch:el=>{
      const r=get(el)
      s.open(t('deleteSearch'),`<p>${x(s.describe(r.query,r.variant))}</p>
        <p>${t('deleteInfo')}</p>${button('removeSearch',t('remove'),'st-primary')}`)
      s.actions.removeSearch=btn=>s.once('remove',async()=>{
        await ui.call('saved.delete',{id:r.id,revision:r.revision})
        await s.loadSaved()
        if (!s.live()) return
        const done=()=>{s.drawSaved();s.toast(t('searchDeleted'));s.one('[data-tab][aria-pressed=true]')?.focus({preventScroll:true})}
        if (btn.isConnected) s.close(done)
        else if (!s.isOpen()) done()
      })
    }
  })
  s.drawSaved()
  if (record.flash) {
    s.toast(t(record.flash))
    const target=[...s.area.querySelectorAll('[data-search]')].find(el=>el.dataset.search===record.highlight)
    target?.scrollIntoView({block:'nearest'})
    s.save({flash:null,highlight:null})
  }
  s.recheck=async()=>{await s.loadSaved();s.drawSaved()}
}
