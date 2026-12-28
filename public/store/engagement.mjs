import { pathOf, priceInput, unitPrice } from './model.mjs'

const username=value=>/^[a-zA-Z][\w]{3,31}$/.test(value||'')?value:''
const external=(href,label)=>`<a class="st-link" href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`
const tokens=s=>s.split(',').map(x=>x.trim()).filter(Boolean)
const toggle=(name,label,checked=false)=>`<label class="st-check"><input type="checkbox" name="${name}" ${checked?'checked':''}>${label}</label>`
const primary=label=>`<button class="st-primary">${label}</button>`
const row=(label,field)=>`<label class="st-field">${label}${field}</label>`
const events={
  'order.created':'Заявка принята','order.changed':'Условия изменены','order.agreed':'Время согласовано',
  'order.sold':'Заказ получен','order.expired':'Срок резерва истёк','order.cancelled':'Заказ отменён',
  'order.dispatched':'Заказ отправлен','bonus.applied':'Бонус применён'
}

export function channels(s) {
  const {contact,fulfillment:f={}}=s.ui.config
  const name=username(f.support)||username((contact||'').match(/^(?:@|https:\/\/t\.me\/)(\w+)$/)?.[1])
  const phone=String(contact||'').replace(/[ ()-]/g,'')
  return (name?external('https://t.me/'+name,'Написать в Telegram'):'')+
    (/^\+?\d{9,15}$/.test(phone)?external('tel:'+phone,'Позвонить'):'')
}

export function receiving(s) {
  const f=s.ui.config.fulfillment
  if(!f||s.local)return ''
  const enabled=(f.methods||[]).filter(m=>m.enabled)
  return `<section class="st-panel st-stack"><h2>Как получить заказ</h2>
    ${f.paused?'<p role="status">Магазин приостановил приём новых заявок.</p>':''}
    <p>Выберите вариант и количество. Перед отправкой заявки проверьте способ получения. Дождитесь подтверждения продавца.</p>
    ${enabled.map(m=>`<details class="st-topic"><summary>${s.x(m.name)}</summary>
      <p>${s.x([m.terms,m.eta].filter(Boolean).join(' · '))}</p>
      ${m.kind==='pickup'&&m.address?`<p>${s.x([m.address,m.hours].filter(Boolean).join(' · '))}</p>
        ${external('https://www.openstreetmap.org/search?query='+encodeURIComponent(m.address),'Найти на карте')}`:''}</details>`).join('')}
    ${f.seller?`<p>${s.x(f.seller)}</p>`:''}</section>`
}

function changePanel(s,title,body){
  if(!s.live())return
  if(s.isOpen())s.close(()=>s.open(title,body))
  else s.open(title,body)
}

export function notificationOptions(s,old){
  const {x}=s
  return `<details class="st-topic"><summary>Частота и время сообщений</summary>
    <div class="st-stack">${toggle('once','Только один раз после поступления',old?.once)}
    ${row('Часовой пояс · '+x(s.ui.config.timezone),`<select name="cadence">
    ${[['daytime','Сразу, с 09:00 до 21:00'],['daily','Подборка в 18:00'],['instant','Сразу, в любое время']].map(([k,label])=>
      `<option value="${k}" ${k===old?.cadence?'selected':''}>${label}</option>`).join('')}</select>`)}
    <small>Срочные изменения по заявкам приходят отдельно.</small></div></details>
    ${s.botState?.()||''}`
}

