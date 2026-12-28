import {icon} from './art.mjs'
import {bindSwipes} from './interaction.mjs'

// Product images are validated inline JPEGs from the shop only. Never turn
// a supplier filename, remote URL or SVG markup into an <img> source.
export const safePhoto = src => typeof src==='string' && src.length<=120000 && /^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(src)
export const hasPhoto = v => safePhoto(v.thumb)
const alt = (v,index) => [v.title, v.imageScope==='series'?'общая фотография серии':v.label, 'фото '+(index+1)].join(' · ')
const label = (index,n) => (index+1)+' / '+n

export function photoCover(x,v,detail) {
  return `<span class="st-photo" data-slider="${x(v.id)}" data-index="0">
    <img class="st-cover" alt="${x(alt(v,0))}" decoding="async" ${detail?'src="'+x(v.thumb)+'"':'loading="lazy"'}>
    ${v.imageCount>1?`<span class="st-counter">${label(0,v.imageCount)}</span>`:''}</span>`
}

function arrow(delta) {
  return `<button type="button" data-action="photoStep" data-delta="${delta}" aria-label="${delta>0?'Следующее':'Предыдущее'} фото"
    ${delta===-1?'disabled':''}>${icon(delta===1?'next':'back')}</button>`
}

export function photoTools(v) {
  if (!hasPhoto(v)) return ''
  return `<div class="st-photo-tools">${v.imageCount>1 ? arrow(-1)+arrow(1):''}
    <button type="button" data-action="retryPhoto" hidden>Повторить фото</button></div>`
}

function stepState(parent,index,n) {
  for (const b of parent.querySelectorAll('[data-action=photoStep]')) b.disabled=Number(b.dataset.delta)<0 ? index===0 : index>=n-1
  const number=parent.querySelector('.st-counter')
  if (number) number.textContent=label(index,n)
}

function setSource(img,src,v,index) {
  if (!safePhoto(src)) return false
  img.alt=alt(v,index)
  if (img.getAttribute('src')!==src) img.src=src
  return true
}

export function bindCards(s) {
  let products=new Map()
  const requests=new Map()
  const load=async (photo,index,refresh=false)=>{
    const v=products.get(photo.dataset.slider)
    if (!v || index<0 || index>=v.imageCount) return
    const card=photo.closest('.st-card')
    const retry=card.querySelector('[data-action=retryPhoto]')
    const img=photo.querySelector('img')
    retry.hidden=true
    photo.setAttribute('aria-busy','true')
    const token=Symbol()
    requests.set(photo,token)
    try {
      if (refresh || (index>0 && !v.thumbs?.[index])) {
        const data=await s.ui.call('catalog.item',{seriesId:v.seriesId,variantId:v.id})
        if (!s.live() || !photo.isConnected || requests.get(photo)!==token) return
        const fresh=data.variants.find(item=>item.id===v.id)
        if (!fresh || fresh.version!==v.version) { s.stale?.();return }
        v.thumbs=fresh.thumbs
      }
      img.onload=()=>photo.removeAttribute('aria-busy')
      img.onerror=()=>{
        photo.removeAttribute('aria-busy')
        if (img.hasAttribute('src')) {retry.hidden=false; retry.dataset.index=String(index)}
      }
      if (refresh) img.removeAttribute('src')
      const src=v.thumbs?.[index] || (index===0 && v.thumb)
      if (!setSource(img,src,v,index)) throw new Error('image')
      if (img.complete) photo.removeAttribute('aria-busy')
      if (+photo.dataset.index!==index) s.haptic?.('selection')
      photo.dataset.index=String(index)
      stepState(card,index,v.imageCount)
    } catch (err) {
      if (!photo.isConnected || requests.get(photo)!==token || s.blocked(err)) return
      retry.hidden=false
      retry.dataset.index=String(index)
      if (err.code==='NOT_FOUND') s.stale?.()
    } finally {
      if (requests.get(photo)===token) {
        requests.delete(photo)
        if (img.complete || !retry.hidden) photo.removeAttribute('aria-busy')
      }
    }
  }
  const slide=(photo,delta)=>load(photo,+photo.dataset.index+delta)
  bindSwipes(s,slide)
  const find=el=>el.closest('.st-card').querySelector('[data-slider]')
  s.actions.photoStep=el=>slide(find(el),+el.dataset.delta)
  s.actions.retryPhoto=el=>load(find(el),+(el.dataset.index || find(el).dataset.index),true)
  const observer=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
    for (const {target,isIntersecting} of entries) {
      if (!target.isConnected) continue
      if (isIntersecting) load(target,+target.dataset.index)
      else {
        requests.delete(target)
        target.removeAttribute('aria-busy')
        target.querySelector('img').removeAttribute('src')
        const v=products.get(target.dataset.slider)
        if (v) delete v.thumbs
      }
    }
  },{rootMargin:'320px 0px'}):null
  s.abort.signal.addEventListener('abort',()=>{observer?.disconnect();requests.clear()},{once:true})
  return rows=>{
    observer?.disconnect()
    requests.clear()
    products=new Map(rows.map(({variant})=>[variant.id,variant]))
    for (const photo of s.area.querySelectorAll('.st-card [data-slider]')) {
      if (observer) observer.observe(photo)
      else load(photo,0)
    }
  }
}

