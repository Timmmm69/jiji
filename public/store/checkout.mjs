import {icon} from './art.mjs'
import {active,nearest,pathOf,different,quantity,lineOf,totalOf} from './model.mjs'
import {chooser, orderDetails, orderImages, orderList, orderAmount, orderContents, orderDate, variantImage, savedAddress, loadArt} from './fulfillment.mjs'
import {answers} from './account.mjs'

async function reconcile(s,abandon=false) {
  const {key}=s.pending
  // Older tabs may have cached a contact. Checking a receipt never needs it.
  s.storage.contact(key,'')
  const result=await s.ui.call('order.recover',{abandon},key).catch(err=>{
    if (err.code==='NOT_FOUND' && err.details?.closed===true) return {unavailable:true}
    throw err
  })
  if (!s.live() || s.pending?.key!==key) return
  if (result.order?.id || result.unavailable || result.closed===true) {
    if (!s.commit(result.closed?s.lines:[],null,key)) return
    s.draft.contact=''
  }
  return result
}

export async function cart(s) {
  const {ui,area,t,x,money,link,button,round,draft,one}=s
  let offers,consent=false,terms=ui.config.version,busy=false,revision=0
  let stale=false, external=false, missing=false
  const read=async()=>{
    const result=await ui.call('catalog.cart',{ids:s.lines.map(l=>l.variantId)})
    return new Map(result.items.map(v=>[v.id,v]))
  }
  const changed=l=>different(l,offers.get(l.variantId))
  const ways=chooser(s,draw)
  function row(l) {
    const v=offers.get(l.variantId)
    const title=v?v.title+' · '+v.label:s.raw('unavailable')
    const remove=button('remove',icon('trash'),'st-round',`aria-label="${t('removeLine',{title})}" data-id="${x(l.variantId)}"`)
    if (!v) return `<article class="st-cart-row st-unavailable"><div><b>${t('unavailable')}</b><p>${t('line',{qty:l.qty,price:ui.money(l.price)})}</p></div>${remove}</article>`
    return `<article class="st-cart-row" aria-label="${x(title)}">${variantImage(s,v)}
      <div class="st-line"><h2 data-variant="${x(v.id)}">${link(pathOf(v),x(v.title))} · ${x(v.label)}</h2>
        ${v.sku?`<small>Арт. ${x(v.sku)}</small>`:''}${v.note?`<p>${x(v.note)}</p>`:''}<p>${money(l.price)} · ${s.stock(v)}</p>
      </div>${remove}
      ${changed(l)?`<div class="st-diff"><b>${t('changed')}</b><p>${t('was',{qty:l.qty,price:ui.money(l.price)})}</p>
          <p>${t('now',{price:ui.money(v.price)})}</p>
          ${l.qty>v.free?`<p>${t('newQty',{qty:v.free})}</p>`:''}
          ${v.free<l.qty?`<p>Доступно · ${v.free} шт. на ${money(v.free*v.price)}</p>
          ${v.temporaryReserved===true?'<p>Часть товара сейчас в резерве. Можно проверить остаток позже или выбрать другой вариант.</p>':''}
          ${button('replaceLine','Другие варианты','st-link',`data-id="${x(v.id)}"`)}`:''}
          ${v.free?button('accept',t('agreeChange'),'st-secondary',`data-id="${x(v.id)}"`):''}</div>`:''}
      <div class="st-row st-calc">${s.step(l.qty,Math.min(100000,Math.max(1,v.free)),l.variantId)}
        <b data-subtotal>${money(l.qty*l.price)}</b></div></article>`
  }
  const checkoutText=()=>ui.config.fulfillment?ways.submitText():t('checkout')
  function draw() {
    if (!s.live()) return
    const heading=`<h1>${t('cart')}</h1>`
    if (!s.lines.length) return s.show(heading+s.empty('cart','cartEmpty','cartInfo'))
    if (s.pending) {
      return s.show(heading+`<form class="st-narrow st-panel st-stack" data-form="resume"><h2>${t('ambiguous')}</h2>
        <button class="st-primary">${t('resume')}</button>
        ${missing?`<p>${t('notReceived')}</p>${button('backToCart',t('backToCart'),'st-secondary')}`:''}
        ${link('#/orders',t('orders'),'st-link')}</form>`)
    }
    const expanded=one('[data-checked]',area)?.open
    const hasChange=s.lines.some(changed)
    const unavailable=s.lines.some(l=>!offers.get(l.variantId)?.free)
    const good=s.lines.filter(l=>!changed(l)), bad=s.lines.filter(changed)
    const available=s.lines.reduce((n,l)=>{const v=offers.get(l.variantId);return n+(v?Math.min(l.qty,v.free)*v.price:0)},0)
    const methodHtml=ways.html(offers)
    const blocked=!!ui.config.fulfillment&&!ways.available()
    s.show(heading+`<form data-form="checkout" class="st-checkout" novalidate><section class="st-order-unit">
       ${button('recheckNow','Проверить остатки','st-link')}
       ${hasChange?`<p>Доступная часть · ${money(available)}</p>`:''}
       ${unavailable?button('removeAll','Убрать недоступные','st-link'):''}
       ${bad.map(row).join('')}
       ${good.length>4?`<details data-checked ${expanded?'open':''}><summary>Проверены · ${good.length} позиций · <span data-verified>${money(totalOf(good))}</span></summary>${good.map(row).join('')}</details>`:good.map(row).join('')}
       ${link('#/catalog',icon('back')+t('keepShopping'),'st-link')}</section>
      <div class="st-panel st-stack">
        <div class="st-row"><h2>${ui.config.fulfillment?'Товары':t('total')}</h2><strong data-total aria-live="polite">${money(totalOf(s.lines))}</strong></div>
        <p>${ui.config.fulfillment?'Товары останутся в свободной продаже до отправки заявки.':t('cartNotice')}</p>
        ${ui.config.fulfillment?methodHtml:s.local?'':`<label class="st-field">${t('contact')}<input name="contact" type="text" required maxlength="300" placeholder="${t('contactHint')}" aria-describedby="st-contact-hint" value="${x(draft.contact)}"></label>
        <small id="st-contact-hint">${t('contactInfo')}</small>`}
        ${button('terms',t('terms')+icon('next'),'st-link')}
        <label class="st-check"><input type="checkbox" name="accept" required ${consent?'checked':''}>${t('acceptTerms')}</label>
        ${hasChange?`<b role="status">${t(unavailable?'removeUnavailable':'changed')}</b>`:''}
      </div>
      <div class="st-purchase"><strong data-repeat>${ways.amount()}</strong>
        <button class="st-primary" ${blocked||hasChange||stale||external?'disabled':''}>${checkoutText()}</button></div></form>`)
    if (external || stale) warn()
  }
  function warn() {
    consent=false
    const form=one('[data-form=checkout], [data-form=resume]',area)
    if (form) {
      form.querySelector('.st-primary').disabled=true
      if (form.elements.accept) form.elements.accept.checked=false
    }
    s.error(t(external?'otherCart':'stale')+button('retry',t(external?'refreshCart':'retry'),'st-link'))
  }
  const update=lines=>{
    if (busy || s.pending || external || !s.commit(lines)) return
    consent=false
    draw()
  }
  function modify(el,delta) {
    const step=el.closest('.st-step')
    const index=s.lines.findIndex(l=>l.variantId===step.dataset.line)
    const l=s.lines[index]
    const n=l.qty+delta
    if (quantity(n) && n<=offers.get(l.variantId).free) {
      update(s.lines.map(o=>o===l?{...o,qty:n}:o))
      const next=[...area.querySelectorAll('.st-step')].find(n=>n.dataset.line===l.variantId)
      const focus=next?.querySelector('[data-action='+el.dataset.action+']:not(:disabled)')||next?.querySelector('input')
      focus?.focus({preventScroll:true})
    }
  }
  function removeWhere(test) {
    const old=s.lines
    const removed=old.filter(test)
    update(old.filter(l=>!test(l)))
    if (s.lines!==old) s.toast(t('removed'),async()=>{
      if (!s.live()||s.pending||external||busy) return
      const next=s.lines.concat(removed.filter(l=>!s.lines.some(v=>v.variantId===l.variantId)))
      if (next.length>50) return s.error('В корзине недостаточно места.')
      const saved=s.lines
      const result=await ui.call('catalog.cart',{ids:next.map(l=>l.variantId)})
      if (!s.live()||s.lines!==saved||s.pending||external) return
      offers=new Map(result.items.map(v=>[v.id,v]))
      update(next)
    })
  }
  Object.assign(s.actions,{
    recheckNow:()=>s.once('checkStock',async()=>{
      if (busy||external||s.pending) return
      try { await ui.refresh() }
      catch(err) {
        if (err.code==='UNAVAILABLE'&&s.live()) return s.stale()
        throw err
      }
      if (!s.live()) return
      await s.recheck()
      if (!stale&&!external&&s.live()) s.toast('Остатки проверены')
    }),
    removeAll:()=>removeWhere(l=>!offers.get(l.variantId)?.free),
    replaceLine:async el=>{
      const v=offers.get(el.dataset.id)
      const {variants}=await ui.call('catalog.item',{seriesId:v.seriesId,summary:true})
      if (!s.live()) return
      const list=variants.filter(x=>x.free&&x.id!==v.id)
      s.open('Замена из той же серии',list.map(item=>link(pathOf(item),x(item.label)+' · '+money(item.price),'st-row-card')).join('')||
        'Сейчас нет замены в этой серии. '+link('#/catalog','Открыть каталог','st-link'))
    },
    minus:el=>modify(el,-1),plus:el=>modify(el,1),
    remove:el=>removeWhere(l=>l.variantId===el.dataset.id),
    accept:el=>update(s.lines.map(l=>l.variantId!==el.dataset.id?l:lineOf(offers.get(l.variantId),Math.min(l.qty,offers.get(l.variantId).free)))),
    terms:()=>s.open(t('terms'),answers(ui.config.pages).filter(p=>['reserve','privacy','cancel','delivery'].includes(p.id))
      .map(p=>`<h3>${x(p.title)}</h3><p>${x(p.body)}</p>`).join(''))
  })
  s.on(area,'input',e=>{
    const input=e.target
    if (input.name==='contact'&&!ui.config.fulfillment) {draft.contact=input.value;return}
    if (input.name==='accept') {consent=input.checked;return}
    const step=input.closest('.st-step')
    if (!step || busy || external) return
    const l=s.lines.find(l=>l.variantId===step.dataset.line)
    const max=+input.dataset.max
    const qty=Number(input.value)
    const next=s.lines.map(o=>o===l?{...o,qty}:o)
    const overflow=quantity(input.value) && qty<=max && !Number.isSafeInteger(totalOf(next))
    const valid=quantity(input.value) && qty<=max && !overflow
    input.setAttribute('aria-invalid',String(!valid))
    const checkout=one('[data-form=checkout]',area)
    checkout.elements.accept.checked=consent=false
    if (valid) {
      if (!s.commit(next)) { checkout.querySelector('.st-primary').disabled=true;return }
      one('[data-total]').innerHTML=money(totalOf(next))
      const verified=one('[data-verified]')
      if (verified) verified.innerHTML=money(totalOf(next.filter(line=>!changed(line))))
      const methods=one('.st-delivery',checkout)
      if (methods) methods.outerHTML=ways.html(offers)
      one('[data-repeat]').innerHTML=ways.amount()
      checkout.querySelector('.st-primary').innerHTML=checkoutText()
      one('[data-subtotal]',step.parentElement).innerHTML=money(qty*l.price)
      one('[data-action=minus]',step).disabled=qty<=1
      one('[data-action=plus]',step).disabled=qty>=max
      if (different(l,offers.get(l.variantId))) return draw()
    }
    checkout.querySelector('.st-primary').disabled=stale||external||(!!ui.config.fulfillment&&!ways.available())||!!one('.st-step [aria-invalid=true]')||s.lines.some(changed)
    let hint=step.parentElement.querySelector('small')
    if(!hint){hint=document.createElement('small');hint.role='alert';step.parentElement.append(hint)}
    hint.id='st-qty-'+s.lines.findIndex(o=>o.variantId===step.dataset.line)
    input.setAttribute('aria-describedby',hint.id)
    hint.textContent=valid?'':overflow?s.raw('invalidTotal'):s.raw('invalidQty',{max})
    hint.hidden=valid
  })
  async function check(abandon=false) {
    if (busy || external || !s.pending) return
    busy=true
    try {
      const result=await reconcile(s,abandon)
      if (!result || external) return
      if (result.unavailable) {
        draw()
        return s.error(t('orderMissing'))
      }
      if (result.order) return s.go('#/order/'+encodeURIComponent(result.order.id),true)
      if (result.closed) return s.actions.retry()
      missing=true
      stale=false
      draw()
    } finally { busy=false }
  }
  async function send(form,delivery) {
    if (busy || external || stale || s.pending || !s.lines.length || one('.st-step [aria-invalid=true]',area) || s.lines.some(changed)) return
    if (ui.config.fulfillment&&!delivery) {
      if (!form.elements.accept.checked) return s.error(t('consentRequired'),form.elements.accept)
      return s.once('prepare',()=>ways.prepare(form,data=>send(form,data)))
    }
    const field=form.elements.contact
    const contact=delivery?undefined:s.local?'Тестовый покупатель':field.value.trim()
    if (!delivery&&(!contact || contact.length>300)) return s.error(t('invalidContact'),field)
    if (!form.elements.accept.checked) return s.error(t('consentRequired'),form.elements.accept)
    const pending={key:crypto.randomUUID(),termsVersion:terms}
    if (!s.commit(s.lines,pending)) return
    busy=true; ++revision
    area.inert=true
    const footer=one('.st-footer')
    footer.inert=true
    const unlock=()=>{area.inert=false;footer.inert=false}
    s.abort.signal.addEventListener('abort',unlock,{once:true})
    const submit=form.querySelector('.st-primary')
    submit.textContent=s.raw('submitting')
    try {
      const {order}=await ui.call('order.create',{lines:s.lines,termsVersion:pending.termsVersion,...(delivery??{contact})},pending.key)
      if (draft.contact.trim()===contact) draft.contact=''
      if (s.commit([],null,pending.key) && s.live()) s.go('#/order/'+encodeURIComponent(order.id),true,{received:true})
    } catch(err) {
      if (!s.live()) return
      if (['UNAVAILABLE','INTERNAL','RATE_LIMIT','KEY_REUSED'].includes(err.code)) {
        draft.contact=''
        draw()
        s.error(s.errorText(err))
        return
      }
      if (['UNAUTHORIZED','CHANNEL_CLOSED','FORBIDDEN'].includes(err.code)) throw err
      if (!s.commit(s.lines,null,pending.key)) return
      consent=false
      try {
        if (err.code==='CONFLICT') {await ui.refresh();terms=ui.config.version;ways.reset()}
        offers=await read()
      } catch (failure) {
        if (failure.code!=='UNAVAILABLE') throw failure
        if(s.live())s.stale()
        return
      }
      if (!s.live()) return
      draw()
      s.error(err.code==='CONFLICT'?t('termsChanged'):s.errorText(err),err.details?.field==='contact'?one('[name=contact]'):null)
    } finally {
      busy=false
      s.abort.signal.removeEventListener('abort',unlock)
      if (s.live()) unlock()
      if (submit.isConnected) submit.innerHTML=checkoutText()
    }
  }
  s.forms.checkout=send
  s.forms.resume=()=>check()
  s.actions.backToCart=()=>missing && check(true)
  s.stale=()=>{stale=true;++revision;warn()}
  s.cartChanged=()=>{external=true;++revision;warn()}
  s.recheck=async()=>{
    if(busy||external||!s.lines.length)return
    if(s.pending)return check()
    const seq=++revision
    let fresh
    try { fresh=await read() }
    catch(err) {
      if (err.code==='UNAVAILABLE' && s.live() && seq===revision) return s.stale()
      throw err
    }
    if(!s.live()||seq!==revision)return
    const termsChanged=terms!==ui.config.version
    terms=ui.config.version
    if (!stale && !termsChanged && s.lines.every(l=>JSON.stringify(fresh.get(l.variantId))===JSON.stringify(offers.get(l.variantId)))) return
    stale=false
    offers=fresh
    if(termsChanged)ways.reset()
    if(termsChanged||s.lines.some(changed))consent=false
    draw()
    if(termsChanged)s.error(t('termsChanged'))
  }
  offers=s.pending||!s.lines.length?new Map():await read()
  draw()
  if (s.pending) await s.run(()=>check())
}

