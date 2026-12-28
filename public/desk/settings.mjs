import { h, btn, field, reason, form, submit, select, day, title, note, row, split, stack, card, grid, badge } from './ui.mjs'
import { editorTabs, editorSurfaces, sample, editPanel } from './editor.mjs'
import { closure, deliveryPreview, publicationIssues, deliveryChange } from './fulfillment.mjs'

const isObject=v=>v!==null && typeof v==='object'
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const union=(a,b)=>new Set([...Object.keys(a),...Object.keys(b)])
const keyed=rows=>Object.fromEntries(rows.map(r=>[r.id,r]))

// Dotted registry keys stay atomic. Ordered collections compare by stable ID.
export function differences(a,b,path=[]) {
  if(eq(a,b)) return []
  if(isObject(a)&&isObject(b)) {
    if(Array.isArray(a)&&Array.isArray(b)&&[...a,...b].every(r=>r?.id)) {
      const idsA=a.map(r=>r.id), idsB=b.map(r=>r.id)
      return [...(eq(idsA,idsB)?[]:[{path,before:idsA,after:idsB}]),...differences(keyed(a),keyed(b),path)]
    }
    if(!Array.isArray(a)&&!Array.isArray(b)) {
      return [...union(a,b)].flatMap(k=>!path.length&&k==='version'?[]:differences(a[k],b[k],[...path,k]))
    }
  }
  return [{path,before:a,after:b}]
}

// Concurrent structural edits to arrays require a choice of the entire ordered list.
export function mergeDraft(base,local,remote) {
  const config=structuredClone(remote), conflicts=[]
  function walk(dst,original,mine,theirs,path) {
    for(const k of union(original,mine)) {
      if(!path.length && k==='version') continue
      const a=original[k],b=mine[k],c=theirs[k]
      if(eq(a,b)||eq(b,c)) continue
      const apply=()=>{if(b===undefined) delete dst[k]; else dst[k]=structuredClone(b)}
      if(eq(a,c)) apply()
      else if([a,b,c].every(v=>isObject(v)&&!Array.isArray(v))) walk(dst[k],a,b,c,[...path,k])
      else conflicts.push({path:[...path,k],before:c,after:b,apply})
    }
  }
  walk(config,base,local,remote,[])
  return {config,conflicts}
}

function showValue(t,v) {
  if(v===undefined||v===null||v==='') return t('empty')
  if(typeof v==='boolean') return t(v?'yes':'no')
  if(Array.isArray(v)) return v.map(x=>showValue(t,x)).join(', ')||t('empty')
  if(isObject(v)) return Object.entries(v).map(([k,x])=>(t(k)||k)+' · '+showValue(t,x)).join('\n')
  return String(v)
}

function diffRows(ctx,rows,choose=false) {
  const {t}=ctx
  if(!rows.length) return note(t('noChanges'))
  return stack(...rows.map(r=>{
    const delivery=r.path[0]==='fulfillment'&&deliveryChange(ctx,r)
    return card(h('strong',null,delivery?.label||r.path.map(k=>t(k)||k).join(' / ')),
      grid(...['before','after'].map(k=>stack(note(t(choose?k==='before'?'current':'yours':k)),
        h('div',{class:'d-copy'},delivery?delivery.show(r[k]):showValue(t,r[k]))))),
      choose&&field(t('action'),select([['current',t('current')],['yours',t('yours')]],'current',v=>{r.mine=v==='yours'})))
  }))
}

const draft=data=>data.draft??data.published
export function ownerChanges(published,config) {
  return ['currency','locale','contact','hours','timezone','schedule','features','fulfillment'].some(k=>!eq(published[k],config[k])) ||
    !eq(published.pages.filter(p=>p.id!=='help'),config.pages.filter(p=>p.id!=='help'))
}

export function load(data,config=draft(data)) {
  const copy=structuredClone(config)
  const publishedItems=new WeakSet()
  for(const cat of copy.categories) {
    const before=data.published.categories.find(p=>p.id===cat.id)
    if(!before) continue
    publishedItems.add(cat)
    for(const field of cat.fields) if(before.fields.some(f=>f.id===field.id)) publishedItems.add(field)
  }
  return {...data,config:copy,base:structuredClone(draft(data)),dirty:!eq(config,draft(data)),
    publishedItems,anchors:new WeakMap(),open:new Set()}
}

