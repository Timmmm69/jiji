import { h, btn, card, stack, row, split, grid, badge, note, field, form, submit, reason, day, title, select, check } from './ui.mjs'
import { dateKey, shiftDate, startOfDay } from './time.mjs'
import { digest, health, report } from './insights.mjs'

const rights={content:'content',receive:'receiveRight',price:'price',stock:'stock',publish:'rightsPublish',reports:'reports'}
function permissions(t,initial) {
  const values=new Set(initial)
  const element=stack(title(t('extraRights')),grid(...Object.entries(rights).map(([key,label])=>
    check(t(label),values.has(key),on=>on?values.add(key):values.delete(key)))))
  return {element,values}
}
const password=()=>h('input',{required:true,autocomplete:'current-password',type:'password',maxlength:256})
const heading=(ctx)=>split(h('h1',null,ctx.t(ctx.section)),btn(ctx.t('refresh'),ctx.redraw,'quiet'))

export async function team(ctx) {
  const {root,t,call,redraw,confirm,notify}=ctx
  const {users}=await call('team.list')
  const login=h('input',{required:true,minlength:2,maxlength:64,autocomplete:'off'})
  const pass=password(),extra=permissions(t),hint=note(t('sellerHint'))
  const role=select(['seller','editor'].map(k=>[k,t(k)]),'seller',k=>{
    extra.element.hidden=k!=='seller'
    hint.textContent=t(k+'Hint')
  })
  const invite=h('details',{class:'d-card'},h('summary',null,t('invite')),form(ctx,async()=>{
    const data={login:login.value.trim(),role:role.value,password:pass.value,rights:role.value==='editor'?[]:[...extra.values]}
    let result
    try { result=await call('team.invite',data) } finally {pass.value=''}
    if(!ctx.active())return
    const output=h('input',{value:result.token,readonly:true,autocomplete:'off',onfocus:e=>e.target.select()})
    invite.replaceChildren(h('summary',null,t('invite')),stack(title(data.login),note(t('inviteHint')),
      field(t('inviteCode'),output),split(t('ticketUntil'),day(result.expiresAt,ctx.ui.config.timezone)),btn(t('close'),redraw)))
    output.focus()
  },field(t('login'),login,t('loginHint')),field(t('role'),role),hint,extra.element,field(t('ownerPassword'),pass),submit(t('issue'))))
  root.append(heading(ctx),invite)
  for(const user of users) {
    const box=card(split(title(user.login),badge(t(user.role))),note(t(user.active?'active':'inactive')))
    if(user.role!=='owner') {
      const confirmPassword=password(),grants=permissions(t,user.rights)
      const enabled=h('input',{type:'checkbox',checked:user.active})
      const controls=h('details',null,h('summary',null,t('editRights')),form(ctx,async()=>{
        const data={id:user.id,active:enabled.checked,rights:[...grants.values]}
        if(!await confirm(t('editRights'),stack(user.login,t(data.active?'active':'inactive'),
          data.rights.map(k=>t(rights[k])).join(', '),note(t('revokeNote'))),t('confirm'),!data.active)) return
        try {await call('team.update',{...data,password:confirmPassword.value})} finally {confirmPassword.value=''}
        notify(t('saved'))
        await redraw()
      },h('label',{class:'d-check'},enabled,t('enable')),user.role==='seller'?grants.element:note(t('editorHint')),
      note(t('revokeNote')),field(t('ownerPassword'),confirmPassword),submit(t('save'))))
      box.append(controls)
    }
    root.append(box)
  }
}

