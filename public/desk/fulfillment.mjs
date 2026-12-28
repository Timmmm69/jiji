import { h, grid, row, stack, card, note, field, btn, select, title, check, split, badge } from './ui.mjs'
import { preset, templates, personal, shipping, kinds, fields, labels, optional, tariff, accepts } from '../store/methods.mjs'

const dayLabel=date=>new Date(date+'T12:00Z').toLocaleDateString('ru-RU',{
  timeZone:'UTC',weekday:'short',day:'numeric',month:'long',year:'numeric'
})

export function scheduleIssue(s,date,slot) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))||
      new Date(date).toISOString().slice(0,10)!==date) return 'Выберите дату.'
  if (s.closed.includes(date)) return 'На эту дату уже назначен выходной.'
  const existing=(s.exceptions??[]).filter(i=>i.date===date)
  if (!slot&&existing.length) return 'Сначала уберите рабочие интервалы на эту дату.'
  if (slot) {
    if (![slot.open,slot.close].every(v=>/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v))||slot.open>=slot.close)
      return 'Укажите часы начала и окончания в пределах одного дня.'
    if (existing.some(i=>slot.open<i.close&&slot.close>i.open)) return 'Этот интервал пересекается с другим.'
  }
  if ((slot?s.exceptions:s.closed)?.length>=366) return 'Достигнут предел в 366 записей. Уберите прошедшие даты.'
}

export function intervals(s,refresh,anchor) {
  const date=h('input',{type:'date','data-field':'exceptions'}),
    start=h('input',{type:'time',value:s.open}), end=h('input',{type:'time',value:s.close})
  const message=h('p',{role:'status',class:'d-alert',hidden:true})
  function add(working) {
    const slot=working?{date:date.value,open:start.value,close:end.value}:null
    const issue=scheduleIssue(s,date.value,slot)
    if (issue) {
      message.textContent=issue
      message.hidden=false
      return
    }
    if (slot) {
      s.exceptions??=[]
      s.exceptions.push(slot)
      s.exceptions.sort((a,b)=>(a.date+a.open).localeCompare(b.date+b.open))
    } else {
      s.closed.push(date.value)
      s.closed.sort()
    }
    refresh(s,'[type=date]')
  }
  const rows=[...(s.exceptions??[]),...s.closed.map(date=>({date}))].sort((a,b)=>a.date.localeCompare(b.date))
  return anchor(s,stack(title('Исключения из графика'),
    note('Для короткого дня добавьте один интервал, для перерыва — два. Они заменят обычные часы на эту дату. Для выходного достаточно даты.'),
    grid(field('Дата',date),field('Начало',start),field('Конец',end)),
    row(btn('Добавить интервал',()=>add(true)),btn('Назначить выходной',()=>add(false))),message,
    rows.map(i=>{
      const label=dayLabel(i.date)+' · '+(i.open?i.open+'–'+i.close:'Выходной')
      return split(label,btn('Убрать',()=>{
        if (i.open) s.exceptions.splice(s.exceptions.indexOf(i),1)
        else s.closed.splice(s.closed.indexOf(i.date),1)
        refresh(s,'[type=date]')
      },'quiet',{'aria-label':'Убрать · '+label}))
    })))
}

// Preserve invalid input across re-renders. An empty field must never turn into a free tariff.
export function parseAmount(raw) {
  const value=raw.trim().replace(',','.')
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(value)) return raw
  const cents=Math.round(Number(value)*100)
  return cents<=1000000000?cents:raw
}

const moneyFor=c=>{
  const fmt=new Intl.NumberFormat(c.locale,{minimumFractionDigits:2,maximumFractionDigits:2,
    ...(c.currency?{style:'currency',currency:c.currency}:{})})
  return value=>value===null?'По согласованию':value===0?'Бесплатно':
    Number.isSafeInteger(value)?fmt.format(value/100):'Укажите сумму'
}
const path=(m,k)=>'fulfillment.methods.'+m.id+'.'+k
const payer=m=>m.payer==='carrier'?'Оплата службе':'Оплата продавцу'
const active=f=>f.methods.filter(m=>m.enabled)
const warning=(...children)=>h('div',{class:'d-alert',role:'status'},...children)
const labelFor=m=>m.name.trim()||kinds[m.kind]
const required={name:'название',eta:'срок передачи',terms:'условия',address:'адрес точки',hours:'часы выдачи'}