export function gallery(s,v) {
  if (!hasPhoto(v)) return s.artwork(v)
  const thumbnails=(v.thumbs || [v.thumb]).map((src,i)=>safePhoto(src)?
    `<button type="button" aria-pressed="${i===0}" data-action="thumbnail" data-index="${i}" aria-label="Показать фото ${i+1}">
      <img src="${s.x(src)}" alt="" width="50" height="50" decoding="async"></button>`:'').join('')
  return `<button type="button" class="st-open-gallery" data-action="openPhoto" aria-label="Увеличить фото">${photoCover(s.x,v,true)}${icon('search')}</button>
    <small>${v.imageScope==='series'?'Общее фото серии':'Фото варианта'}</small>
    <button type="button" class="st-link" data-action="retryPhoto" hidden>Повторить фото</button>
    ${v.imageCount>1?`<div class="st-thumbs" role="group" aria-label="Фотографии варианта">${thumbnails}</div>`:''}`
}

export function bindGallery(s,current) {
  const {one,area,dialog}=s
  let index=0, zoom=1, ticket=0, open=false
  const full=new Map()
  const pending=new Map()
  const draw=(next,sound=true)=>{
    const v=current()
    if (!hasPhoto(v) || next<0 || next>=v.imageCount) return
    const photo=one('.st-art [data-slider]',area)
    if (!photo) return
    const src=v.thumbs?.[next] || (next===0 && v.thumb)
    if (!safePhoto(src)) return
    if (index!==next && sound) s.haptic?.('selection')
    index=next
    photo.dataset.index=String(index)
    stepState(photo,index,v.imageCount)
    for (const button of area.querySelectorAll('.st-thumbs button')) button.setAttribute('aria-pressed',String(+button.dataset.index===index))
    const retry=one('[data-action=retryPhoto]',area)
    const thumb=one('img',photo)
    retry.hidden=true
    thumb.onerror=()=>{retry.hidden=false}
    setSource(thumb,src,v,index)
    if (open) {
      zoom=1
      const range=one('input',dialog)
      range.value='1'
      stepState(dialog,index,v.imageCount)
      setSource(one('img',dialog),src,v,index)
      showZoom(1)
    }
  }
  async function showZoom(value) {
    const v=current()
    zoom=value
    const seq=++ticket
    const box=one('.st-pan',dialog), pic=one('img',box)
    const status=one('[role=status]',dialog), retry=one('[data-action=retryPhoto]',dialog)
    box.dataset.zoomed=String(zoom>1)
    pic.style.width=zoom*100+'%'
    pic.style.height=zoom*100+'%'
    one('output',dialog).textContent=Math.round(zoom*100)+'%'
    one('input',dialog).value=String(zoom)
    requestAnimationFrame(()=>{
      if (seq!==ticket) return
      box.scrollLeft=(box.scrollWidth-box.clientWidth)/2
      box.scrollTop=(box.scrollHeight-box.clientHeight)/2
    })
    retry.hidden=true
    status.textContent=''
    const failed=()=>{
      if (seq!==ticket) return
      retry.hidden=false
      full.delete(index)
      status.textContent='Не удалось загрузить фото.'
    }
    pic.onerror=failed
    if (!full.has(index)) {
      try {
        status.textContent='Загружаем фото…'
        const key=index
        if (!pending.has(key)) {
          const request=s.ui.call('catalog.item',{seriesId:v.seriesId,variantId:v.id,photo:key})
            .finally(()=>{if(pending.get(key)===request) pending.delete(key)})
          pending.set(key,request)
        }
        const result=await pending.get(key)
        if (!s.live() || !open || ticket!==seq) return
        if (result.version!==v.version || !safePhoto(result.image)) return failed()
        full.set(index,result.image)
        // Only keep the open image and its immediate neighbours in memory.
        for (const key of full.keys()) if (Math.abs(index-key)>1) full.delete(key)
      } catch(err) {
        if (s.live() && !s.blocked(err)) failed()
        return
      }
      status.textContent=''
    }
    setSource(pic,full.get(index),v,index)
  }
  const slide=(_,delta)=>draw(index+delta)
  bindSwipes(s,slide)
  s.actions.thumbnail=el=>draw(+el.dataset.index)
  s.actions.photoStep=el=>slide(null,+el.dataset.delta)
  s.actions.retryPhoto=()=>{
    if (open) {one('.st-pan img',dialog).removeAttribute('src');return showZoom(zoom)}
    one('.st-art [data-slider] img',area).removeAttribute('src')
    draw(index,false)
  }
  s.actions.openPhoto=()=>{
    const v=current()
    if (s.isOpen() || !hasPhoto(v)) return
    s.open(s.x(v.title+' · '+v.label),`<div class="st-pan" data-slider="large"><img alt="" draggable="false"></div>
      <div class="st-photo-status"><span role="status"></span><button type="button" class="st-link" hidden data-action="retryPhoto">Повторить фото</button></div>
      <div class="st-photo-controls">${arrow(-1)}<span class="st-counter" aria-live="polite"></span>${arrow(1)}
      <label>Масштаб <input type="range" min="1" max="3" step=".25" value="1"><output>100%</output></label></div>`,'st-gallery')
    open=true
    const box=one('.st-pan',dialog)
    let drag
    box.ondblclick=()=>showZoom(zoom===1?2:1)
    box.onpointerdown=e=>{
      if (zoom<=1 || e.pointerType!=='mouse' || e.button!==0) return
      drag={x:e.clientX,y:e.clientY,left:box.scrollLeft,top:box.scrollTop}
      box.setPointerCapture(e.pointerId)
      e.preventDefault()
    }
    box.onpointermove=e=>{
      if (drag) {box.scrollLeft=drag.left+drag.x-e.clientX;box.scrollTop=drag.top+drag.y-e.clientY}
    }
    box.onpointerup=box.onpointercancel=()=>{drag=null}
    one('input',dialog).oninput=e=>showZoom(+e.target.value)
    s.onClose=()=>{open=false;ticket++;full.clear();pending.clear();zoom=1}
    draw(index,false)
  }
  return reset=>{
    if (reset || index>=current().imageCount) {index=0;full.clear();pending.clear()}
    draw(index,false)
  }
}
