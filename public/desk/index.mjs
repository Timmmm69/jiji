import { h, btn, icon, card, badge, note, field, ask, form, submit } from './ui.mjs'
import { clearProductDrafts } from './products.mjs'

const screens = {
  home:'settings', orders:'orders', products:'desk', register:'sell', menu:'desk',
  intake:'receive', sales:'sell', inspection:'stock', settings:'content', reports:'reports',
  team:'team', audit:'team', inbox:'team', movements:'stock', adjust:'stock'
}
const main = ['home','orders','products','register','menu']
const areas=[['shift',['home','orders','products','register']],['operations',['intake','sales','inspection','reports']],
  ['administration',['settings','team','audit','inbox']]]
function groups(ctx) {
  return areas.map(([label,names])=>{
    const visible=names.filter(k=>allowed(ctx.ui,k))
    return visible.length && h('div',{class:'d-area'},h('h2',null,ctx.t(label)),visible.map(k=>navItem(ctx,k)))
  }).filter(Boolean)
}
export function allowed(ui, key) {
  return Object.hasOwn(screens,key) && !(ui.mode==='local' && key==='inbox') && ui.can(screens[key])
}

export function writer(send) {
  // Keep the exact key for an uncertain result. Never persist passwords or contacts.
  const pending = new Map()
  return async (action,input={})=>{
    const signature = JSON.stringify([action,input])
    const key = pending.get(signature) ?? crypto.randomUUID()
    pending.set(signature,key)
    try {
      const result = await send(action,input,key)
      pending.delete(signature)
      return result
    } catch (e) {
      if (e.code && !['UNAVAILABLE','INTERNAL'].includes(e.code)) pending.delete(signature)
      throw e
    }
  }
}

function login(ctx,accept=false) {
  const {root,ui,t,call}=ctx
  const user=h('input',{required:true,autocomplete:'username',name:'login',autocapitalize:'none'})
  if(ui.mode==='local' && !accept) user.value='owner'
  const secret=h('input',{required:true,type:'password',autocomplete:accept?'new-password':'current-password'})
  const token=h('input',{required:true,autocomplete:'off',type:'password'})
  root.replaceChildren(card(h('div',{class:'d-brand'},icon('mark'),ui.config.name),h('h1',null,t(accept?'accept':'workspace')),
    form(ctx,async()=>{
      const data={login:user.value.trim(),password:secret.value}
      if (accept) data.token=token.value.trim()
      try {
        await call(accept?'auth.accept':'auth.login',data)
        await ctx.reset(true)
      } finally { secret.value=''; token.value='' }
    },field(t('login'),user),accept && field(t('inviteCode'),token),
    field(t(accept?'setPassword':'password'),secret,accept&&t('passwordHint')),submit(t(accept?'accept':'signIn'))),
    btn(t(accept?'signIn':'accept'),()=>login(ctx,!accept),'quiet')))
  const initial=user.value ? secret : user
  initial.focus({preventScroll:true})
}

function navItem(ctx,name,route=name,label=ctx.t(name),count=null) {
  if(name==='register' && ctx.state.cart?.length) count=ctx.state.cart.length
  return h('a',{href:'#/'+route,class:'d-link',
    'aria-current':ctx.section===name || (name==='products'&&['adjust','movements'].includes(ctx.section))?'page':null},
    icon(name),h('span',null,label),count!=null && badge(String(count)))
}

async function show(ctx) {
  const {section,ui,t,root}=ctx
  if (!ui.can('desk')) return login(ctx)
  if (!allowed(ui,section)) return root.append(h('h1',null,t('access')),navItem(ctx,'menu'))
  switch(section) {
    case 'home': return (await import('./home.mjs')).home(ctx)
    case 'menu':
      return root.append(h('h1',null,t('showAll')),h('div',{class:'d-menu'},groups(ctx)),ctx.logout())
    case 'orders': return (await import('./orders.mjs')).orders(ctx)
    case 'products': {
      const {stockActions}=await import('./stock.mjs')
      ctx.stockActions = product=>stockActions(ctx,product)
      return (await import('./products.mjs')).products(ctx)
    }
    case 'intake': {
      const {mount}=await import('../intake/index.mjs')
      if (!ctx.active()) return
      const cleanup=await mount(root,{...ui,call:ctx.call,confirm:ctx.confirm,guard:fn=>ctx.leave=fn})
      if (typeof cleanup==='function') ctx.onDispose(cleanup)
      return
    }
    case 'settings': return (await import('./settings.mjs')).settings(ctx)
    case 'reports': case 'team': case 'audit': case 'inbox':
      return (await import('./management.mjs'))[section](ctx)
    default: return (await import('./stock.mjs'))[section](ctx)
  }
}