export function publicationIssues(f) {
  if (!f) return []
  const issues=[], names=new Set()
  if (!f.seller.trim()) issues.push({field:'fulfillment.seller',text:'Укажите сведения о продавце.'})
  for (const m of active(f)) {
    for (const [key,label] of Object.entries(required)) {
      if ((key==='hours'||key==='address')&&m.kind!=='pickup') continue
      if (!m[key].trim()) issues.push({field:path(m,key),text:labelFor(m)+' · укажите '+label})
    }
    const name=m.name.trim().normalize('NFKC').toLowerCase().replace(/\s+/g,' ')
    if (name&&names.has(name)) issues.push({field:path(m,'name'),reason:'duplicate',text:labelFor(m)+' · названия включённых способов должны различаться'})
    names.add(name)
  }
  return issues
}

export function closure(f) {
  if (f?.paused) return 'Приём новых заявок будет приостановлен. Ранее оформленные заказы останутся в работе.'
  if (f&&!active(f).length) return 'Нет включённых способов. После публикации покупатели не смогут оформить новую заявку.'
}

const changes={
  fulfillment:'Получение',seller:'Сведения о продавце',support:'Поддержка',bot:'Бот',paused:'Приём приостановлен',
  methods:'Способы',name:'Название',kind:'Вид получения',enabled:'Включён',cities:'Города или зоны',
  categories:'Категории',min:'Минимум товаров',fee:'Стоимость получения',freeFrom:'Бесплатно от',
  payer:'Кому платить',eta:'Срок передачи',terms:'Условия',address:'Адрес',hours:'Часы выдачи',code:'Код выдачи',
  partial:'Частичный выкуп',appointment:'По записи',quoteHours:'Часов на ответ',holdHours:'Часов на получение'
}

export function deliveryChange({state,t},r) {
  const {config,published}=state.edit, money=moneyFor(config)
  const methods=[...(config.fulfillment?.methods??[]),...(published.fulfillment?.methods??[])]
  const name=id=>methods.find(m=>m.id===id)?.name||id
  const key=r.path.at(-1)
  function show(value,k=key) {
    if (value===undefined||value==='') return t('empty')
    if (typeof value==='boolean') return t(value?'yes':'no')
    if (k==='fee') return money(value)
    if (k==='min'||k==='freeFrom') return value?money(value):'Без ограничения'
    if (k==='kind') return kinds[value]
    if (k==='payer') return value==='carrier'?'Службе':'Продавцу'
    if (Array.isArray(value)) return value.map(item=>{
      if (typeof item==='object') return show(item,'method')
      if (k==='categories') return config.categories.find(cat=>cat.id===item)?.title||item
      return k==='methods'?name(item):item
    }).join(k==='methods'?'\n\n':', ')||t('empty')
    if (value&&typeof value==='object') return Object.entries(value)
      .filter(([field,v])=>changes[field]&&v!==''&&(!Array.isArray(v)||v.length))
      .map(([field,v])=>changes[field]+' · '+show(v,field)).join('\n')
    return String(value)
  }
  return {label:r.path.map((k,i)=>i===2?name(k):changes[k]||k).join(' / '),show}
}

export function deliveryPreview(c) {
  const f=c.fulfillment, money=moneyFor(c)
  const info=stack(title('Продавец'),f.seller||'Сведения о продавце не заполнены',
    f.support&&note('Поддержка в Telegram · @'+f.support),f.bot&&note('Бот · @'+f.bot))
  if (closure(f)) return stack(info,warning(closure(f)))
  const methods=active(f)
  const cities=[...new Set(methods.flatMap(m=>m.cities))]
  const city=select([['','Другой город'],...cities.map(v=>[v,v])],cities[0]??'',paint)
  const category=select(c.categories.filter(cat=>cat.active&&cat.kind==='safe').map(cat=>[cat.id,cat.title]),undefined,paint)
  const sum=h('input',{inputmode:'decimal',value:'1000',oninput:paint})
  const output=h('div',{class:'d-stack','aria-live':'polite'})
  function paint() {
    const total=parseAmount(sum.value)
    if (!Number.isSafeInteger(total)||!total) return output.replaceChildren(note('Введите сумму товаров больше нуля.'))
    const available=methods.filter(m=>accepts(m,city.value,total,[category.value]))
    if (!available.length) return output.replaceChildren(note('Для этого города, категории и суммы нет подходящих способов.'))
    output.replaceChildren(...available.map(m=>{
      const fee=tariff(m,total)
      return card(split(h('strong',null,m.name),badge(money(fee))),m.eta,m.terms,
        m.kind==='pickup'&&[m.address,m.hours,m.appointment&&'По записи'],
        personal(m)&&note('На получение · '+m.holdHours+' раб. ч.'+(m.code?' · по одноразовому коду':'')),
        fee===null&&note('На ответ после расчёта · '+m.quoteHours+' раб. ч.'),
        m.min>0&&note('Заказ от '+money(m.min)),m.freeFrom>0&&note('Бесплатно от '+money(m.freeFrom)),
        fee!==0&&note(payer(m)),h('strong',null,fee===null?money(total)+' за товары + доставка по согласованию':'Итого · '+money(total+fee)),
        note('Данные для оформления · '+fields(m).map(k=>labels[k]).join(', ')))
    }))
  }
  paint()
  return stack(info,title('Проверка способов получения'),
    grid(cities.length>0&&field('Город или зона',city),field('Категория',category),field('Сумма товаров',sum)),output)
}

