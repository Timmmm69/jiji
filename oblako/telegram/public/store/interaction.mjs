// Keep browser geometry separate from Telegram's stable viewport. During rotation
// the latter may describe the *previous* screen until the next bridge event.
export function bindLayout(root, footer, listen, signal) {
  let height = 0, width = 0, typing = false, release, frame
  const measure = () => {
    const viewport = window.visualViewport
    const scaled = viewport && viewport.scale !== 1
    const visible = !scaled && viewport ? viewport.height : innerHeight
    const edit = document.activeElement?.matches('textarea,input:not([type=checkbox]):not([type=radio]),[contenteditable=true]')
    const rotated = width > 0 && Math.abs(width-innerWidth) > 1
    if (!height || rotated) height = innerHeight
    width = innerWidth
    const wasTyping = typing
    if (rotated && wasTyping && edit) {
      // Fall back to the physical short side only during a rotation with an
      // already visible keyboard. Desktop window resizes are not rotations.
      if (matchMedia('(pointer:coarse)').matches) {
        const {width:w,height:h} = screen
        const side = innerWidth > (w+h)/2 ? Math.min(w,h) : Math.max(w,h)
        if (side>visible+80) height = side
      }
    }
    typing = !scaled && (edit || wasTyping) && height-visible > Math.min(80,height*.22)
    if (!typing && !edit) height = visible
    if (!typing || edit) { clearTimeout(release);release=undefined }
    else if (!release) release = setTimeout(() => {
      typing=false; height=0; release=undefined; measure()
    },700)
    const top = scaled ? 0 : (viewport?.offsetTop || 0)
    root.style.setProperty('--vh',visible+'px')
    root.style.setProperty('--vt',top+'px')
    root.style.setProperty('--hidden-bottom',Math.max(0,innerHeight-visible-top)+'px')
    root.classList.toggle('st-typing',!!typing)
    root.style.setProperty('--nav-size',(typing ? 0 : footer.offsetHeight)+'px')
    root.style.setProperty('--buy-height',(root.querySelector('.st-floating:not([hidden])')?.offsetHeight || 0)+'px')
    root.style.setProperty('--header-height',(root.querySelector('.st-head')?.offsetHeight || 0)+'px')
    if (typing && edit) {
      const r = document.activeElement.getBoundingClientRect()
      if (r.bottom > top+visible-6 || r.top < top) document.activeElement.scrollIntoView({block:'center',behavior:'instant'})
    }
  }
  const schedule = () => { cancelAnimationFrame(frame); frame=requestAnimationFrame(measure) }
  const resize = new ResizeObserver(schedule)
  resize.observe(footer)
  resize.observe(root)
  for (const name of ['resize','orientationchange']) listen(window,name,schedule)
  for (const name of ['resize','scroll']) listen(window.visualViewport,name,schedule)
  for (const name of ['focusin','focusout']) listen(document,name,schedule)
  signal.addEventListener('abort',()=>{clearTimeout(release);cancelAnimationFrame(frame);resize.disconnect()},{once:true})
  measure()
  return schedule
}

export function motion() {
  return !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

export function controlsFor(s) {
  if (s.ui.surface !== 'mini' || !s.live()) return
  const dialog = s.isOpen()
  const uncommitted = dialog && (s.dialog.hasAttribute('data-edited') || s.dialog.querySelector('[data-edited]'))
  const dirty = !!(s.pending || s.draft.contact?.trim() || uncommitted ||
    (s.page==='cart' && s.area.querySelector('form[data-edited]')))
  const swipe = dialog || s.page === 'cart' || s.page === 'item'
  window.dispatchEvent(new CustomEvent('shop:controls',{detail:{dirty,swipe}}))
}

// A horizontal movement owns the release, even if no next frame is available.
// Keyboard-generated clicks have detail=0 and are always allowed through.
export function swipeDirection(dx,dy,edge=false) {
  if (Math.abs(dx) < (edge ? 64 : 42) || Math.abs(dx)<=Math.abs(dy)*1.3) return 0
  return dx < 0 ? 1 : -1
}

export function bindSwipes(s,onSlide) {
  let touch, suppress=0
  const listen = (event,handler,options={}) => s.root.addEventListener(event,handler,{...options,signal:s.abort.signal})
  listen('touchstart',e=>{
    touch=null
    suppress=0
    if (e.touches.length!==1 || (window.visualViewport?.scale || 1)>1) return
    const t=e.touches[0]
    const photo=e.target.closest(s.page==='item'?'.st-art [data-slider],.st-pan[data-slider]':'[data-slider]')
    const interactive=e.target.closest('a,button,summary,label,input,select,textarea,[contenteditable]')
    const edge=s.page==='item' && t.clientX<=32 && !interactive && !s.isOpen() && !s.root.classList.contains('st-typing')
    if (!edge && (!photo || photo.dataset.zoomed==='true' || e.target.closest('[data-action=photoStep]'))) return
    touch={id:t.identifier,x:t.clientX,y:t.clientY,edge,photo}
  },{passive:true})
  listen('touchmove',e=>{
    if (!touch) return
    const t=e.touches[0]
    if (e.touches.length!==1 || t.identifier!==touch.id) {touch=null;return}
    const dx=Math.abs(t.clientX-touch.x),dy=Math.abs(t.clientY-touch.y)
    if (Math.max(dx,dy)<8) return
    if (dx<=dy*1.3 || !e.cancelable) {touch=null;return}
    e.preventDefault()
    suppress=Date.now()+600
  },{passive:false})
  listen('touchcancel',()=>{touch=null})
  listen('touchend',e=>{
    const start=touch
    touch=null
    if (!start || e.touches.length || suppress<Date.now()) return
    const t=Array.from(e.changedTouches).find(t=>t.identifier===start.id)
    if (!t) return
    const direction=swipeDirection(t.clientX-start.x,t.clientY-start.y,start.edge)
    if (start.edge) { if (direction===-1) s.actions.back() }
    else if (direction) s.run(()=>onSlide(start.photo,direction))
  },{passive:true})
  listen('click',e=>{
    if (e.detail && Date.now()<suppress) {
      e.preventDefault()
      e.stopImmediatePropagation()
      suppress=0
    }
  },{capture:true})
}
