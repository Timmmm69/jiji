import {fields, labels, optional, accepts, validField, tariff, stages, personal} from './methods.mjs'
import {totalOf, pathOf} from './model.mjs'

function feeText(s,fee) {
  return fee===null?'По согласованию':fee?s.money(fee):'Бесплатно'
}
export function deliveryInfo(s,v) {
  const f=s.ui.config.fulfillment
  if (!f||s.local) return ''
  const methods=f.methods.filter(m=>m.enabled&&(!m.categories.length||m.categories.includes(v.categoryId)))
  if (f.paused) return '<p role="status">Продавец временно не принимает заказы.</p>'
  return `<details class="st-delivery"><summary>Получение · ${methods.length||'недоступно'}</summary>
    ${methods.map(m=>`<p><b>${s.x(m.name)}</b> · ${feeText(s,m.fee)}<br>${s.x(m.eta)}
      ${m.cities.length?' · '+s.x(m.cities.join(', ')):''}${m.min?' · заказ от '+s.money(m.min):''}
      ${m.freeFrom?' · бесплатно от '+s.money(m.freeFrom):''}</p>`).join('')}
    ${s.x(f.seller)}</details>`
}
const extra=m=>personal(m)?' + получение':' + доставка'
function breakdown(s,m,total,fee,discount=0) {
  const goods=Math.max(0,total-discount)
  return `<div class="st-cost">
    <div><span>Товары</span><b>${s.money(total)}</b></div>
    ${discount?`<div><span>Бонус</span><b>−${s.money(discount)}</b></div>`:''}
    <div><span>${m.kind==='pickup'?'Самовывоз':personal(m)?'Получение':'Доставка'}</span><b>${feeText(s,fee)}</b></div>
    <div><strong>Итого</strong><strong>${s.money(goods+(fee??0))}${fee===null?extra(m):''}</strong></div>
    <small>${fee===null?'Продавец уточнит стоимость. Подтвердите её в заказе.':
    m.payer==='carrier'&&fee?'Продавцу '+s.money(goods)+' · службе '+s.money(fee):'Оплата продавцу'}</small></div>`
}
function rules(s,m) {
  return `<p>${s.x(m.eta)} · ${s.x(m.terms)}</p>${m.kind==='pickup'&&m.address&&m.hours?`<p>${s.x(m.address)} · ${s.x(m.hours)}
    <a class="st-link" target="_blank" rel="noopener noreferrer" href="https://yandex.ru/maps/?text=${encodeURIComponent(m.address)}">На карте</a></p>`:''}`
}
function recipientForm(s,m,values,skipCity=false) {
  return fields(m).filter(k=>!skipCity||k!=='city').map(k=>{
    const control=`<label class="st-field">${labels[k]}${optional.includes(k)?' · необязательно':''}
      <input name="${k}" autocomplete="off" data-recipient type="${k==='phone'?'tel':'text'}" maxlength="${k==='phone'?32:300}"
        ${k==='postcode'?'inputmode="numeric"':''} ${optional.includes(k)?'':'required'} value="${s.x(values[k]??'')}"></label>`
    if (k==='comment') return `<details ${values.comment?'open':''}><summary>Комментарий продавцу</summary>${control}</details>`
    return control+(k==='phone'&&s.ui.requestPhone?s.button('sharePhone','Передать телефон из Telegram','st-link'):'')
  }).join('')
}
function check(s,m,form,fromProfile=false) {
  const values={}
  for (const key of fields(m)) {
    const el=form.elements.namedItem(key), value=el?.value.trim()??''
    if (!validField(key,value)) {
      const display=()=>s.error(key==='phone'?'Проверьте телефон, от 10 до 15 цифр':key==='postcode'?'Введите шесть цифр индекса':'Проверьте поле «'+labels[key]+'»',el)
      if (fromProfile) s.close(display)
      else display()
      return
    }
    if (value) values[key]=value
  }
  return values
}
function phoneAction(s) {
  let stamp=0
  s.actions.sharePhone=async btn=>{
    const seq=++stamp, el=btn.closest('form').elements.phone
    const initial=el.value
    const invalidate=()=>stamp++
    el.addEventListener('input',invalidate,{once:true})
    btn.disabled=true
    try {
      const phone=await s.ui.requestPhone()
      if (!s.live()||!el.isConnected||stamp!==seq||el.value!==initial||s.isOpen()&&!btn.closest('dialog')) return
      if (!phone) return s.error('Не удалось получить телефон. Введите его вручную.',el)
      el.value=phone
      el.dispatchEvent(new Event('input',{bubbles:true}))
    } finally {btn.disabled=false;el.removeEventListener('input',invalidate)}
  }
}
const entries=(s,values)=>Object.entries(values).filter(([,v])=>v).map(([k,v])=>
  `<p><small>${labels[k]}</small><br>${s.x(v)}</p>`).join('')