function profile(s){
  const {ui,x,button}=s
  const profile=s.saved.profile||{queries:[],excluded:[]}
  const cats=ui.config.categories.filter(c=>c.active!==false && c.kind!=='regulated')
  const fields=c=>c.fields.filter(f=>f.filter)
  const field=(key,label,value='',hint='')=>row(x(label),`<input name="${x(key)}" value="${x(value)}" placeholder="${x(hint)}" maxlength="300">`)
  const groups=cats.map((cat,index)=>{
    const q=profile.queries.find(q=>q.categoryId===cat.id)
    return `<fieldset class="st-stack"><legend>${x(cat.title)}</legend>
      ${toggle('cat'+index,'Показывать в подборке',!!q)}
      <details class="st-topic"><summary>Уточнить предпочтения</summary><div class="st-stack">
      ${field('q'+index,'Что ищете',q?.q)}
      ${field('brands'+index,'Бренды',q?.brands?.join(', ')||q?.brand,'Через запятую')}
      ${field('limit'+index,'Цена до',priceInput(q?.max),'Без ограничения')}
      ${fields(cat).map((f,i)=>field('f'+index+'_'+i,[f.title,f.unit].filter(Boolean).join(', '),q?.attrs?.[f.id]?.join(', '),f.values?.slice(0,3).join(', ')||'Через запятую')).join('')}</div></details></fieldset>`
  }).join('')
  changePanel(s,'Мои предпочтения',`<form data-form="profile" class="st-stack">
    <p>Выберите интересующие категории. Покажем подходящие поступления за 7 дней. Это не включает рассылку.</p>
    ${groups}${field('exclude','Исключить из подборки',profile.excluded.join(', '),'Слова через запятую')}
    ${primary('Сохранить и посмотреть')}${s.saved.profile?button('eraseProfile','Удалить предпочтения','st-link'):''}</form>`)
  s.forms.profile=form=>s.once('profile',async()=>{
    const data=new FormData(form),queries=[]
    for(const [index,cat] of cats.entries()){
      if(!data.has('cat'+index))continue
      const q={categoryId:cat.id,attrs:{}}
      const brands=tokens(data.get('brands'+index))
      if(brands.length)q.brands=brands
      const text=data.get('q'+index).trim()
      if(text)q.q=text
      const raw=data.get('limit'+index).trim()
      if(raw){
        q.max=unitPrice(raw)
        if(!q.max)return s.error('Укажите положительную цену.',form.elements['limit'+index])
      }
      fields(cat).forEach((f,i)=>{
        const values=tokens(data.get('f'+index+'_'+i))
        if(values.length)q.attrs[f.id]=values
      })
      queries.push(q)
    }
    if(!queries.length)return s.error('Выберите хотя бы одну категорию.')
    await ui.call('account.preferences',{profile:{queries,excluded:tokens(data.get('exclude'))}})
    s.go('#/saved',false,{tab:'arrivals'})
  })
  s.actions.eraseProfile=()=>changePanel(s,'Удалить предпочтения?',`<p>Исчезнет личная подборка по категориям. Сохранённые поиски, избранное и подписки останутся.</p>${button('confirmErase','Удалить предпочтения','st-primary')}`)
  s.actions.confirmErase=async()=>{await ui.call('account.preferences',{profile:null});s.go('#/saved',false,{tab:'arrivals'})}
}

export function invite(s) {
  if(s.ui.surface!=='mini'||s.local)return s.go('#/catalog',true)
  const {ui,id,button,link,t}=s
  return ui.call('account.invite',{code:id}).then(result=>{
    const {eligible,items,bonus}=result
    s.show(`<h1>Вам прислали подборку</h1><p>Каждый оформляет заказ отдельно. Подборка не резервирует товары.</p>
      ${eligible?`<div class="st-panel st-stack"><h2>Бонус каждому · ${s.money(bonus)}</h2>
      <p>Примите приглашение до первой заявки. После первой завершённой покупки вы и друг получите по бонусу. Это не включает сообщения.</p>
      ${button('acceptInvite','Принять приглашение','st-primary')}</div>`:bonus?'<p>Бонус по этой ссылке недоступен. Можно продолжить без него.</p>':''}
      ${items.length?s.grid(items):'<p>Доступных позиций в подборке сейчас нет.</p>'}
      ${link('#/catalog',t('returnCatalog'),'st-secondary')}`)
    s.actions.acceptInvite=el=>s.once('invite',async()=>{
      await ui.call('account.accept',{code:id})
      el.replaceWith(document.createTextNode('Приглашение принято'))
    })
  })
}