export function mount(app,ui) {
  app.classList.add('desk')
  let current, state={}, generation=0, timer, ended=false, lastHash=location.hash
  const t=(key,vars)=>ui.t('desk.'+key,vars)
  const message=h('div',{class:'d-toast',hidden:true,role:'status'})
  function announce(text,alert=false) {
    clearTimeout(timer)
    message.role=alert?'alert':'status'
    message.hidden=false
    message.replaceChildren(h('span',null,text),btn(icon('close'),()=>message.hidden=true,'quiet',{'aria-label':t('close')}))
    if(!alert) timer=setTimeout(()=>message.hidden=true,4000)
  }
  const dispose=()=>{
    app.querySelectorAll('dialog[open]').forEach(d=>d.close())
    current?.cleanups.forEach(fn=>fn())
  }
  const clean=()=>{
    state={}
    message.replaceChildren()
    message.hidden=true
    write=writer(call)
  }
  async function reset(keepRoute=false) {
    clean()
    if(!keepRoute) history.replaceState(null,'',location.pathname)
    return render()
  }
  let checking
  async function checkIdentity() {
    if(checking) return checking
    const previous=ui.actor
    checking=ui.refresh().then(()=>{
      if(ui.actor.id!==previous.id || ui.actor.rights.join()!==previous.rights.join()) {
        clearProductDrafts({installId:ui.installId,actor:previous})
        return reset()
      }
    }).catch(()=>{ announce(t('offline'),true) }).finally(()=>{checking=null})
    return checking
  }
  // A second visible window may never receive visibilitychange. Do not send
  // identities or credentials, only a prompt to revalidate the desk session.
  let sessions
  try {
    sessions=new BroadcastChannel('shop.desk.session')
    sessions.onmessage=()=>checkIdentity()
  } catch { /* The visibility check still works in restricted browsers. */ }
  async function call(...args) {
    try {
      const response=await ui.call(...args)
      if(!ended && ['auth.logout','auth.login','auth.accept'].includes(args[0])) sessions?.postMessage('refresh')
      return response
    }
    catch(e) {
      if((e.code==='UNAUTHORIZED'||e.code==='FORBIDDEN') && ui.can('desk') && !checking) {
        await checkIdentity()
      }
      throw e
    }
  }
  let write=writer(call)
  const go=route=>{
    if(location.hash==='#/'+route) return render()
    location.hash='/'+route
  }
  const logout=()=>btn([icon('signOut'),t('signOut')],()=>current.run(async()=>{
    if((state.edit?.dirty||current.leave?.()) && !await ask(app,t,t('signOut'),t('leave'),t('signOut'),true)) return
    const previous=ui.actor
    await call('auth.logout')
    clearProductDrafts({installId:ui.installId,actor:previous})
    await reset()
  }),'quiet')
  async function render() {
    if(ended) return
    const id=++generation
    dispose()
    const [route,query]=location.hash.replace(/^#\/?/,'').split('?')
    const path=route ? route.split('/').map(s=>{try {return decodeURIComponent(s)} catch{return ''}})
      : [ui.can('settings')?'home':ui.can('orders')?'orders':'settings']
    const section=path[0]
    // A later shortcut from intake must reset any previous warehouse search,
    // even when staff left the warehouse from a detail or edit view.
    if(section!=='products' && state.products) state.products.linked=null
    const signed=ui.can('desk')
    if(!signed) app.style.removeProperty('--nav-height')
    const root=h('div',{class:'d-body d-stack',tabindex:-1})
    const panel=h('div',{class:signed?'d-panel':'d-login'})
    const loading=h('p',{class:'d-loading',role:'status'},t('loading'))
    const active=()=>id===generation&&!ended
    const cleanups=[]
    function error(e) {
      if(!active()) return
      const {field,reason,affected,variable}=e?.details||{}
      const issue=field==='currency' && reason==='in_use'?t('currencyInUse'):t('validation.'+reason)
      const section=typeof field==='string'?field.split('.')[0]:''
      const fieldLabel=section==='pages'?t('help'):t(section)
      announce([ui.t('core.error.'+e?.code)||t('unknown'),fieldLabel,
        reason&&(issue||t('checkText')),variable,affected!=null?t('affected')+' '+affected:null]
        .filter(v=>typeof v==='string' ? v.trim() : Number.isInteger(v)).join(' · '),true)
    }
    let busy=false
    async function run(fn) {
      if(busy || !active()) return
      busy=true
      root.setAttribute('aria-busy','true')
      message.hidden=true
      try { return await fn() } catch(e) { error(e) }
      finally { busy=false; root.removeAttribute('aria-busy') }
    }
    const ctx=current={root,ui,t,go,call,write,run,error,logout,reset,section,path,state,active,cleanups,
      params:new URLSearchParams(query),notify:text=>active()&&announce(text),
      confirm:(...args)=>active()?ask(app,t,...args):false,
      onDispose:fn=>active()?cleanups.push(fn):fn(),redraw:render}
    if(signed) {
      const brand=h('a',{class:'d-brand',href:'#/'},icon('mark'),h('span',null,ui.config.name))
      const primary=ui.actor.role==='editor'?['settings','products','menu']:main
      const nav=h('nav',{class:'d-nav','aria-label':t('nav')},
        h('div',{class:'d-wide'},brand,groups(ctx),h('div',{class:'d-profile'},badge(t(ui.actor.role)),logout())),
        primary.filter(k=>allowed(ui,k)).map(k=>navItem(ctx,k)))
      if(!primary.includes(section) && !['adjust','movements'].includes(section))
        nav.querySelector(':scope > a[href="#/menu"]')?.setAttribute('aria-current','page')
      const skip=btn(t('skipNav'),()=>root.focus(),'d-skip')
      panel.append(skip,nav,h('div',{class:'d-content'},h('header', {class:'d-mobile'},
        brand.cloneNode(true),badge(t(ui.actor.role))),loading,root))
    } else panel.append(loading,root)
    document.title=[ui.t('core.deskTitle'),ui.config.name].filter(Boolean).join(' · ')
    app.replaceChildren(panel,message)
    if(ui.mode==='local') {
      const local=h('div',{class:'d-local'},
        h('strong',null,'Локальный тест'),h('span',null,'Демо-цены без валюты'),
        h('a',{href:'/',target:'_blank',rel:'noopener'},'Открыть витрину',icon('arrow')))
      if(signed) root.before(local)
      else panel.prepend(local)
    }
    root.dataset.section=section
    lastHash=location.hash
    const nav=panel.querySelector('.d-nav')
    if(nav) {
      const observer=new ResizeObserver(()=>{
        const mobile=getComputedStyle(nav).position==='fixed'
        const tall=mobile && Math.max(nav.scrollHeight,nav.offsetHeight)>=Math.floor(window.innerHeight*.34)
        if(!mobile) nav.classList.remove('d-scroll-nav')
        else if(tall || parseFloat(getComputedStyle(nav).fontSize)*16>nav.clientWidth) nav.classList.add('d-scroll-nav')
        if(mobile && nav.classList.contains('d-scroll-nav')) {
          const selected=nav.querySelector(':scope > [aria-current]')
          if(selected && !nav.contains(document.activeElement)) nav.scrollLeft=selected.offsetLeft-(nav.clientWidth-selected.offsetWidth)/2
        }
        app.style.setProperty('--nav-height',mobile?nav.offsetHeight+'px':'.5rem')
      })
      const layout=()=>nav.classList.remove('d-scroll-nav')
      window.addEventListener('resize',layout)
      observer.observe(nav)
      cleanups.push(()=>window.removeEventListener('resize',layout))
      cleanups.push(()=>observer.disconnect())
      // Keep keyboard focus above the bottom bar, including after validation.
      root.addEventListener('focusin',event=>{
        const el=event.target
        if(!el.matches('a,input,textarea,button,summary,select') || el.closest('.d-sticky')) return
        requestAnimationFrame(()=>{
          if(!active() || document.activeElement!==el || !el.matches(':focus-visible')) return
          const bar=root.querySelector('.d-sticky:not([hidden])')
          const edge=bar && getComputedStyle(bar).position==='sticky' ? bar.getBoundingClientRect().top :
            getComputedStyle(nav).position==='fixed' ? nav.getBoundingClientRect().top : innerHeight
          const box=el.getBoundingClientRect()
          if(box.height<edge-16 && (box.bottom>edge-6 || box.top<6)) el.scrollIntoView({block:'center'})
        })
      })
    }
    window.scrollTo(0,0)
    root.focus({preventScroll:true})
    try { await show(ctx) }
    catch(e) {
      if(active()) {
        error(e)
        root.append(btn(t('retry'),render))
      }
    } finally { loading.remove() }
  }
  const navigate=()=>{
    if(current?.leave?.() && !window.confirm(t('intakeLeave'))) {
      history.replaceState(null,'',location.pathname+location.search+lastHash)
      return
    }
    render()
  }
  const guard=e=>{ if(state.edit?.dirty||current?.leave?.()) { e.preventDefault(); e.returnValue=true } }
  window.addEventListener('beforeunload',guard)
  window.addEventListener('hashchange',navigate)
  render()
  return ()=>{ ended=true; sessions?.close(); dispose(); clearTimeout(timer); window.removeEventListener('hashchange',navigate); window.removeEventListener('beforeunload',guard) }
}