export function chooser(s,redraw) {
  let selected='',city='',values={},saved,previous,usedVersion,deliberate=false
  const {ui,button,x}=s
  phoneAction(s)
  const invalidate=()=>{
    const el=s.one('[data-form=checkout] [name=accept]')
    if (el) {el.checked=false;el.dispatchEvent(new Event('input',{bubbles:true}))}
  }
  const clear=()=>{values={};usedVersion=undefined}
  const reset=()=>{clear();invalidate();redraw()}
  const find=()=>ui.config.fulfillment?.methods.find(m=>m.enabled&&m.id===selected)
  const matched=m=>m&&saved?.methodId===m.id&&saved.kind===m.kind&&saved.carrier===m.carrier
  async function loadProfile() {
    const result=await ui.call('order.profile')
    if (!s.live()) return
    previous=saved
    saved=result
    return result
  }
  const openProfile=async()=>{
    if (!await loadProfile()||s.isOpen()) return
    profilePanel()
  }
  function profilePanel() {
    const m=find()
    const version=usedVersion??previous?.version
    const old=version!=null&&version!==saved.version
    s.open('Данные получателя',`${old?'<p>Данные изменились на другом устройстве. Выберите актуальный адрес.</p>':''}
      ${saved.recipient?entries(s,saved.recipient):'<p>Сохранённого адреса пока нет.</p>'}
      ${m&&matched(m)?button('useProfile','Подставить эти данные','st-secondary'):''}
      ${saved.recipient?button('clearProfile','Удалить сохранённые данные','st-link'):''}
      ${old?button('keepProfile','Оставить введённые вручную','st-secondary'):''}
      ${m&&fields(m).includes('phone')?button('storeProfile','Сохранить данные из формы','st-secondary'):''}
      <small>В профиле хранится один адрес. Комментарии, инструкции и время не сохраняются.</small>`)
  }
  Object.assign(s.actions,{
    profile:()=>s.once('profile',openProfile),
    keepProfile:()=>{usedVersion=undefined;s.close(invalidate)},
    useProfile:()=>{
      if (!matched(find())) return
      values={...saved.recipient}
      usedVersion=saved.version
      const cities=ui.config.fulfillment.methods.filter(m=>m.enabled).flatMap(m=>m.cities)
      if (values.city&&cities.length) city=cities.includes(values.city)?values.city:'Другой город'
      s.close(()=>{invalidate();redraw()})
    },
    storeProfile:async()=>{
      const m=find(), form=s.one('[data-form=checkout]',s.area)
      const recipient=check(s,m,form,true)
      if (!recipient) return
      await s.once('saveProfile',()=>save('order.saveProfile',{methodId:m.id,recipient,consent:true}))
    },
    clearProfile:()=>s.once('saveProfile',()=>save('order.clearProfile',{}))
  })
  async function save(action,args) {
    try {
      const result=await ui.call(action,{version:saved.version,...args},crypto.randomUUID())
      if (!s.live()) return
      saved=result
      usedVersion=action==='order.clearProfile'?undefined:result.version
      s.close(()=>s.toast(action==='order.clearProfile'?'Данные удалены':'Данные сохранены'))
    } catch(err) {
      if (!s.live()) return
      if (err.code!=='CONFLICT') throw err
      s.close(()=>s.run(openProfile))
    }
  }
  s.on(s.area,'input',e=>{
    const el=e.target
    if (el.hasAttribute('data-recipient')) { values[el.name]=el.value;invalidate() }
  })
  s.on(s.area,'change',e=>{
    const el=e.target
    if (el.name==='zone') {
      city=el.value; selected=''; deliberate=true;reset()
    }
    if (el.name==='methodId') {selected=el.value; deliberate=false;reset()}
  })
  function html(offers) {
    const f=ui.config.fulfillment
    if (!f) return ''
    const total=totalOf(s.lines)
    if (f.paused) return '<p role="status">Приём заявок приостановлен. Принятые заявки остаются доступны.</p>'+s.link('#/orders',s.t('orders'),'st-link')
    const enabled=f.methods.filter(m=>m.enabled)
    const cities=[...new Set(enabled.flatMap(m=>m.cities))]
    const all=s.lines.map(l=>offers.get(l.variantId)).filter(Boolean)
    const methods=enabled.filter(m=>accepts(m,city,total,all.map(v=>v.categoryId)))
    if (selected&&!methods.some(m=>m.id===selected)) {selected='';clear();deliberate=true}
    if (!selected&&methods.length===1&&!deliberate&&(!cities.length||city)) selected=methods[0].id
    const m=find()
    const options=cities.length?`<label class="st-field">Где получить
      <select name="zone"><option value="">Выберите город или район</option>${[...cities,'Другой город'].map(c=>
        `<option ${city===c?'selected':''}>${x(c)}</option>`).join('')}</select></label>`:''
    const conflicts=f.methods.filter(m=>m.enabled&&m.categories.length).map(m=>{
      const bad=all.filter(v=>!m.categories.includes(v.categoryId))
      return bad.length?`<p>${x(m.name)} · нельзя отправить ${bad.map(v=>x(v.title+' '+v.label)).join(', ')}</p>`:''
    }).join('')
    const min=enabled.filter(m=>m.min>total).map(m=>x(m.name)+' от '+s.money(m.min)).join(' · ')
    return `<section class="st-stack st-delivery"><h2>Получение</h2>${options}
      ${!cities.length||city?methods.map(v=>`<label class="st-way"><input name="methodId" type="radio" value="${x(v.id)}" ${v===m?'checked':''}>
        <span><b>${x(v.name)}</b><small>${x(v.eta)} · ${feeText(s,tariff(v,total))}</small></span></label>`).join('')||
        `<p role="status">Нет подходящего способа. Измените город, состав заказа или свяжитесь с продавцом. ${x(ui.config.contact)}</p>`:''}
      ${min?'<small>'+min+'</small>':''}${conflicts}
      ${m&&fields(m).includes('phone')?button('profile','Сохранённый адрес','st-link'):''}
      ${m?rules(s,m)+(fields(m).includes('city')&&city&&city!=='Другой город'?`<input type="hidden" name="city" value="${x(city)}">`:'')+
        recipientForm(s,m,values,!!city&&city!=='Другой город')+breakdown(s,m,total,tariff(m,total)):''}
      <small>${x(f.seller)}</small></section>`
  }
  async function prepare(form,submit) {
    const m=find()
    if (!m||ui.config.fulfillment.paused) return s.error('Выберите доступный способ получения.')
    const recipient=check(s,m,form)
    if (!recipient) return
    const total=totalOf(s.lines), fee=tariff(m,total), version=ui.config.version
    const payload={methodId:m.id,fee,recipient,consent:true}
    const signature=JSON.stringify(s.lines)
    if (usedVersion!=null) {
      if (!await loadProfile()||!form.isConnected||!form.elements.accept.checked||s.isOpen()) return
      if (saved.version!==usedVersion) return profilePanel()
    }
    if (m.kind==='chat') return submit(payload)
    s.actions.confirmDelivery=()=>s.close(()=>{
      if (!s.live()||!form.isConnected||signature!==JSON.stringify(s.lines)||version!==ui.config.version||
        !form.elements.accept.checked||find()?.id!==m.id) return s.error('Данные обновились. Проверьте заказ ещё раз.')
      s.run(()=>submit(payload))
    })
    s.open('Проверьте заказ',`<div class="st-stack"><h3>${x(m.name)}</h3>${rules(s,m)}${entries(s,recipient)}
      ${s.lines.map(l=>`<p>${x(s.one('[data-variant="'+CSS.escape(l.variantId)+'"]')?.textContent??l.variantId)} · ${l.qty} × ${s.money(l.price)}</p>`).join('')}
      ${breakdown(s,m,total,fee)}${button('confirmDelivery','Подтвердить заявку','st-primary')}${button('close','Изменить','st-link')}</div>`)
  }
  function amount() {
    const total=totalOf(s.lines),m=find()
    if (!m||ui.config.fulfillment.paused) return s.money(total)
    const fee=tariff(m,total)
    return s.money(total+(fee??0))+(fee===null?extra(m):'')
  }
  return {html,prepare,amount,available:()=>!!find()&&!ui.config.fulfillment.paused,
    reset:()=>{selected='';clear();deliberate=true},
    submitText:()=>find()?.kind==='chat'?'Отправить заявку':'Проверить заказ'}
}