export function engage(s){
  if(s.ui.surface!=='mini'||s.local)return
  const {ui,button,link,x,dialog,draft}=s, f=ui.config.fulfillment||{}
  const botName=username(f.bot)
  const botLink=botName?external('https://t.me/'+botName,'Открыть бота'):ui.mode==='demo'?external('/mini/bot.html','Открыть демо-бота'):''
  let state=draft.account||{}
  const active=()=>s.live()
  const load=async(detail=false)=>{
    const next=await ui.call('account.status',{detail})
    if(!active())return
    const changed=state.unread!==next.unread
    state=next
    const {events,...summary}=next
    draft.account=summary
    if(changed)s.navUpdate()
    return next
  }
  s.unread=()=>!!state.unread
  const settings=async(action,extra={})=>{await ui.call('account.settings',{action,...extra});return load()}
  const turnOn=()=>`<p>${state.blocked?'Разблокируйте бота в Telegram. ':''}Отправьте боту команду /notify и подтвердите подписку.</p>${botLink}`
  s.botState=()=>state.enabled?'<small>Бот может отправлять сообщения.</small>':`<small>Сообщения бота выключены. Подборка доступна в магазине.</small>${turnOn()}`
  s.accountMenu=()=>`${button('events','Уведомления'+(s.unread()?' · есть новые':''),'st-link')}
    ${ui.config.features.saved?button('preferences','Мои предпочтения','st-link'):''}
    ${(botName||ui.mode==='demo')&&(state.bonus||s.lines.length)?button('shareItems',state.bonus?'Пригласить друга':'Поделиться подборкой','st-link'):''}
    ${state.hasWallet||state.bonus?button('wallet','Мои бонусы','st-link'):''}${button('privacy','Мои данные','st-link')}`
  s.actions.preferences=async()=>{
    await s.loadSaved()
    if(active())profile(s)
  }
  s.complements=async variantId=>{
    const {items}=await ui.call('account.complements',{variantId})
    changePanel(s,'Дополнить покупку',items.length?`<p>Продавец подтвердил совместимость этих вариантов.</p>
      ${items.map(v=>link(pathOf(v),x([v.title,v.label].filter(Boolean).join(' · '))+' · '+s.money(v.price),'st-row-card')).join('')}`:
      '<p>Сейчас нет подходящих дополнений.</p>')
  }
  s.actions.events=async()=>{
    const data=await load(true)
    if(!data)return
    const items=data.events
    changePanel(s,'Уведомления',`<div class="st-stack">${s.botState()}
      ${state.enabled?button('stopBot','Выключить сообщения бота','st-secondary'):button('events','Проверить подключение','st-link')}
      ${state.unread?button('readAll','Прочитать все','st-secondary',`data-seq="${items[0].seq}"`):''}
      ${items.map(e=>link('#/order/'+encodeURIComponent(e.orderId),
        `<strong>${e.unread?'Новое · ':''}№ ${x(e.number)}</strong><p>${x(events[e.type]||'Изменения в заявке')}</p><small>${x(s.date(e.at))}</small>`,'st-row-card')).join('')||'<p>Здесь появятся события по вашим заявкам.</p>'}</div>`)
  }
  s.actions.readAll=async el=>{await settings('read',{seq:+el.dataset.seq});await s.actions.events()}
  s.actions.stopBot=async()=>{await settings('stop');await s.actions.events()}
  s.actions.privacy=async()=>{
    if(!await load())return
    changePanel(s,'Мои данные',`<div class="st-stack">
      ${ui.config.features.analytics?`<p>Можно разрешить статистику этапов покупки в Mini. Считаются действия без контактов и состава заказа. Выбор не влияет на сообщения.</p>
      ${button('stats',state.analytics?'Выключить статистику':'Разрешить статистику','st-secondary')}`:''}
      <h3>Удаление данных</h3><p>Запрос получит владелец магазина. Заказы остаются в работе. До рассмотрения избранное и поиски остаются доступны.</p>
      ${state.deletion?`<b>${state.deletion==='pending'?'Запрос передан владельцу':state.deletion==='review'?'Запрос рассматривается':'Запрос рассмотрен. Уточните результат у продавца.'}</b>`:button('deletion','Запросить удаление данных','st-link')}</div>`)
  }
  s.actions.stats=async()=>{await settings('stats',{active:!state.analytics});await s.actions.privacy()}
  s.actions.deletion=()=>changePanel(s,'Отправить запрос владельцу?',`<p>Запрос не отменит ваши активные заказы. Статистика отключится.</p>${button('confirmDeletion','Подтвердить запрос','st-primary')}`)
  s.actions.confirmDeletion=async()=>{await settings('delete');await s.actions.privacy()}
  s.actions.shareItems=async()=>{
    if(!await load())return
    const {items}=s.lines.length?await ui.call('catalog.cart',{ids:s.lines.map(l=>l.variantId)}):{items:[]}
    const available=items.filter(v=>v.free>0)
    changePanel(s,'Поделиться с другом',`<form data-form="shareInvite" class="st-stack">
      <p>Выберите до восьми доступных вариантов. Получатель увидит только их. Ссылка действует 30 дней.</p>
      ${available.map((v,i)=>toggle('v'+i,x(v.title+' · '+v.label))).join('')}
      ${state.bonus?toggle('bonus','Пригласить друга. После его первой завершённой покупки начислим каждому '+s.money(state.bonus)+'. Приглашение нужно принять до первой заявки.') :''}
      ${primary('Создать ссылку')}</form>`)
    const amount=state.bonus
    s.forms.shareInvite=form=>s.once('shareInvite',async()=>{
      const data=new FormData(form),variants=available.filter((v,i)=>data.has('v'+i)).map(v=>v.id)
      const bonus=data.has('bonus')?amount:0
      if(variants.length>8||(!variants.length&&!bonus))return s.error('Отметьте от одной до восьми позиций или подключите приглашение.')
      const {code}=await ui.call('account.share',{variants,amount:bonus})
      const route='#/invite/'+code
      const url=botName?'https://t.me/'+botName+'?startapp='+btoa(route).replaceAll('=','').replaceAll('+','-').replaceAll('/','_'):location.origin+location.pathname+route
      changePanel(s,'Ссылка готова',`<div class="st-stack"><input readonly aria-label="Ссылка" value="${x(url)}">${button('copyInvitation','Скопировать ссылку','st-primary')}
        ${ui.mode!=='demo'?external('https://t.me/share/url?url='+encodeURIComponent(url),'Поделиться в Telegram'):''}</div>`)
      s.actions.copyInvitation=el=>s.copy(url,el)
    })
  }
  s.actions.wallet=async()=>{
    const {orders,rewards}=await ui.call('account.wallet')
    changePanel(s,'Мои бонусы',rewards.map(r=>`<article class="st-row-card"><h3>${s.money(r.amount)}</h3>
      <small>Начислен ${x(s.date(r.created))}</small>
      ${r.used?`<p>Применён ${x(s.date(r.used))} ${r.number?'· № '+x(r.number):''}</p>`:
        '<p>Выберите новую несогласованную заявку с суммой товаров больше бонуса.</p>'+orders.filter(o=>o.total>r.amount).map(o=>
          button('useReward','Применить к № '+x(o.number)+' · '+s.money(o.total-r.amount),'st-secondary',
            `data-reward="${x(r.id)}" data-order="${x(o.id)}" data-version="${o.version}"`)).join('')}</article>`).join('')||'<p>Доступных бонусов пока нет.</p>')
  }
  s.actions.useReward=el=>{
    const {reward:id,order:orderId,version}=el.dataset
    changePanel(s,'Применить бонус?',`<p>Бонус используется один раз. Сумма указана за товары без доставки.</p>${button('confirmReward',x(el.textContent),'st-primary')}`)
    s.actions.confirmReward=()=>s.once('reward',async()=>{
      await ui.call('account.redeem',{id,orderId,version:+version})
      s.go('#/order/'+encodeURIComponent(orderId),true)
    })
  }
  const received=s.page==='order'&&s.record.received
  if(s.page==='invite')draft.source='invite'
  else if(window.__jijiArrivals)draft.source='bot'
  s.stepEvent=stage=>{
    if(state.analytics&&ui.config.features.analytics)ui.call('account.step',{stage,source:draft.source||'mini'}).catch(()=>{})
  }
  if(s.page==='cart'){
    let address=false
    s.on(s.area,'input',e=>{
      if(!address&&e.target.form?.dataset.form==='checkout'&&e.target.name!=='accept'){
        address=true
        s.stepEvent('address')
      }
    })
    s.on(s.area,'submit',e=>{if(e.target.dataset.form==='checkout')s.stepEvent('sent')})
  }
  load().then(async data=>{
    if(!data)return
    s.stepEvent(received?'received':s.page)
    if(received&&!data.enabled&&!data.asked&&!s.isOpen()){
      await settings('skip')
      if(active()&&!s.isOpen())s.open('Получать статусы в Telegram?',`<div class="st-stack">${turnOn()}${button('close','Не сейчас','st-secondary')}</div>`)
    }
  }).catch(()=>{})
  s.on(document,'visibilitychange',()=>{if(!document.hidden)load().catch(()=>{})})
}