function previewPanel(ctx,ed,result,changes) {
  const {t}=ctx
  const {config:c,samples}=result
  const changedKeys=changes.filter(x=>x.path[0]==='texts').map(x=>x.path.at(-1))
  const focus=ed.focusKey||changedKeys[0]
  const initial=ed.focusSurface??ed.registry[focus]?.surfaces.find(s=>s===ed[ed.tab==='bot'?'botSearch':'search']?.surface)
    ??ed.registry[focus]?.surfaces[0]??'web'
  const frame=h('div',{class:'d-preview d-stack'})
  const surface=select(editorSurfaces(ctx.ui.mode).map(k=>[k,t(k)]),initial,paint)
  const width=select([['phone',t('phone')],['desktop',t('desktop')]],'phone',paint)
  const example=select(['approved','short','long'].map(k=>[k,t(k)]),'approved',paint)
  function paint() {
    const s=surface.value
    frame.dataset.width=width.value
    const copy=key=>{
      if(example.value==='approved') return samples[s+':'+key]??samples[key]??''
      return sample(c.texts[s]?.[key]??c.texts.common[key]??'',example.value==='long',ctx.ui.mode)
    }
    const keys=s==='bot'?['telegram.start','telegram.help','telegram.order.created','telegram.open'] :
      s==='desk'?['desk.workspace','desk.orders','desk.products','desk.register']:['store.catalog','store.saved','store.cart','store.orders']
    const extras=[...new Set([focus,...changedKeys])].filter(k=>ed.registry[k]?.surfaces.includes(s)&&!keys.includes(k))
    frame.replaceChildren(split(title(c.name),badge(t(s))),
      ...(s==='bot'?keys.map(k=>h('p',{class:'d-bubble'},copy(k))):
        [row(...keys.map(k=>h('span',{class:'d-example'},copy(k)))),h('p',null,c.contact),h('p',null,c.hours),
          grid(...c.categories.filter(cat=>cat.active).map(cat=>stack(h('strong',null,cat.title),
            cat.fields.filter(f=>f.filter).map(f=>[f.title,f.unit].filter(Boolean).join(' ')).join(' · ')))),
          ...c.pages.filter((p,i)=>i===0||changes.some(d=>d.path[0]==='pages'&&d.path[1]===p.id))
            .map(p=>stack(title(p.title),h('p',{class:'d-copy'},p.body)))]),
      ...(c.fulfillment&&['web','mini'].includes(s)?[deliveryPreview(c)]:[]),
      ...extras.map(k=>stack(h('small',null,ed.registry[k].group),h('p',{class:'d-bubble'},copy(k)))))
    for(const [k,value] of Object.entries(c.theme)) if(/^#[\da-f]{6}$/i.test(value)) frame.style.setProperty('--'+k,value)
  }
  paint()
  return stack(title(t('preview')),note(t('previewHint')),grid(field(t('surface'),surface),
    field(t('preview'),width),field(t('example'),example)),
    h('div',{class:'d-device',tabindex:0,role:'region','aria-label':t('preview')},frame))
}

export async function settings(ctx) {
  const {root,state,t,ui,run,call,write,notify,confirm,active}=ctx
  let ed=state.edit
  if(!ed?.dirty) {
    const data=await call('settings.get')
    if(!active()) return
    ed=state.edit=load(data)
  }
  const tabs=editorTabs(ui.mode).filter(k=>k!=='fulfillment'||ui.can('settings'))
  const tabLabel=k=>k==='fulfillment'?'Получение':t(k)
  let tab=tabs.includes(state.tab)?state.tab:'appearance'
  const body=h('div',{class:'d-stack d-edit-body',tabindex:-1}), status=badge(''), actions=h('div',{class:'d-sticky d-row d-editor-actions'})
  const discard=btn(t('discardLocal'),()=>run(async()=>{
    if(await confirm(t('discardLocal'),t('discardNote'),t('discardLocal'),true)) startOver(await call('settings.get'))
  }),'quiet')
  const locked=()=>!ui.can('settings') && ownerChanges(ed.published,ed.base)
  const warning=h('div',{class:'d-alert d-stack',role:'status'},t('draftLocked'),btn(t('refresh'),ctx.redraw))
  const switchTab=k=>{
    if(tab!==k) { ed.focusKey=null; ed.focusSurface=null }
    tab=state.tab=ed.tab=k
    paint()
  }
  const choose=select(tabs.map(k=>[k,tabLabel(k)]),tab,switchTab)
  choose.setAttribute('aria-label',t('settingsTab'))
  choose.className='d-tab-select'
  const tabbar=h('div',{class:'d-tabs',role:'group','aria-label':t('settingsTab')},
    tabs.map(k=>btn(tabLabel(k),()=>switchTab(k),'quiet',{'data-tab':k})))
  const toolbar=h('div',{class:'d-edit-nav'},tabbar,choose,discard)
  root.append(split(h('h1',null,t('settings')),status),toolbar,warning,body,actions)
  const info=()=>{
    discard.hidden=!ed.dirty
    status.textContent=(ed.dirty?t('unsaved'):ed.draft?t('draft'):t('published'))+' · '+t('version')+' '+ed.published.version
  }
  function dirty() {ed.dirty=true; info()}
  function top() { body.focus({preventScroll:true});body.scrollIntoView({block:'start'}) }
  function startOver(data) {
    if(!active()) return
    ed=state.edit=load(data)
    paint()
    top()
  }
  function paint() {
    info()
    ed.tab=tab
    choose.value=tab
    warning.hidden=!locked()
    actions.hidden=locked() || tab==='versions'
    for(const button of tabbar.children) button.setAttribute('aria-pressed',String(button.dataset.tab===tab))
    const content=tab==='versions'?versions():editPanel(ctx,ed,tab,dirty,paint)
    body.replaceChildren(locked()&&tab!=='versions'?h('fieldset',{disabled:true,class:'dp-editor'},content):content)
    actions.replaceChildren(btn(t('preview'),()=>run(preview),'primary'),
      btn(t('saveDraft'),()=>run(save)))
  }
  function showIssue(field,reason) {
    const [section,part,group,id,prop]=field.split('.')
    let tab='appearance', key=field, item
    if(section==='categories') {
      tab='categories'
      const invalidCode=rows=>rows.find((row,i)=>!row.id || rows.findIndex(v=>v.id===row.id)!==i)
      const category=part==='id'?invalidCode(ed.config.categories):ed.config.categories.find(c=>c.id===part)
      if(category) {
        item=category
        key=group||'id'
        if(group==='fields') {
          item=(id==='id'?invalidCode(category.fields):category.fields.find(f=>f.id===id))??category
          key=prop||'id'
        }
        ed.open.add(category)
        ed.open.add(item)
      }
    } else if(section==='pages') {
      tab='help'
      item=ed.config.pages.find(page=>page.id===part)
      key=group
    } else if(section==='fulfillment') {
      if (!tabs.includes('fulfillment')) return
      tab='fulfillment'
      item=ed.config.fulfillment?.methods.find(m=>m.id===group)
      if (item) ed.open.add(item)
    } else if(section==='schedule'||section==='timezone') {
      tab='schedule'
      key=part==='closed'?'exceptions':part||section
    } else if(section!=='theme' && !['name','currency','logo','contact','hours','locale'].includes(section)) return
    switchTab(tab)
    const scope=ed.anchors.get(item)||body
    const target=[...scope.querySelectorAll('[data-field]')].find(el=>el.dataset.field===key) ??
      scope.querySelector('summary,input:enabled:not([readonly])')
    if(target) {
      if(section==='fulfillment') {
        const hint=reason==='key_required'?'Для публикации способов администратор должен настроить ключ защиты получателей на сервере.':
          ['fee','min','freeFrom'].includes(id)?'Введите сумму от 0 до 10 000 000 с точностью до двух знаков после запятой.':
          ['support','bot'].includes(part)?'Используйте латинские буквы, цифры и подчёркивания. Начните с буквы. Имя бота должно заканчиваться на bot.':
          reason==='duplicate'?'Значения не должны повторяться.':reason==='required'?'Заполните это поле для публикации.':'Проверьте значение поля.'
        const alert=h('p',{class:'d-alert',role:'alert'},hint)
        const container=target.closest('label')||target
        container.after(alert)
        target.addEventListener('input',()=>alert.remove(),{once:true})
      }
      target.setAttribute('aria-invalid','true')
      target.addEventListener('input',()=>target.removeAttribute('aria-invalid'),{once:true})
      target.focus({preventScroll:true})
      target.scrollIntoView({block:'center'})
    }
  }
  async function command(fn) {
    try {return await fn()}
    catch(e) {
      if(!active()) return
      const field=e.details?.field
      const match=typeof field==='string' && field.match(/^texts\.(common|web|mini|bot|desk)\.(.+)$/)
      if(match && ed.registry[match[2]]) {
        const [,surface,key]=match
        const bot=surface==='bot'||ed.registry[key].surfaces.every(s=>s==='bot')
        ed[bot?'botSearch':'search']={bot,q:key}
        ed.issue={surface,key}
        switchTab(bot?'bot':'texts')
      } else if(e.code==='VALIDATION' && typeof field==='string') showIssue(field,e.details.reason)
      if(e.code!=='CONFLICT') throw e
      const data=await call('settings.get')
      if(!active())return
      const merged=mergeDraft(ed.base,ed.config,draft(data))
      actions.hidden=false
      body.replaceChildren(title(t('changed')),note(t('conflict')),
        diffRows(ctx,merged.conflicts.length?merged.conflicts:differences(ed.base,draft(data)),!!merged.conflicts.length))
      actions.replaceChildren(btn(t('back'),paint),btn(t('merge'),()=>{
        for(const r of merged.conflicts) if(r.mine)r.apply()
        ed=state.edit=load(data,merged.config)
        paint();notify(t('merged'))
      },'primary'))
      top()
    }
  }
  async function save() {
    const config=structuredClone(ed.config)
    if(eq(config,ed.base)) { ed.dirty=false; info(); notify(t('noChanges')); return }
    const result=await command(()=>write('settings.save',{config,revision:ed.revision}))
    if(!result||!active()) return
    Object.assign(ed,result,{base:structuredClone(result.draft),dirty:!eq(ed.config,config)})
    notify(t('draftSaved'))
    info()
  }
  async function publish(version,why,changes,revision,config) {
    const action=version?'restore':'publish'
    const noteText=version&&(ed.draft||ed.dirty)?t('restoreDraft'):t(action+'Hint')
    const pause=closure(config.fulfillment)
    if(!await confirm(t(action),stack(noteText,pause&&h('p',{class:'d-alert'},pause),why.value, t('changes')+' · '+changes.length),t(action),!!version||!!pause)) return
    const result=await command(()=>write('settings.'+action,{revision,reason:why.value.trim(),...(version?{version}:{})}))
    if(!result||!active()) return
    state.edit=null
    await ui.refresh()
    notify(t('published')+' · '+result.published.version)
    await ctx.redraw()
  }
  function approval(version,changes,config) {
    const why=reason(), revision=ed.revision
    return form(ctx,()=>publish(version,why,changes,revision,config),note(t(version?'restoreHint':'publishHint')),
      field(t('reason'),why),submit(t(version?'restore':'publish')))
  }
  async function preview() {
    const config=structuredClone(ed.config)
    const result=await command(()=>call('settings.preview',{config}))
    if(!result||!active())return
    if(!eq(config,ed.config))return notify(t('stalePreview'))
    const changes=differences(ed.published,result.config)
    const issues=publicationIssues(result.config.fulfillment)
    body.replaceChildren(...(issues.length?[h('section',{class:'d-alert d-stack'},title('Перед публикацией'),
      note('Черновик можно сохранить сейчас. Нажмите на замечание, чтобы перейти к полю.'),
      issues.map(issue=>btn(issue.text,()=>showIssue(issue.field,issue.reason??'required'))))]:[]),
      previewPanel(ctx,ed,result,changes),title(t('changes')+' · '+changes.length),
      diffRows(ctx,changes),...(changes.length&&ui.can('publish')&&!issues.length?
        [ed.dirty||!ed.draft?note(t('onlyDraft')):card(approval(null,changes,result.config))]:[]))
    actions.replaceChildren(btn(t('edit'),()=>{paint();top()}))
    if(ed.dirty) actions.append(btn(t('saveDraft'),()=>run(async()=>{
      await save()
      if(!ed.dirty) await preview()
    }),'primary'))
    top()
  }
  function versions() {
    return stack(...ed.history.map(v=>{
      const details=stack()
      const compare=btn(t('versionCompare'),()=>run(async()=>{
        const {config}=await call('settings.version',{version:v.version})
        const changes=differences(ed.published,config)
        details.replaceChildren(diffRows(ctx,changes))
        if(ui.can('publish')&&changes.length) details.append(locked()||(!ui.can('settings')&&ownerChanges(ed.published,config))
          ? note(t('restoreRestricted')) : approval(v.version,changes,config))
        compare.hidden=true
        details.tabIndex=-1
        details.focus()
      }))
      return card(split(title(t('version')+' '+v.version),day(v.at,ctx.ui.config.timezone)),note(t('author')+' · '+v.actorId),
        v.reason,...(v.digest && ui.mode!=='local' && ui.can('settings') ? [field(t('cloudDigest'),
          h('input',{value:v.digest,readonly:true,onfocus:e=>e.target.select()}))] : []),compare,details)
    }))
  }
  paint()
}