function timing(s,o) {
  const d=o.delivery
  const date=o.status==='new'?o.expiresAt:['agreed','transit'].includes(o.status)?o.agreedAt:null
  return `<p>${s.t('createdAt',{time:orderDate(s,o,o.createdAt)})}</p>
    ${date?`<b>${s.t(o.status==='new'?'reservedUntil':'agreedTime',{time:orderDate(s,o,date)})}</b>`:''}
    ${d?.offer&&active(o)?`<p>${d.offer.expired?'Предложение истекло':'Ответить до '+orderDate(s,o,d.offer.until)}</p>`:''}
    ${o.overdue&&!d?.cancelRequest&&!d?.rescheduleUntil&&!d?.offer?.expired?`<p>${s.t('overdue')}</p>`:''}`
}
export async function orders(s) {
  await s.ready
  const {t,link}=s
  const art=await loadArt(s,s.orders)
  if (!s.live())return
  const group=(name,list)=>!list.length?'':`<h2>${t(name)}</h2>${list.map(o=>
    link('#/order/'+encodeURIComponent(o.id),`<span class="st-row"><b>${t('orderNumber',o)}</b><b>${orderAmount(s,o)}</b></span>
      ${orderImages(s,o,art)}<span class="st-state">${t(o.status)}</span>${timing(s,o)}
      ${o.delivery?.claim?'<p>Есть обращение по возврату</p>':''}
      ${o.delivery?.cancelRequest?'<p>Запрос на отмену у продавца</p>':''}
      ${o.delivery?.stage==='ready'&&o.delivery.holdUntil?`<p>Забрать до ${orderDate(s,o,o.delivery.holdUntil)}</p>`:''}
      ${o.delivery?.rescheduleUntil?`<p>Перенести до ${orderDate(s,o,o.delivery.rescheduleUntil)}</p>`:''}`,'st-row-card')).join('')}`
  const render=()=>s.show(`<div class="st-narrow"><h1>${t('orders')}</h1>
    ${s.orders.length?orderList(s,group,nearest(s.orders),s.orders.filter(o=>!active(o)),render):s.empty('orders','noOrders','noOrdersHint')}
    <div class="st-buttons">${savedAddress(s)}
    ${s.ui.surface==='web'&&!s.local?s.button('recovery',icon('key')+t('recovery'),'st-link'):''}</div></div>`)
  render()
  s.recheck=s.actions.retry
}

