import {h,btn,stack,card,split,field,form,note,title,select,submit,badge} from './ui.mjs'
const types={admin:'Администратор',seller:'Продавец',editor:'Редактор'}
const hints={
 admin:'Заявки, касса, склад, приёмка, цены, отчёты и публикация контента. Без управления сотрудниками и настройками владельца.',
 seller:'Работа с заявками и продажами. Без изменения цен и остатков вручную.',
 editor:'Редактирование карточек и контента. Без продаж, публикации и доступа к заявкам.'
}
function choose(value){
 const hint=note(hints[value])
 const input=select(Object.entries(types),value,next=>{hint.textContent=hints[next]})
 return {input,view:field('Права в магазине',input,hint)}
}
const who=m=>stack(title(m.username?'@'+m.username:m.label),note((m.username?m.label+' · ':'')+'Telegram ID · '+m.user))
export async function telegramTeam(ctx){
 const {call,notify,confirm,redraw,root}=ctx
 const {members,pending=[]}=await call('team.telegramList')
 const fieldName=h('input',{placeholder:'@username',autocomplete:'off',autocapitalize:'none',autocorrect:'off',
   spellcheck:'false',required:true,maxlength:33,dir:'ltr'})
 const selection=choose('seller')
 const warning=h('p',{class:'d-alert',role:'alert',hidden:true})
 function warn(text){warning.textContent=text;warning.hidden=false}
 fieldName.addEventListener('input',()=>{warning.hidden=true})
 const add=form(ctx,async()=>{
  warning.hidden=true
  const username=fieldName.value.trim().replace(/^@/,'').toLowerCase()
  if(!/^[a-z][a-z0-9_]{0,31}$/.test(username)||username==='oblako_shop_mg_bot'){
   warn('Введите личный @username без пробелов и ссылок.')
   return
  }
  if(members.some(m=>m.active&&m.username===username))return warn('Этот человек уже имеет доступ.')
  if(pending.some(p=>p.username===username&&p.expires>Date.now()))return warn('Приглашение уже ожидает входа.')
  const type=selection.input.value
  if(!await confirm('Пригласить сотрудника?',stack(title('@'+username),types[type],note(hints[type]),
    note('Проверьте ник. Роль получит тот, кому он принадлежит при входе в течение 24 часов.')),'Пригласить'))return
  try{await call('team.telegramInvite',{username,type})}catch(e){
   if(e.code==='DUPLICATE')return warn('Доступ уже выдан или приглашение создано. Обновите список.')
   if(e.code==='VALIDATION')return warn('Проверьте @username и выбранную роль.')
   throw e
  }
  await redraw()
  notify('Приглашение создано. Попросите сотрудника нажать «Старт» в боте.')
 },field('Ник в Telegram',fieldName),selection.view,warning,submit('Пригласить'))
 root.append(card(title('Добавить сотрудника'),add,
  note('Сотруднику достаточно отправить /start боту @oblako_shop_mg_bot. Приглашение действует 24 часа.')))
 if(pending.length)root.append(title('Ожидают входа'))
 for(const p of pending){
  const until=new Date(p.expires).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})
  root.append(card(title('@'+p.username),split(badge(types[p.type]),note('До '+until)),
    btn('Отменить приглашение',()=>ctx.run(async()=>{
     if(!await confirm('Отменить приглашение?',stack('@'+p.username,types[p.type]),'Отменить приглашение',true))return
     try{await call('team.telegramCancel',{id:p.id})}catch(e){
      if(e.code!=='CONFLICT')throw e
      await redraw()
      notify('Список изменился. Проверьте активных сотрудников.')
      return
     }
     await redraw()
     notify('Приглашение отменено')
    }),'quiet')))
 }
 if(members.some(m=>m.type!=='owner'))root.append(title('Доступ через Telegram'))
 for(const m of members){
  if(m.type==='owner')continue
  const active=m.active===1
  const box=card(who(m),split(badge(types[m.type]),note(active?'Доступ открыт':'Отозван')))
  const action=async revoke=>{
   const type=role.input.value
   if(!revoke&&type===m.type)return
   if(!await confirm(revoke?'Отозвать доступ?':'Изменить права?',stack(who(m),!revoke&&types[type],
     note('Открытые сеансы этого сотрудника завершатся.')),revoke?'Отозвать':'Изменить',revoke))return
   await call(revoke?'team.telegramRevoke':'team.telegramRole',{user:m.user,revision:m.revision,type})
   notify(revoke?'Доступ отозван':'Права изменены')
   await redraw()
  }
  const role=choose(m.type)
  if(active)box.append(h('details',null,h('summary',null,'Изменить права'),stack(role.view,
   btn('Сохранить',()=>ctx.run(()=>action(false)),'primary'))),btn('Отозвать доступ',()=>ctx.run(()=>action(true)),'danger'))
  else box.append(note('Для повторного доступа создайте приглашение по текущему @username.'))
  root.append(box)
 }
 return new Set(members.filter(x=>x.type!=='owner').map(x=>x.actor))
}