export function deliveryPanel(ctx,ed,owner,dirty,refresh,anchor,move) {
  const c=ed.config, f=c.fulfillment
  if (!owner) return note('Способы получения настраивает владелец магазина.')
  if (!f) return card(title('Как покупатель получит заказ'),
    note('Сейчас покупатель оставляет контакт. Этот порядок сохранится до публикации новых условий.'),
    grid(card(title('Встреча'),note('Договоритесь о месте и времени. Адрес магазина не нужен.')),
      card(title('Доставка'),note('Отвезите сами, вызовите курьера или отправьте посылку в пункт выдачи.')),
      card(title('Самовывоз'),note('Включайте только для публичной точки с адресом и часами работы.'))),
    row(btn('Настроить способы',()=>{
      c.fulfillment={seller:c.name,support:'',bot:'',paused:false,methods:[]}
      refresh(c.fulfillment,'textarea')
    },'primary'),btn('Приостановить заявки',()=>{
      c.fulfillment={seller:c.name,support:'',bot:'',paused:true,methods:[]}
      refresh(c.fulfillment,'textarea')
    })))
  const money=moneyFor(c)
  const template=select(templates.map(([k,label])=>[k,label]),ed.template??'meet',v=>{ed.template=v})
  const add=()=>{
    const m=preset(template.value,'way'+crypto.randomUUID())
    f.methods.push(m)
    ed.open.add(m)
    refresh(m,'[data-field$=".name"]')
  }
  const nameOf=(o,k)=>o===f?'fulfillment.'+k:path(o,k)
  const input=(o,k,label,opts={},hint='',changed)=>field(label,h(opts.rows?'textarea':'input',{
    value:o[k],'data-field':nameOf(o,k),...opts,oninput:e=>{
      const value=e.target.value
      o[k]=opts.type==='number'&&value!==''?Number(value):value
      dirty()
      changed?.()
    }}),hint)
  const hours=(m,k,label)=>input(m,k,label,{type:'number',min:1,max:720,step:1},'От 1 до 720 рабочих часов')
  const toggle=(m,k,label)=>{
    const control=check(label,m[k],v=>{
      m[k]=v
      ed.open.add(m)
      refresh(m,'[data-field$=".'+k+'"]')
    })
    control.querySelector('input').dataset.field=path(m,k)
    return control
  }
  function edit(m) {
    const heading=h('span'), buyer=note('')
    const describe=()=>{
      heading.textContent=[labelFor(m),m.enabled?'Включён':'Выключен',money(m.fee)].join(' · ')
      const keys=fields(m).filter(k=>!optional.includes(k))
      buyer.textContent='Обязательные данные покупателя · '+keys.map(k=>labels[k]).join(', ')
    }
    describe()
    const rate=m.fee===null?'quote':m.fee===0?'free':'fixed'
    const price=select([['quote','Согласовать с покупателем'],['fixed','Фиксированная сумма'],['free','Бесплатно']],rate,v=>{
      m.fee=v==='quote'?null:v==='free'?0:''
      if (v==='free') {m.freeFrom=0;m.payer='seller'}
      ed.open.add(m)
      refresh(m,v==='fixed'?'[data-field$=".fee"]':'[data-field$=".rate"]')
    })
    price.dataset.field=path(m,'rate')
    const amount=(k,label,hint='')=>field(label+(c.currency?' · '+c.currency:''),h('input',{
      value:typeof m[k]==='number'?m[k]/100:m[k],inputmode:'decimal','data-field':path(m,k),maxlength:12,
      oninput:e=>{
        m[k]=parseAmount(e.target.value)
        dirty()
        describe()
      }}),hint)
    const type=select(Object.entries(kinds),m.kind,v=>{
      Object.assign(m,{kind:v,code:false,partial:false,appointment:false,address:'',hours:''})
      ed.open.add(m)
      refresh(m,'[data-field$=".kind"]')
    })
    type.dataset.field=path(m,'kind')
    const cities=h('input',{'data-field':path(m,'cities'),value:m.cities.join(', '),placeholder:'Все города',oninput:e=>{
      m.cities=e.target.value.split(',').map(c=>c.trim()).filter(Boolean)
      dirty()
      describe()
    }})
    const allowed=c.categories.filter(cat=>cat.kind==='safe')
    const categories=h('details',null,h('summary',{'data-field':path(m,'categories')},'Ограничения по категориям'),
      note('Без отметок подходят все разрешённые товары. Если выбраны категории, в них должны входить все товары корзины.'),
      row(allowed.map(cat=>check(cat.title,m.categories.includes(cat.id),v=>{
        m.categories=v?[...m.categories,cat.id]:m.categories.filter(x=>x!==cat.id)
        dirty()
      }))))
    const point=m.kind==='pickup'
    return anchor(m,h('details',{class:'d-card',open:ed.open.has(m),ontoggle:e=>{
      if (!e.target.isConnected) return
      if (e.target.open) ed.open.add(m)
      else ed.open.delete(m)
    }},h('summary',null,heading),
    stack(split(toggle(m,'enabled','Предлагать покупателю'),move(f.methods,m)),
      grid(input(m,'name','Название',{maxlength:80},'Уникальное для каждого включённого способа',describe),
        m.carrier==='custom'?field('Вид получения',type):stack(note('Вид получения'),badge(kinds[m.kind]))),
      point&&card(title('Точка самовывоза'),note('Покупатели увидят этот адрес. Укажите только публичную точку.'),
        grid(input(m,'address','Адрес точки и ориентир',{maxlength:300}),input(m,'hours','Часы работы и исключения',{maxlength:300})),
        toggle(m,'appointment','Только по записи')),
      grid(field('Города или зоны',cities,'Перечислите через запятую или оставьте пустым. Для разных тарифов добавьте несколько способов.'),
        input(m,'eta','Срок и окно передачи',{maxlength:300,placeholder:'Например, на следующий рабочий день'})),
      input(m,'terms','Условия получения и оплаты',{rows:3,maxlength:1500},
        'Укажите ограничения, когда и кому платить. Для курьера уточните, кто его вызывает.'),
      title('Стоимость и сроки'),
      grid(field('Тариф',price),rate==='fixed'&&amount('fee','Стоимость получения'),
        rate!=='free'&&field('Кому платить за доставку',select([['seller','Продавцу'],['carrier','Службе']],m.payer,v=>{m.payer=v;dirty()}))),
      grid(amount('min','Минимальная сумма товаров','0 — без минимума'),
        rate!=='free'&&amount('freeFrom','Бесплатно от','0 — без порога'),
        hours(m,'quoteHours','Срок ответа на предложение'),personal(m)&&hours(m,'holdHours','Срок получения после готовности')),
      personal(m)&&toggle(m,'code','Проверять одноразовый код при выдаче'),
      shipping(m)&&toggle(m,'partial','Служба допускает частичный выкуп'),
      categories,buyer,
      row(btn('Удалить способ из черновика',()=>ctx.run(async()=>{
        if (!await ctx.confirm('Удалить способ?',labelFor(m)+' · условия ранее оформленных заказов сохранятся.','Удалить',true)) return
        ed.open.delete(m)
        f.methods.splice(f.methods.indexOf(m),1)
        refresh(f,'[data-add]')
      }),'quiet')))))
  }
  return anchor(f,stack(
    card(split(title('Приём заявок'),badge(f.paused?'На паузе':'Включено способов · '+active(f).length)),
      check('Приостановить новые заявки',f.paused,v=>{f.paused=v;refresh(f,'input[type=checkbox]')}),
      closure(f)?warning(closure(f)):note('Новые условия вступят в силу после публикации. Ранее оформленные заказы сохранят свои условия.')),
    card(title('Продавец и связь'),
      input(f,'seller','Сведения о продавце',{rows:2,maxlength:500},'Будут видны покупателям. Не указывайте адрес закрытого склада.'),
      grid(input(f,'support','Поддержка в Telegram',{maxlength:32,placeholder:'Имя без @'},'Необязательно, 5–32 символа'),
        input(f,'bot','Имя бота в Telegram',{maxlength:32,placeholder:'Имя без @'},'Необязательно, должно оканчиваться на bot'))),
    card(title('Способы получения'),
      note('Каждый способ добавляется выключенным. Заполните срок и условия, затем отметьте «Предлагать покупателю». Самовывоз необязателен.'),
      field('Шаблон',template),row(btn('Добавить способ',add,'primary',{'data-add':true,disabled:f.methods.length>=40}),
        f.methods.length>=40&&note('Достигнут предел в 40 способов.'))),
    f.methods.map(edit)))
}