function orderLines(o) {
  const parts=o.delivery?.split
  if (!parts) return o.lines
  // During the return journey the order row contains the undelivered portion only.
  const lines=new Map(parts.taken.map(l=>[l.variantId,{...l}]))
  for (const l of parts.back) {
    const prev=lines.get(l.variantId)
    if (prev) prev.qty+=l.qty
    else lines.set(l.variantId,l)
  }
  return [...lines.values()]
}

export async function loadArt(s,orders) {
  const art=new Map()
  const ids=[...new Set(orders.flatMap(o=>orderLines(o).slice(0,orders.length===1?50:4).map(l=>l.variantId)).filter(Boolean))]
  // An unavailable catalog must not block receipts or hide channel revocation.
  while (ids.length && s.live()) {
    try {
      const result=await s.ui.call('catalog.cart',{ids:ids.splice(0,50)})
      for (const v of result.items) art.set(v.id,v)
    } catch(err) {
      if (['UNAUTHORIZED','CHANNEL_CLOSED','FORBIDDEN'].includes(err.code)) throw err
      break
    }
  }
  return art
}

export function orderImages(s,o,art) {
  const lines=orderLines(o), count=lines.reduce((n,l)=>n+l.qty,0)
  return `<span class="st-order-pics">${lines.map(l=>art.get(l.variantId)).filter(Boolean).slice(0,4)
    .map(v=>`<span class="st-thumb">${s.artwork(v)}</span>`).join('')}
    <small>${count} шт.${o.delivery?' · '+s.x(o.delivery.method.name):''}</small></span>`
}