function contactLink(s,o,message) {
  const {contact='',fulfillment}=s.ui.config
  const account=o.delivery?.support||fulfillment?.support||contact.match(/^@([\w]+)$/)?.[1]
  const anchor=(href,label)=>`<a class="st-secondary" target="_blank" rel="noopener noreferrer" href="${s.x(href)}">${label}</a>`
  const phone=contact.replace(/[ ()-]/g,'')
  if (/^[a-z][a-z0-9_]{4,31}$/i.test(account??''))
    return anchor('https://t.me/'+account+'?text='+encodeURIComponent(message),'Написать в Telegram')
  if (/^\+?\d{9,15}$/.test(phone))
    return anchor('tel:'+phone,'Позвонить')+anchor('sms:'+phone+'?body='+encodeURIComponent(message),'Написать СМС')
  if (/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(contact))
    return anchor('mailto:'+contact+'?body='+encodeURIComponent(message),'Написать на почту')
  return ''
}

export async function order(s) {
  const {ui,t,x,button,link,raw}=s
  const {order:o}=await ui.call('order.get',{id:s.id})
  if(!s.live())return
  const art=await loadArt(s,[o])
  if(!s.live())return
  const message=raw('message',{number:o.number})
  s.show(`<div class="st-narrow">
    ${s.record.received?`<p class="st-added">${icon('done')}${t('received')}</p>`:''}
    <h1>${t('orderNumber',o)}</h1><span class="st-state">${t(o.status)}</span>${timing(s,o)}
    ${orderDetails(s,o)}
    ${orderContents(s,o,art)}
    ${s.local?`<div class="st-buttons">${button('retry','Обновить статус','st-secondary')}</div>`:
    `<div class="st-buttons">${button('contact',t('write'),'st-primary')}
      ${button('copyNumber',icon('copy')+t('copyNumber'),'st-link')}
      ${button('retry','Обновить статус','st-link')}</div>`}
    ${o.status==='new'&&!o.overdue?button('cancelOrder',t('cancelOrder'),'st-secondary'):''}
    ${link('#/orders',icon('back')+t('orders'),'st-link')}</div>`)
  s.save({received:false})
  s.actions.contact=()=>s.open(t('write'),`<b>${x(ui.config.contact)||t('noContact')}</b>
    <p>${x(ui.config.hours)}</p><p>${x(message)}</p>
    <div class="st-buttons">${contactLink(s,o,message)}
    ${button('copyMessage',icon('copy')+t('copyMessage'),'st-primary')}
    ${ui.config.contact?button('copyContact',t('copyContact'),'st-link'):''}</div>`)
  s.actions.copyMessage=el=>s.copy(message,el)
  s.actions.copyNumber=el=>s.copy(o.number,el)
  const key=crypto.randomUUID()
  s.actions.cancelOrder=()=>s.open(t('confirmCancel',o),`<p>${t('cancelInfo')}</p>
    <div class="st-buttons">${button('close',t('keepOrder'),'st-secondary')}${button('cancelNow',t('cancelOrder'),'st-primary')}</div>`)
  s.actions.cancelNow=el=>s.once('cancel',async()=>{
    try { await ui.call('order.change',{id:o.id,version:o.version,action:'cancel',reason:raw('cancelReason')},key) }
    catch(err) {
      if (!['CONFLICT','INVALID_STATE'].includes(err.code)) throw err
      if (!s.live() || !el.isConnected) return
      return s.close(()=>s.actions.retry())
    }
    if(s.live() && el.isConnected)s.close(()=>s.actions.retry())
    else if(s.live() && !s.isOpen()) s.actions.retry()
  })
  s.recheck=s.actions.retry
  if (s.pending) await s.run(()=>reconcile(s))
}
