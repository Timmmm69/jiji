import { h, btn, card, stack, row, split, grid, note, field, form, submit, day, title } from './ui.mjs'

const disclosure=(label,...children)=>h('details',{class:'d-card'},h('summary',null,label),stack(...children))
const amount=(label,minor)=>field(label,h('input',{type:'number',step:'0.01',min:0,max:1e10,required:true,value:(minor/100).toFixed(2)}))
const value=field=>Math.round(field.querySelector('input').valueAsNumber*100)
const duration=ms=>ms==null?'—':Math.round(ms/60000)+' мин'
const labels={catalog:'Каталог',item:'Карточка',cart:'Корзина',address:'Получение',sent:'Заявка',received:'Завершение',
  invite:'Приглашение',saved:'Подписки',help:'Помощь',orders:'Заказы',order:'Заказ',mini:'Mini App',bot:'Бот'}

export async function health(ctx){
  const {ui,go,run,write,redraw}=ctx
  const info=await ctx.call('report.health')
  const save=async params=>{await write('report.monitor',params);await redraw()}
  const bonus=amount('Бонус после первой покупки друга · '+ui.config.currency,info.campaign)
  return stack(card(title('Оформление'),split(info.open?'Витрина работает':info.paused?'Приём приостановлен':'Витрина недоступна',
    'Способов получения · '+info.methods),
    info.missing.length>0&&note('Проверьте разделы — '+info.missing.join(', ')),
    row(btn('Новые · '+(info.fresh||0),()=>go('orders')),btn('Просрочено · '+(info.late||0),()=>go('orders?task=late')),
      btn('Настройки',()=>go('settings')))),
    info.requests.length>0&&disclosure('Запросы об удалении данных · '+info.requests.length,
      note('Отмечайте завершение только после фактической обработки запроса. Учитывайте обязательные сроки хранения.'),
      info.requests.map(x=>split(x.user_id,btn(x.deletion==='pending'?'Взять в работу':'Завершить',()=>run(async()=>{
        if(x.deletion==='review'&&!await ctx.confirm('Запрос обработан?',x.user_id,'Завершить'))return
        await save({action:'review',user:x.user_id,status:x.deletion==='pending'?'review':'done'})
      }))))),
    disclosure('Программа приглашений',form(ctx,async()=>{
      if(await ctx.confirm('Изменить бонус?',ui.money(value(bonus)),'Сохранить'))
        await save({action:'campaign',amount:value(bonus),previous:info.campaign})
    },bonus,note('Ноль отключает новые бонусы. Уже выданные сохраняются.'),submit('Сохранить'))))
}

export async function digest(ctx,onlyDue=false){
  const data=await ctx.call('report.digest')
  const {ui}=ctx
  const edit=options=>ctx.run(async()=>{await ctx.write('report.monitor',options);await ctx.redraw()})
  if(onlyDue&&!data.due)return
  return card(title('Сводка за неделю'),
    !!data.end&&stack(note('За семь дней до '+day(data.end,ui.config.timezone)),
      split('Заявок',data.created),split('Продаж',data.sold),split('Продано на',ui.money(data.amount)),
      split('Истёк срок',data.expired),split('Возвратов, шт.',data.returns)),
    !onlyDue&&note(data.subscribed?'Следующий выпуск в кабинете · '+day(data.next,ui.config.timezone):'Показывать на главной кабинета раз в неделю.'),
    row(data.due&&btn('Прочитано',()=>edit({action:'seen'})),
      !onlyDue&&btn(data.subscribed?'Отписаться':'Подписаться',()=>edit({action:'digest',active:!data.subscribed}))))
}

export async function report(ctx,dates){
  const {ui,call,run,t}=ctx
  const current=stack()
  async function load(offset=0){
    const data=await call('report.insights',{...dates,offset})
    const {finance:f}=data
    const editing=data.sales.map(x=>{
      const received=amount('Получено',x.received??x.total)
      const expense=amount('Пересылка',x.expense??0)
      return disclosure('№ '+x.seq+' · '+ui.money(x.total)+(x.received==null?' · сверить':' · сверено'),
        form(ctx,async()=>{
          await ctx.write('report.reconcile',{id:x.id,received:value(received),expense:value(expense),previous:{received:x.received,expense:x.expense}})
          ctx.notify(t('saved'));await load(offset)
        },note(day(x.at,ui.config.timezone)),grid(received,expense),submit('Подтвердить')))
    })
    current.replaceChildren(grid(
      card(title('Получение'),data.methods.length?data.methods.map(x=>split(x.name,x.n)):note(t('noData'))),
      card(title('Сроки'),split('До согласования',duration(data.agreed)),split('До отправки',duration(data.dispatched)),
        split('С нарушением срока',data.late),split('Возвратов, шт.',data.returns)),
      card(title('Сверка продаж'),split('Сверено',f.checked+' из '+data.sold),split('Получено',ui.money(f.received)),
        split('Расходы на отправку',ui.money(f.expense)),split('После пересылки',ui.money(f.received-f.expense)))),
      ...(editing.length?[disclosure('Поступления и расходы',editing,row(
        offset>0&&btn('Назад',()=>run(()=>load(offset-20))),data.more&&btn(t('more'),()=>run(()=>load(offset+20)))) )]:[]),
      ...(ui.config.features?.analytics?[disclosure('Действия в Mini App',note('Только действия с согласием пользователя. Один человек может выполнить действие несколько раз.'),
        data.steps.length?data.steps.map(x=>split(labels[x.stage]+' · '+labels[x.source],x.n)):note(t('noData')))]:[]),
      disclosure('Работа команды',data.actors.length?data.actors.map(x=>split(x.login+' · '+(t('event.'+x.type)||x.type),x.n)):note(t('noData'))))
  }
  await load()
  return current
}