export function orderDate(s,o,value) {
  const timeZone=o.delivery?.timezone
  return !timeZone||timeZone===s.ui.config.timezone?s.date(value):
    new Date(value).toLocaleString('ru-RU',{timeZone,day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',timeZoneName:'short'})
}

export function variantImage(s,v) {
  return `<a href="${s.x(pathOf(v))}" class="st-thumb" aria-label="Открыть вариант · ${s.x(v.title+' · '+v.label)}">${s.artwork(v)}</a>`
}

export function orderAmount(s,o) {
  const d=o.delivery
  const total=d?.split?totalOf(d.split.taken):o.total
  return s.money(total-(o.bonus?.discount??0)+(d?.fee??0))+(d?.fee===null?extra(d.method):'')
}

export function orderContents(s,o,art) {
  const lines=orderLines(o), d=o.delivery
  const list=lines.map(l=>{
    const v=art.get(l.variantId)
    const sold=d?.receipts?.find(x=>x.variantId===l.variantId)
    const back=d?.split?.back.find(x=>x.variantId===l.variantId)
    return `<div class="st-order-line">
      ${v?variantImage(s,v):''}
      <div>${s.x(l.title)}<br><small>${s.t('line',{qty:l.qty,price:s.ui.money(l.price)})}</small>
      ${sold?`<p>Получено · ${sold.qty} шт.${sold.returned?' · возвращено '+sold.returned+' шт.':''}</p>`:''}
      ${back?`<p>${o.status==='returning'?'Едет обратно':'Вернулось продавцу'} · ${back.qty} шт.</p>`:''}</div>
      <b>${s.money(l.qty*l.price)}</b></div>`
  }).join('')
  return `<details class="st-panel st-order-unit" ${lines.length<=4?'open':''}>
    <summary>${s.t('orderLines')} · ${lines.reduce((n,l)=>n+l.qty,0)} шт.</summary>${list}
    <div class="st-row st-total"><b>${d?.split?'Товары до разделения':'Товары'}</b><strong>${s.money(totalOf(lines))}</strong></div>
    ${!d&&o.bonus?.discount?`<p>Бонус · −${s.money(o.bonus.discount)}</p><b>Итого · ${orderAmount(s,o)}</b>`:''}
    </details>`
}

export function savedAddress(s) {
  if (s.local||!s.ui.config.fulfillment) return ''
  s.actions.savedAddress=()=>s.once('savedAddress',async()=>{
    const {recipient,version}=await s.ui.call('order.profile')
    if (!s.live()||s.isOpen()) return
    s.open('Сохранённый адрес',recipient?`<div class="st-stack">${entries(s,recipient)}
      <p>Удаление не повлияет на уже оформленные заказы.</p>
      ${s.button('forgetAddress','Удалить сохранённые данные','st-secondary')}</div>`:
      '<p>Сохранённого адреса нет. Его можно добавить в корзине при выборе доставки.</p>')
    s.actions.forgetAddress=el=>s.once('forgetAddress',async()=>{
      try {
        await s.ui.call('order.clearProfile',{version},crypto.randomUUID())
        if (s.live()&&el.isConnected) s.close(()=>s.toast('Данные удалены'))
      } catch(err) {
        if (err.code!=='CONFLICT') throw err
        if (s.live()&&el.isConnected) s.close(()=>s.run(s.actions.savedAddress))
      }
    })
  })
  return s.button('savedAddress','Сохранённый адрес','st-link')
}

export function orderList(s,group,current,history,render) {
  const deadline=o=>{
    const d=o.delivery
    const next=d?.rescheduleUntil||d?.holdUntil||o.agreedAt||o.expiresAt
    return [next,d?.offer?.until].filter(Boolean).sort()[0]??'Z'
  }
  current.sort((a,b)=>deadline(a).localeCompare(deadline(b)))
  const selected=s.orderTab??s.record.orderTab??(current.length?'active':'history')
  const tab=(key,list)=>s.button('orderTab',s.t(key)+' · '+list.length,'st-secondary',
    `data-tab="${key}" aria-pressed="${selected===key}"`)
  s.actions.orderTab=el=>{
    s.orderTab=el.dataset.tab
    s.save({orderTab:s.orderTab})
    render()
    s.one('.st-order-tabs [aria-pressed=true]')?.focus()
  }
  return `<div class="st-order-tabs">${tab('active',current)}${tab('history',history)}</div>
    ${selected==='active'?group('active',current)||'<p>Сейчас нет активных заказов.</p>':
    group('history',history)||'<p>Завершённых заказов пока нет.</p>'}`
}

const advice={
  created:'Продавец проверит состав и условия. Следите за ответом в этом заказе.',
  new:'Заявка у продавца. Дождитесь подтверждения до окончания резерва.',
  agreed:'Заказ согласован. Проверьте время и детали получения.',
  packing:'Продавец собирает заказ. Дождитесь сообщения о готовности.',
  ready:'Заберите заказ в согласованное время. Если планы изменились, напишите продавцу.',
  registered:'Продавец оформил отправление. Ожидайте передачи службе доставки.',
  transit:'Следите за отправлением. Если нужна помощь, сообщите продавцу номер заказа.',
  arrival:'Проверьте часы выдачи и заберите посылку.',
  delayed:'Продавец уточняет срок. Свяжитесь с ним, если нужна новая дата.',
  lost:'Свяжитесь с продавцом для уточнения результатов поиска.',
  damaged:'Сообщите продавцу о повреждении и согласуйте дальнейшие действия.',
  returning:'Посылка едет обратно продавцу. Дождитесь отметки о приёмке.',
  returned:'Продавец принял посылку на осмотр. Уточните у него итог расчёта.',
  cancelled:'Резерв снят. Можно оформить новую заявку.',
  sold:'Заказ получен. При необходимости обратитесь к продавцу по номеру заказа.',
  partial:'Часть заказа получена. Остальные товары возвращаются продавцу.',
  noShow:'Свяжитесь с продавцом, чтобы перенести встречу или отменить заказ.',
  expired:'Срок резерва истёк. Проверьте наличие перед новой заявкой.'
}
function nextStep(o) {
  const d=o.delivery
  if (o.overdue&&o.status==='new') return 'Срок резерва прошёл. Обновите статус и уточните наличие у продавца.'
  if (d?.cancelRequest) return o.status==='transit'?'Продавец получил запрос на возврат посылки. Дождитесь подтверждения.':
    'Продавец получил запрос на отмену. До решения заказ остаётся в резерве.'
  if (d?.stage==='ready'&&o.overdue) return 'Срок выдачи прошёл. Обновите заказ и согласуйте новое время с продавцом.'
  if (d?.stage==='noShow') return advice.noShow
  if (d?.addressReview) return 'Продавец проверяет исправления. До согласования действуют прежние реквизиты.'
  if (d?.reduction) return 'Продавец рассматривает изменение количества. Текущий резерв сохраняется до решения.'
  if (d?.offer?.expired) return 'Срок ответа истёк. Попросите продавца обновить предложение.'
  if (d?.offer) return 'Проверьте предложение продавца. До согласования действуют прежние условия.'
  if (d?.declined) return 'Предложение отклонено. Уточните новые условия у продавца.'
  if ((d?.fee===null||d?.requote)&&['new','agreed'].includes(o.status)) return 'Дождитесь расчёта продавца и подтвердите стоимость в этом заказе.'
  if (o.overdue&&['agreed','transit'].includes(o.status))
    return o.status==='agreed'?'Согласованное время прошло. Заказ остаётся в резерве. Уточните срок у продавца.':
      'Срок получения прошёл. Уточните у продавца, где сейчас посылка.'
  return advice[d?.stage]||advice[o.status]
}

const claimLabels={requested:'Продавец рассматривает обращение',approved:'Одобрено. Согласуйте передачу с продавцом',
  received:'Товар принят. Ожидайте осмотра и расчёта',settled:'Расчёт подтверждён продавцом',rejected:'Продавец отклонил обращение'}
function claims(s,o) {
  const d=o.delivery
  if (!d.claim) return ''
  return [...(d.previousClaims??[]),d.claim].map(c=>{
    const line=o.lines.find(l=>l.variantId===c.variantId)
    return `<div class="st-notice"><b>Возврат · ${s.x(line?.title||c.variantId)} · ${c.qty} шт.</b>
      <p>${claimLabels[c.stage]}${c.outcome?' · '+s.x(c.outcome):''}</p>
      ${c.decision?`<p>Осмотр завершён · ${c.decision==='release'?'товар принят':'товар списан'}</p>`:''}
      <small>${orderDate(s,o,c.updatedAt||c.at)}</small></div>`
  }).join('')
}

function historyOf(s,o) {
  const d=o.delivery
  const latest=d.events.at(-1)
  const time=e=>`${s.x(e.source)} · ${orderDate(s,o,e.at)}`
  const url=d.method.carrier==='cdek'?'https://www.cdek.ru/ru/tracking/':
    d.method.carrier==='post'?'https://www.pochta.ru/tracking':''
  s.actions.copyTrack=el=>s.copy(d.tracking,el)
  return `${latest?`<small>${time(latest)}</small>`:''}
    ${d.tracking?`<div class="st-notice">Трек · <b>${s.x(d.tracking)}</b>
      <div class="st-buttons">${s.button('copyTrack','Скопировать трек','st-link')}
      ${url?`<a href="${url}" class="st-link" rel="noopener noreferrer" target="_blank">Отследить на сайте службы</a>`:''}</div></div>`:''}
    ${d.events.length>1?`<details><summary>История получения</summary>
      ${[...d.events].reverse().map(e=>`<p>${s.x(stages[e.stage]??e.stage)}<br><small>${time(e)}</small></p>`).join('')}</details>`:''}`
}

function mutation(s,o) {
  return (action,input={},el)=>s.once('changeOrder',async()=>{
    if (el) el.disabled=true
    try {
      await s.ui.call('order.change',{id:o.id,version:o.version,action,...input},crypto.randomUUID())
      if (!s.live()) return
      if (el?.isConnected||!s.isOpen()) s.close(()=>s.actions.retry())
    } catch(err) {
      if (!s.live()) return
      if (['FORBIDDEN','UNAUTHORIZED','CHANNEL_CLOSED'].includes(err.code)) throw err
      if (el&&!el.isConnected) return
      if (['CONFLICT','INVALID_STATE','OFFER_CHANGED','OUT_OF_STOCK'].includes(err.code)) {
        s.error('Условия изменились. '+s.button('reloadOrder','Обновить заказ','st-link'))
        return
      }
      if (err.code==='VALIDATION'&&err.details?.field==='methodId')
        return s.error('Проверьте город, минимальную сумму и ограничения способа получения.')
      throw err
    } finally {if (el?.isConnected) el.disabled=false}
  })
}

function review(s,o,change) {
  const d=o.delivery, p=d.offer??d.reduction
  if (!p||!['new','agreed'].includes(o.status)) return ''
  const {x,button}=s
  if (p.unavailable) return '<p>Предложение больше недоступно. Напишите продавцу.</p>'
  const expired=p.expired||p.until&&Date.parse(p.until)<=Date.now()||p.at&&p.at<=Date.now()
  const describe=lines=>lines.map(l=>`<p>${x(l.title)} · ${l.qty} × ${s.money(l.price)}</p>`).join('')
  const old=o.bonus?.discount??0
  const newTotal=p.total??o.total
  const body=`<p>${x(p.details||'')}</p>
    ${p.at?`<b>Время · ${orderDate(s,o,p.at)}</b>`:''}
    <div class="st-compare-order"><div><h3>Сейчас</h3>${p.lines?describe(o.lines):''}
      ${breakdown(s,d.method,o.total,d.fee,old)}</div>
    <div><h3>После изменения</h3>${p.lines?describe(p.lines):''}
      ${breakdown(s,d.method,newTotal,p.fee,Math.min(old,newTotal-1))}</div></div>`
  if (d.reduction) return `<details><summary>Запрос на уменьшение количества</summary>${body}</details>`
  s.actions.acceptOffer=el=>{
    if (Date.parse(p.until)<=Date.now()||p.at&&p.at<=Date.now())
      return s.error('Предложение истекло. '+button('retry','Обновить заказ','st-link'))
    return change('acceptOffer',{consent:true},el)
  }
  s.actions.declineOffer=el=>change('declineOffer',{},el)
  return `<div class="st-notice st-stack"><h3>Предложение продавца</h3>
    <b>Ответ до ${orderDate(s,o,p.until)}</b>${body}
    ${expired?'<p>Предложение истекло. Попросите продавца обновить расчёт.</p>':
      button('acceptOffer','Принимаю новые условия','st-primary')}
    ${button('declineOffer','Отклонить предложение','st-link')}</div>`
}

function recipient(s,o,editable,change) {
  const d=o.delivery, m=d.method
  phoneAction(s)
  s.actions.recipient=el=>s.once('recipient',async()=>{
    const data=await s.ui.call('order.recipient',{id:o.id})
    if (!s.live()||!el.isConnected||s.isOpen()) return
    if (data.version!==o.version) return s.error('Заказ изменился. '+s.button('retry','Обновить заказ','st-link'))
    s.open('Данные получателя',`<div class="st-stack">
      ${entries(s,data.recipient)}
      ${data.pending?'<h3>На согласовании</h3>'+entries(s,data.pending):''}
      ${data.cancelReason?`<p>Причина отмены · ${s.x(data.cancelReason)}</p>`:''}
      ${data.claimReason?`<p>Причина возврата · ${s.x(data.claimReason)}</p>`:''}
      ${editable?`<details class="st-order-unit"><summary>Исправить данные</summary>
        <form data-form="correctRecipient" class="st-stack" novalidate>
        ${recipientForm(s,m,data.recipient)}
        ${m.cities.length?`<small>Доступно · ${s.x(m.cities.join(', '))}</small>`:''}
        <p>${d.stage==='registered'?'Отправление уже оформлено. Исправления должен одобрить продавец.':
          'Продавец заново проверит условия получения. Прежний расчёт может измениться.'}</p>
        <button class="st-primary">${d.stage==='registered'?'Отправить на согласование':'Сохранить исправления'}</button>
        </form></details>`:''}</div>`)
  })
  s.forms.correctRecipient=form=>{
    const values=check(s,m,form)
    if (!values) return
    return change('recipient',{recipient:values},form.querySelector('button.st-primary'))
  }
  return s.button('recipient',editable?'Посмотреть или исправить данные':'Данные получателя','st-secondary')
}

function reduce(s,o,change) {
  const d=o.delivery, m=d.method
  const read=form=>o.lines.map((l,i)=>({...l,qty:Number(form.elements['line'+i].value)}))
  const valid=lines=>lines.every((l,i)=>Number.isInteger(l.qty)&&l.qty>=0&&l.qty<=o.lines[i].qty)
  const preview=lines=>{
    const total=totalOf(lines)
    if (!valid(lines)||!total) return 'Оставьте хотя бы одну единицу.'
    if (total<m.min) return 'Минимальный заказ · '+s.money(m.min)
    const fee=tariff(m,total)
    const direct=o.status==='new'&&fee===d.fee
    return breakdown(s,m,total,fee,Math.min(o.bonus?.discount??0,total-1))+
      (direct?'При подтверждении количество в резерве сразу уменьшится.':
      'До решения продавца резерв сохранится. Если изменится доставка, подтвердите новый расчёт.')
  }
  s.actions.reduce=()=>{
    s.open('Уменьшить количество',`<form data-form="reduce" class="st-stack">
      <p>Укажите, сколько оставить. Введите 0, чтобы убрать позицию.</p>
      ${o.lines.map((l,i)=>`<label class="st-field">${s.x(l.title)} · до ${l.qty} шт.
        <input name="line${i}" type="number" inputmode="numeric" min="0" max="${l.qty}" required value="${l.qty}"></label>`).join('')}
      <div role="status">${preview(o.lines)}</div>
      <button class="st-primary">Подтвердить уменьшение</button></form>`)
    const form=s.one('[data-form=reduce]',s.dialog)
    form.oninput=()=>form.querySelector('[role=status]').innerHTML=preview(read(form))
  }
  s.forms.reduce=form=>{
    const lines=read(form)
    if (!valid(lines)||!totalOf(lines)||totalOf(lines)<m.min) return s.error(preview(lines))
    if (lines.every((l,i)=>l.qty===o.lines[i].qty)) return s.error('Уменьшите количество хотя бы в одной строке.')
    return change('reduce',{lines:lines.map(({variantId,qty})=>({variantId,qty}))},form.querySelector('button'))
  }
  return s.button('reduce','Уменьшить количество','st-link')
}

function returnRequest(s,o,change) {
  const d=o.delivery
  if (o.status!=='sold'||d.claim&&!['settled','rejected'].includes(d.claim.stage)) return ''
  const list=(d.receipts??[]).filter(l=>l.qty>l.returned)
  if (!list.length) return ''
  const max=l=>l.qty-l.returned
  s.actions.returnRequest=()=>{
    s.open('Возврат после получения',`<form data-form="returnRequest" class="st-stack st-delivery">
      <label class="st-field">Товар<select name="returnLine">
        ${list.map((l,i)=>`<option value="${i}">${s.x(o.lines.find(x=>x.variantId===l.variantId)?.title??l.variantId)} · ${max(l)} шт.</option>`).join('')}
      </select></label>
      <label class="st-field">Количество<input name="qty" type="number" inputmode="numeric" min="1" value="1" max="${max(list[0])}" required></label>
      <label class="st-field">Причина<input name="reason" maxlength="500" autocomplete="off" required></label>
      <p>Дождитесь ответа продавца перед отправкой товара. Состояние обращения будет видно в заказе.</p>
      <button class="st-primary">Отправить обращение</button></form>`)
    const {returnLine,qty}=s.one('[data-form=returnRequest]',s.dialog).elements
    returnLine.onchange=()=>{qty.max=String(max(list[returnLine.value]));qty.value='1'}
  }
  s.forms.returnRequest=form=>{
    const {returnLine,qty,reason}=form.elements
    if (!reason.value.trim()) return s.error('Укажите причину возврата.',reason)
    return change('returnRequest',{variantId:list[returnLine.value].variantId,qty:+qty.value,reason:reason.value.trim()},form.querySelector('button'))
  }
  return s.button('returnRequest','Обратиться по возврату','st-secondary')
}

function requestCancel(s,o,change) {
  const parcel=o.status==='transit'
  const title=parcel?'Запросить возврат посылки':'Запросить отмену'
  s.actions.requestCancel=()=>s.open(title,`<form data-form="requestCancel" class="st-stack">
    <p>${parcel?'Посылка уже отправлена. Продавец уточнит, можно ли остановить доставку.':
      'Резерв действует до решения продавца. Подтверждение появится в этом заказе.'}</p>
    <label class="st-field">Причина<input name="reason" autocomplete="off" maxlength="500" required></label>
    <button class="st-primary">Отправить запрос</button>${s.button('close','Оставить заказ','st-link')}</form>`)
  s.forms.requestCancel=form=>{
    const {reason}=form.elements
    if (!reason.value.trim()) return s.error('Укажите причину.',reason)
    return change('cancel',{reason:reason.value.trim()},form.querySelector('button'))
  }
  return s.button('requestCancel',title,'st-link')
}

export function orderDetails(s,o) {
  const d=o.delivery,hint=nextStep(o)
  if (!d) return s.local?'':`<p>${hint}</p>`
  const {x}=s, m=d.method
  const before=['new','agreed'].includes(o.status)&&!(o.status==='new'&&o.overdue)
  const editable=before&&!d.cancelRequest&&!d.requote&&!d.reduction&&!d.addressReview&&!d.offer
  const change=mutation(s,o)
  s.actions.reloadOrder=()=>s.close(()=>s.actions.retry())
  return `<section class="st-panel st-order-unit st-stack">
    <h2>${x(m.name)}</h2>
    <div><b>${x(stages[d.stage]??d.stage)}</b><p>${hint}</p></div>
    ${d.cancelOutcome?`<p>Ответ продавца на отмену · ${x(d.cancelOutcome)}</p>`:''}
    ${d.addressDeclined?'<p>Продавец отклонил исправление. Сохранены прежние данные получателя.</p>':''}
    ${d.reductionDeclined?'<p>Продавец отклонил уменьшение количества. Состав заказа не изменился.</p>':''}
    ${d.stage==='noShow'&&d.rescheduleUntil?`<b>Подтвердите перенос до ${orderDate(s,o,d.rescheduleUntil)}. Затем резерв будет снят.</b>`:''}
    ${d.cancelRequest?`<small>Запрошено · ${orderDate(s,o,d.cancelRequest.at)}</small>`:''}
    ${d.stage==='ready'&&d.holdUntil?`<b>Забрать до ${orderDate(s,o,d.holdUntil)}</b>`:''}
    ${d.stage==='ready'&&m.kind==='pickup'?rules(s,m):''}
    ${d.codeValue?`<details class="st-notice"><summary>Показать код выдачи</summary>
      <strong class="st-order-code">${x(d.codeValue)}</strong><p>Сообщите код продавцу только при получении заказа.</p></details>`:''}
    ${d.agreement?`<p>Согласовано · ${x(d.agreement)}</p>`:''}
    ${before&&!d.cancelRequest?review(s,o,change):''}
    ${historyOf(s,o)}
    ${d.split?'<b>Расчёт за полученную часть</b>':''}
    ${breakdown(s,m,d.split?totalOf(d.split.taken):o.total,d.fee,o.bonus?.discount)}
    <details><summary>Условия при оформлении</summary>${rules(s,m)}
      <p>${x(d.seller)}${d.support?' · @'+x(d.support):''}</p>
      <p>Тариф · ${feeText(s,m.fee)}${m.freeFrom?' · бесплатно от '+s.money(m.freeFrom):''}
      ${m.min?' · заказ от '+s.money(m.min):''}</p>
      ${m.partial?'<p>Служба допускает частичное получение.</p>':''}</details>
    ${recipient(s,o,editable,change)}
    ${editable&&o.lines.some(l=>l.qty>1||o.lines.length>1)?reduce(s,o,change):''}
    ${!d.cancelRequest&&['agreed','transit'].includes(o.status)?requestCancel(s,o,change):''}
    ${claims(s,o)}${returnRequest(s,o,change)}</section>`
}