export async function audit(ctx) {
  const {t,call,run}=ctx
  const root=stack(), actor=h('input',{maxlength:120}), entity=h('input',{maxlength:120}),from=h('input',{type:'date'})
  let search={}
  function describe(k,v) {
    if(typeof v==='boolean')return t(v?'yes':'no')
    if(['total','amount','price','oldPrice','newPrice'].includes(k))return ctx.ui.money(v)
    if(k==='status')return t('order.status.'+v)||t(v==='unknown'?'indeterminate':v)||v
    if(k==='role')return t(v)||v
    if(k==='action')return t('audit.action.'+v)||v
    return String(v)
  }
  ctx.root.append(heading(ctx),note(t('auditHint')),form(ctx,async()=>{
    search={actor:actor.value.trim(),entity:entity.value.trim(),from:from.value?startOfDay(from.value,ctx.ui.config.timezone):''}
    before=undefined
    root.replaceChildren()
    await page()
  },grid(field('Логин или ID сотрудника',actor),field('Номер заказа или ID объекта',entity),field('Начиная с',from)),
    row(submit('Найти'),btn('Сбросить',ctx.redraw))),root)
  let before
  const more=btn(t('more'),()=>run(page))
  async function page() {
    const limit=30
    const {items}=await call('report.history',{limit,before,...search})
    more.remove()
    if(!items.length&&!before)root.append(note(t('noData')))
    for(const item of items) {
      root.append(card(split(title(t('event.'+item.type)||item.type),note(day(item.at,ctx.ui.config.timezone))),
        note(t('author')+' · '+item.actorId),note(t('entity')+' · '+item.entityId),
        Object.entries(item.details).map(([k,v])=>split(t('audit.'+k)||t(k)||k,describe(k,v)))))
    }
    if(items.length===limit) { before=items.at(-1).id;root.append(more) }
  }
  await page()
}

export async function inbox(ctx) {
  const {t,root,call,write,confirm,redraw,notify}=ctx
  const offset=Number(ctx.params?.get('offset')||0)
  const status=await call('telegram.status',{offset})
  const label=k=>t(k==='unknown'?'indeterminate':k)||k
  const end=offset+status.items.length
  const pages=()=>{
    if(!offset && status.total<=status.items.length) return
    root.append(row(offset>0 && btn(t('back'),()=>ctx.go('inbox?offset='+Math.max(0,offset-100))),
      status.items.length>0 && note((status.items.length===1?end:(offset+1)+'–'+end)+' / '+status.total),
      end<status.total && btn(t('next'),()=>ctx.go('inbox?offset='+(offset+100)))))
  }
  root.append(heading(ctx),split(title(t(status.enabled?'enabled':'disabled')),badge(t(status.mode))),
    h('div',{class:'d-delivery-counts'},['retryable','pending','failed','unknown'].map(k=>card(note(label(k)),title(status[k])))))
  if(ctx.ui.can('settings')&&ctx.ui.mode!=='local')root.append(await health(ctx))
  if(status.cloud) {
    const usage=status.cloud
    const count=k=>usage[k].toLocaleString('ru-RU')+' / '+usage.limits[k].toLocaleString('ru-RU')
    root.append(card(title(t('cloudUsage')),
      split(t('cloudTick'),usage.lastTick?day(usage.lastTick,ctx.ui.config.timezone):'—'),
      (!usage.tasks||usage.late)&&h('p',{class:'d-alert'},t(usage.tasks?'cloudTasksLate':'cloudTasksOff')),
      split(t('cloudRequest'),count('requests')),split(t('cloudRead'),count('reads')),
      split(t('cloudWrite'),count('writes')),
      usage.level!=='normal'&&h('p',{class:'d-alert'},t('cloudNearLimit')),note(t('cloudEstimate'))))
  }
  pages()
  if(!status.items.length)root.append(note(t('noData')))
  for(const item of status.items) {
    const unknown=item.state==='unknown', why=reason()
    const subject=(t('event.'+item.type)||item.type)+(item.orderNumber?' № '+item.orderNumber:'')
    root.append(card(split(title(subject),badge(label(item.state))),
      split(day(item.at,ctx.ui.config.timezone),note(t('attempts')+' · '+item.attempts)),note(item.id),
      unknown&&item.retryable&&h('p',{class:'d-alert'},t('retryWarning')),
      status.enabled&&!item.retryable&&(unknown||item.state==='failed')&&note(t('deliveryExpired')),
      item.retryable&&form(ctx,async()=>{
        if(!await confirm(t('retryDelivery'),stack(subject,unknown&&t('retryWarning'),item.id,why.value),t('confirm'),unknown)) return
        try {
          await write('telegram.retry',{id:item.id,reason:why.value.trim(),
            expectedState:item.state,expectedAttempts:item.attempts})
        } catch(e) {
          if(e.code!=='CONFLICT' && e.code!=='INVALID_STATE') throw e
          notify(t('deliveryChanged'))
          return redraw()
        }
        notify(t('queued'))
        await redraw()
      },field(t('reason'),why),submit(t('retryDelivery')))))
  }
  if(status.items.length>1) pages()
}

