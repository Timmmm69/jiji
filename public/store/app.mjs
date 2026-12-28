import { materials } from './art.mjs'
import { components } from './components.mjs'
import { basket, currentPath } from './model.mjs'
import { catalog } from './catalog.mjs'
import { item } from './item.mjs'
import { cart, orders, order } from './checkout.mjs'
import { help, setup, saved } from './account.mjs'
import { bindLayout, controlsFor } from './interaction.mjs'

const screens = {catalog,item,cart,orders,order,saved,help,
  invite: async s => (await import('./account.mjs')).invite(s)}
const home = '#/catalog'

export async function start(root, ui) {
  const scope = JSON.stringify([ui.installId,ui.surface,ui.actor.id])
  const storage = basket(scope)
  const lifecycle = new AbortController()
  const listen = (obj,event,fn) => obj?.addEventListener(event,fn,{signal:lifecycle.signal})
  const draft = {contact:'', catalog:null, tab:'favorites', scope}
  let current, toastTimer, modal, afterClose, lastHash
  history.scrollRestoration = 'manual'
  const local=ui.mode==='local'
  root.className = local?'st st-local':'st'
  root.innerHTML = (local?'':materials())+'<div class="st-wrap"></div><div class="st-footer"></div><div class="st-toast" role="status" hidden></div><dialog aria-labelledby="st-modal-title"></dialog>'
  const area = root.querySelector('.st-wrap'), footer=root.querySelector('.st-footer')
  const toast = root.querySelector('.st-toast'), dialog=root.querySelector('dialog')
  const layout = bindLayout(root,footer,listen,lifecycle.signal)
  listen(root,'input',e=>{
    if (!e.target.matches('input[type=range],input[type=search],[data-filter-query]')) {
      e.target.closest('form,dialog')?.setAttribute('data-edited','')
    }
    if (current) queueMicrotask(()=>controlsFor(current))
  })
  const state = () => history.state?.scope===scope ? history.state : {}
  const save = fields => history.replaceState({...state(),...fields,scope},'')
  function remember() {
    if (!current?.live() || modal || location.hash!==lastHash || !current.rendered) return
    const active=document.activeElement
    const link=active?.closest('a')?.getAttribute('href')
    if (current.page!=='catalog') {
      save({scroll:scrollY,returnLink:link})
      return
    }
    const list = [...area.querySelectorAll('[data-series]')]
    const index = list.findIndex(el=>el.getBoundingClientRect().bottom>0)
    const top = list[index]
    save({scroll:scrollY,anchor:top?.dataset.series,offset:top?.getBoundingClientRect().top,
      index,focus:active?.closest('[data-series]')?.dataset.series,heart:active?.matches('.st-heart'),searchFocus:active?.id==='st-search'})
  }
  function restore(record) {
    const list = [...area.querySelectorAll('[data-series]')]
    const find = id=>list.find(el=>el.dataset.series===id)
    const card = find(record.anchor) || list[Math.min(record.index,list.length-1)]
    if (record.searchFocus) area.querySelector('#st-search')?.focus({preventScroll:true})
    else if (record.focus) (find(record.focus)||card)?.querySelector(record.heart?'.st-heart':'a')?.focus({preventScroll:true})
    if (card && record.offset!=null) scrollBy(0,card.getBoundingClientRect().top-record.offset)
    else scrollTo(0,record.scroll||0)
  }
  function go(hash,replace=false,fields={}) {
    if (modal) return close(()=>go(hash,replace,fields))
    if (!replace && hash===location.hash && !Object.keys(fields).length) {
      scrollTo(0,0)
      area.querySelector('h1')?.focus({preventScroll:true})
      remember()
      return
    }
    remember()
    const data = {scope,previous:replace?state().previous:location.hash,...fields}
    history[replace?'replaceState':'pushState'](data,'',hash)
    route()
  }
  function open(title,html,cls='') {
    if (modal) return
    remember()
    const previous = document.activeElement
    const target = location.hash
    modal = {previous,target}
    history.pushState({...state(),panel:true,scope},'',target+'?panel')
    dialog.className=cls
    dialog.innerHTML=`<div class="st-modal-head"><h2 id="st-modal-title">${title}</h2>${current.round('close','close')}</div>
      <div class="st-error" role="alert" hidden></div>${html}`
    dialog.showModal()
    controlsFor(current)
    dialog.scrollTop=0
    dialog.querySelector('[data-focus]')?.focus({preventScroll:true})
  }
  function close(next) {
    if (modal?.closing) return
    afterClose=typeof next==='function'?next:null
    if (modal) { modal.closing=true;history.back() }
    else {
      const callback=afterClose
      afterClose=null
      callback?.()
    }
  }
  function pop() {
    if (modal) {
      const {previous,target}=modal
      modal=null
      dialog.close()
      dialog.removeAttribute('data-edited')
      dialog.replaceChildren()
      controlsFor(current)
      previous?.focus({preventScroll:true})
      current.onClose?.()
      current.onClose=null
      const cb=afterClose
      afterClose=null
      if (location.hash===target) { lastHash=target; cb?.(); return }
    }
    if (state().panel) {
      history.replaceState({...state(),panel:false},'',location.hash.split('?')[0])
    }
    route()
  }
  listen(window,'popstate',pop)
  listen(window,'hashchange',()=>{if (!modal && location.hash!==lastHash) pop()})
  listen(dialog,'cancel',e=>{e.preventDefault(); close()})
  listen(dialog,'click',e=>{if(e.target===dialog && (e.clientX<dialog.getBoundingClientRect().left ||
    e.clientX>dialog.getBoundingClientRect().right || e.clientY<dialog.getBoundingClientRect().top ||
    e.clientY>dialog.getBoundingClientRect().bottom)) close()})
  listen(root,'click',e=>{
    const a=e.target.closest('a[href^="#/"]')
    if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button===0) {
      e.preventDefault()
      go(a.getAttribute('href'))
      return
    }
    const btn=e.target.closest('[data-action]')
    if (!btn || btn.disabled) return
    const handler=current.actions[btn.dataset.action]
    if (Object.hasOwn(current.actions,btn.dataset.action)) current.run(()=>handler(btn))
  })
  listen(root,'submit',e=>{
    e.preventDefault()
    const handler = current.forms[e.target.dataset.form]
    if (Object.hasOwn(current.forms,e.target.dataset.form)) current.run(()=>handler(e.target))
  })
  listen(document,'keydown',e=>{
    if (!current?.live() || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key==='/' && !modal && !e.target.matches('input,textarea,select')) {
      const input=area.querySelector('#st-search')
      if (input) { e.preventDefault(); input.focus() }
    }
    if (!modal && e.key==='Escape' && !e.defaultPrevented && ['item','order'].includes(current.page)) current.actions.back()
    if (!modal || e.key!=='Tab') return
    const els=[...dialog.querySelectorAll('button:not(:disabled),a,input:not(:disabled),select,summary,textarea')].filter(el=>el.getClientRects().length)
    const first=els[0],last=els.at(-1)
    if (e.target===(e.shiftKey?first:last)) { e.preventDefault(); (e.shiftKey?last:first)?.focus() }
  })
  function blocked(s,err) {
    if (!['CHANNEL_CLOSED','UNAUTHORIZED','FORBIDDEN'].includes(err.code)) return false
    s.abort.abort()
    if (modal) { modal=null; dialog.close(); dialog.replaceChildren() }
    draft.contact=''; draft.catalog=null;draft.preview=null
    toast.hidden=true
    footer.replaceChildren()
    area.innerHTML=`<p class="st-empty" role="alert">${s.errorText(err)}</p>`
    return true
  }
  async function route() {
    current?.abort.abort()
    toast.hidden=true
    const record=state()
    const abort=new AbortController()
    const s = current = {ui,root,area,dialog,draft,storage,record,abort,...storage.load(),...currentPath(location.hash),
      saved:{favorites:[],searches:[],arrivals:[]},orders:[],actions:{},forms:{},open,close,go,remember,restore,
      layout, haptic:kind=>ui.haptic?.(kind), blocked:err=>blocked(s,err),
      live:()=>!abort.signal.aborted, isOpen:()=>!!modal,save:fields=>{if(s.live()&&!modal)save(fields)},
      on:(obj,event,fn)=>obj?.addEventListener(event,fn,{signal:abort.signal}),
      one:(sel,node=root)=>node.querySelector(sel)}
    lastHash=location.hash
    Object.assign(s,components(s))
    const {t,x,button}=s
    s.navUpdate = ()=>{if (s.live()) footer.innerHTML=s.nav()}
    s.show = (body,extra) => {
      if (!s.live()) return
      area.innerHTML=s.header(extra)+'<div role="alert" class="st-error" hidden></div>'+body
      s.navUpdate()
      controlsFor(s)
      layout()
    }
    s.toast = (html,undo) => {
      if (!s.live()) return
      clearTimeout(toastTimer)
      toast.innerHTML=html+(undo?button('undo',t('undo'),'st-link'):'')
      toast.hidden=false
      s.actions.undo=()=>{toast.hidden=true;return undo?.()}
      toastTimer=setTimeout(()=>toast.hidden=true,undo?7000:3300)
    }
    s.errorText = err => {
      const ref=err.details?.correlationId
      return '<strong>Не удалось выполнить действие</strong> '+(x(ui.t('core.error.'+err.code))||t('unknown'))+
        (typeof ref==='string' ? ' · Код обращения '+x(ref) : '')
    }
    s.error = (message,field) => {
      if (!s.live()) return
      const parent=modal?dialog:area
      const el=parent.querySelector('.st-error')
      if (!el) return
      if (field?.isConnected) {
        parent.querySelector('.st-field-error')?.remove()
        const hint=document.createElement('small')
        hint.id=modal?'st-panel-invalid':'st-invalid'
        hint.className='st-field-error'
        hint.role='alert'
        hint.innerHTML=message
        const previous=field.getAttribute('aria-describedby')?.split(' ').filter(id=>id!==hint.id).join(' ')
        field.setAttribute('aria-invalid','true')
        field.setAttribute('aria-describedby',[previous,hint.id].filter(Boolean).join(' '))
        const host=field.closest('.st-step,label')||field
        host.after(hint)
        field.focus()
        hint.scrollIntoView({block:'nearest'})
        field.addEventListener('input',()=>{
          hint.remove()
          field.removeAttribute('aria-invalid')
          if(previous)field.setAttribute('aria-describedby',previous)
          else field.removeAttribute('aria-describedby')
        },{once:true})
        return
      }
      el.hidden=false
      el.innerHTML=message
      el.scrollIntoView({block:'nearest'})
    }
    s.run = async fn => {
      if (!s.live()) return
      try { return await fn() }
      catch (err) {
        if (!s.live() || blocked(s,err)) return
        s.error(s.errorText(err))
      }
    }
    s.commit = (lines,pending=null,settledKey) => {
      if (!s.live() && !settledKey) return false
      const result=storage.commit(lines,pending,settledKey)
      if (result && result!=='localOnly') {
        s.error(t(result)+(result==='invalidTotal'?'':button('retry',t('refreshCart'),'st-link')))
        return false
      }
      if (result) s.toast(t(result))
      s.lines=lines;s.pending=pending
      controlsFor(s)
      if (settledKey && !pending && !lines.length && s.live()) s.haptic('success')
      if (s.live()) s.navUpdate()
      else if (current.live()) syncCart(true)
      return true
    }
    s.actions.back=()=>state().previous?history.back():go(s.page==='order'?'#/orders':home,true)
    s.actions.close=()=>close()
    s.actions.retry=()=>{remember();return route()}
    setup(s)
    if (!ui.config.features.saved && s.page==='saved') return go(home,true)
    document.title= [s.page==='invite'?'Приглашение':s.raw(s.page==='item'?'catalog':s.page==='order'?'orders':s.page),ui.config.name].join(' · ')
    s.show(`<p role="status" class="st-loading">${t('loading')}</p><div class="st-grid st-skeleton" aria-hidden="true">${'<div><i></i><i></i></div>'.repeat(4)}</div>`)
    scrollTo(0,0)
    try {
      const deps=[]
      // Don't hold the shelf hostage to secondary data. Unknown favorite state
      // disables hearts until confirmed, but never hides a channel revocation.
      const optional = (read,fail) => read.catch(err=>{
        if (!s.live() || blocked(s,err)) return
        fail?.()
      })
      if (['catalog','item','saved'].includes(s.page) && ui.config.features.saved) {
        if (s.page==='saved') deps.push(s.loadSaved())
        else {
          s.savedLoading=true
          const refresh = async () => {
            await s.loadSaved()
            if (!s.live()) return
            s.savedLoading=false
            s.savedFailed=false
            for (const el of area.querySelectorAll('.st-heart[aria-busy=true]')) {
              const on=s.saved.favorites.some(v=>v.id===el.dataset.id)
              el.disabled=false
              el.removeAttribute('aria-busy')
              el.setAttribute('aria-pressed',String(on))
              el.setAttribute('aria-label',s.raw(on?'unfavorite':'favorite',{title:el.dataset.title}))
              el.innerHTML=s.heartIcon(on)
            }
            s.savedReady?.()
          }
          s.actions.retryFavorites=()=>s.once('retryFavorites',refresh)
          optional(refresh(),()=>{s.savedFailed=true;s.savedReady?.()})
        }
      }
      if (['catalog','orders'].includes(s.page)) {
        const read=ui.call('order.mine').then(r=>{
          if (!s.live()) return
          s.orders=r.orders
          const box=s.one('.st-orders',area)
          if (box) box.innerHTML=s.activeOrder()
          s.navUpdate()
        })
        if (s.page==='catalog') optional(read)
        else deps.push(read)
      }
      s.ready=Promise.all(deps)
      // Each screen joins its own reads with ready. A failed web recheck can
      // then restore the in-memory list with an explicit stale indicator.
      await screens[s.page](s)
      if (!s.live()) return
      s.rendered=true
      if (s.page==='catalog') restore(record)
      else if (record.scroll!=null) scrollTo(0,record.scroll)
      const target=record.returnLink && [...area.querySelectorAll('a')].find(a=>a.getAttribute('href')===record.returnLink)
      if (target) target.focus({preventScroll:true})
      else if (!record.focus && !record.searchFocus) {
        const h=area.querySelector('h1')
        h?.setAttribute('tabindex','-1')
        h?.focus({preventScroll:true})
      }
    } catch(err) {
      if (!s.live() || blocked(s,err)) return
      const missing=err.code==='NOT_FOUND'
      const msg=missing?t(s.page==='order'?'orderMissing':'unavailable'):s.errorText(err)
      s.show(`<div class="st-empty" role="alert"><h1>${msg}</h1>${missing?s.link(home,t('returnCatalog'),'st-primary'):button('retry',t('retry'),'st-primary')}</div>`)
    }
  }
  function syncCart(settled=false) {
    if (!current?.live()) return
    if (current.page==='cart') {
      if (settled) return route()
      current.cartChanged?.()
      return
    }
    Object.assign(current,storage.load())
    current.navUpdate()
    current.cartChanged?.()
  }
  listen(window,'storage',e=>{if (e.key===storage.name || e.key===null) syncCart()})
  // The local buyer and seller may be visible side by side. Reuse the same
  // revision and stock guards as a foreground refresh without polling other modes.
  if (local) {
    const timer=setInterval(()=>{
      const s=current
      if (document.hidden || modal || !s?.live() || !s.rendered || s.pending ||
          document.activeElement?.matches('input,textarea,select')) return
      const refresh=s.page==='catalog'?s.checkStock:['cart','item'].includes(s.page)?s.recheck:null
      if (refresh) s.run(()=>s.once('stock',refresh))
    },15000)
    lifecycle.signal.addEventListener('abort',()=>clearInterval(timer),{once:true})
  }
  if (!local) {
    // The platform signals low quota. Avoid background reads then and never
    // interrupt edits, keyboard navigation or an outstanding order.
    const timer=setInterval(()=>{
      const s=current
      if (document.hidden || ui.reduce || modal || !s?.live() || !s.rendered || s.pending ||
        document.activeElement?.matches('input,textarea,select') || !['catalog','item'].includes(s.page)) return
      const update=s.page==='catalog'?s.checkStock:s.recheck
      if (update) s.run(()=>s.once('stock',update))
    },120000)
    lifecycle.signal.addEventListener('abort',()=>clearInterval(timer),{once:true})
  }
  listen(document,'visibilitychange',()=>{
    if (document.hidden || modal || !current?.live()) return
    const s=current
    s.run(async()=>{
      try { await ui.refresh() } catch (err) {
        if (err.code==='UNAVAILABLE' && s.live() && s.stale) return s.stale()
        throw err
      }
      if (JSON.stringify([ui.installId,ui.surface,ui.actor.id])!==scope) return location.reload()
      if (s.live() && !modal) await s.recheck?.()
    })
  })
  listen(window,'offline',()=>current?.stale?.())
  listen(window,'scrollend',remember)
  listen(window,'pagehide',remember)
  const demo=document.getElementById('shop-demo')
  if (demo && ui.mode==='demo') demo.textContent=ui.t('store.demo')
  if (!location.hash || location.hash.endsWith('?panel')) {
    history.replaceState({...state(),panel:false,scope},'',location.hash.split('?')[0]||home)
  }
  await route()
  return ()=>{clearTimeout(toastTimer);current.abort.abort();lifecycle.abort();root.replaceChildren()}
}