export function period(from,to,timeZone='UTC') {
  if(!from||!to||from>to||!shiftDate(from,0)||!shiftDate(to,0)) return null
  const start=startOfDay(from,timeZone), end=startOfDay(shiftDate(to,1),timeZone)
  return start<end?{from:start,to:end}:null
}

export function totals(items) {
  return Object.fromEntries(['sold','returned','net','amount'].map(k=>[k,items.reduce((s,item)=>s+item[k],0)]))
}

export async function reports(ctx) {
  const {t,root,call,ui,state,go}=ctx
  const today=dateKey(new Date(),ui.config.timezone)
  const filters=state.period??={from:shiftDate(today,-29),to:today,filter:'allVariants'}
  const from=h('input',{type:'date',required:true,value:filters.from})
  const to=h('input',{type:'date',required:true,value:filters.to})
  const output=stack()
  async function load() {
    const dates=period(from.value,to.value,ui.config.timezone)
    if(!dates){output.replaceChildren(note(t('badDates')));return}
    Object.assign(filters,{from:from.value,to:to.value})
    const [data,summary]=await Promise.all([call('report.demand',dates),report(ctx,dates)])
    const results=grid()
    const items=data.items.slice().sort((a,b)=>b.unmet-a.unmet||b.waiting-a.waiting||b.sold-a.sold||a.title.localeCompare(b.title,'ru'))
    const stats=obj=>Object.entries(obj).map(([k,v])=>split(t(k),h('strong',null,k==='amount'?ui.money(v):v)))
    function apply() {
      const words=(filters.query||'').trim().toLowerCase().split(/\s+/)
      const list=items.filter(i=>(filters.filter==='needs'?i.unmet:filters.filter==='withSales'?i.sold||i.returned:true)
        && words.every(word=>i.title.toLowerCase().includes(word)))
      results.replaceChildren()
      if(!list.length)results.append(note(t('noData')))
      let cursor=0
      const more=btn(t('more'),page)
      function page() {
        more.remove()
        for(const item of list.slice(cursor,cursor+24)){
          const {variantId,title:name,sold,returned,net,amount,free,waiting,unmet}=item
          results.append(card(title(name),...stats({sold,returned,net,amount,free,waiting,uncovered:unmet}),
            row(btn(t('products'),()=>go('products/'+encodeURIComponent(variantId))),
              unmet>0&&ui.can('stock')&&btn('Исправить остаток',()=>go('adjust/'+encodeURIComponent(variantId))))))
        }
        cursor+=24
        if(cursor<list.length) results.append(more)
      }
      page()
    }
    const filter=select(['allVariants','needs','withSales'].map(k=>[k,t(k)]),filters.filter,k=>{filters.filter=k;apply()})
    output.replaceChildren(grid(card(title(t('turnover')),...stats(totals(items))),
      card(title(t('reports')),...stats({people:data.people,uncovered:data.unmet}),note(t('asOf')))),
      summary,card(title(t('zero')),note(t('zeroHint')),data.zero.length?stack(...data.zero.map(x=>split(x.label,badge(x.count)))):note(t('noData'))),
      grid(field(t('filterReport'),filter),field(t('reportSearch'),h('input',{type:'search',value:filters.query||'',
        oninput:e=>{filters.query=e.target.value;apply()}}))),results)
    apply()
  }
  root.append(h('h1',null,t('reports')),form(ctx,load,
    row(...[1,7,30].map(n=>btn(n===1?'Сегодня':n+' дней',()=>ctx.run(async()=>{
      from.value=shiftDate(today,1-n);to.value=today;await load()
    })))),grid(field(t('from'),from),field(t('to'),to)),
    note(t('reportHint')+' · '+ui.config.timezone),submit(t('refresh'))),output)
  await load()
  if(ui.can('settings'))root.append(await digest(ctx))
}
