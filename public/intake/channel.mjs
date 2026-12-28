const node=(tag,className,...children)=>{
  const el=document.createElement(tag)
  if (className) el.className=className
  el.append(...children)
  return el
}
const note=text=>node('p','ic-note',text)
const stack=(...children)=>node('div','ic-stack',...children)
const line=(...children)=>node('div','ic-line',...children)
const label=(name,input)=>node('label','ic-field',name,input)
const button=(name,run,primary=false)=>{
  const b=node('button',primary?'ic-main':'',name)
  b.type='button'
  b.addEventListener('click',run)
  return b
}
const choice=(items,selected)=>{
  const select=node('select')
  for (const [id,name] of items) select.add(new Option(name,id,false,id===selected))
  return select
}
const dataField=(value='',multiline=false)=>{
  const field=node(multiline?'textarea':'input')
  field.value=value
  if (multiline) field.rows=4
  return field
}

export function mount(root,ui) {
  const t=k=>ui.t('goods.channel.'+k)
  const cat=id=>ui.config.categories.find(x=>x.id===id)
  const name=id=>cat(id)?.title??id
  const panel=node('section','intake-channel')
  const status=node('p','ic-status')
  status.setAttribute('role','status')
  const body=stack()
  const error=node('div','ic-status')
  error.setAttribute('role','alert')
  panel.append(status,error,body)
  root.replaceChildren(panel)
  let disposed=false, busy=false, offset=0, focusAfter=null
  const call=(action,input,key)=>ui.call('channel.'+action,input,key)
  const focus=target=>{
    if (target.tabIndex<0) target.tabIndex=-1
    target.focus({preventScroll:true})
    const box=target.getBoundingClientRect()
    if (box.top<60 || box.top>innerHeight-90) target.scrollIntoView({block:'center'})
  }
  async function run(operation,{write=false,success='',conflict}={}) {
    if (busy || disposed) return
    busy=true
    body.inert=true
    focusAfter=null
    body.setAttribute('aria-busy','true')
    status.textContent=t(write?'busy':'loading')
    error.replaceChildren()
    try {
      await operation()
      status.textContent=success
    } catch(e) {
      status.textContent=''
      const message=e.code==='CONFLICT' ? t('conflict') : e.code==='DUPLICATE' ? t('duplicate') : ui.t('core.error.'+e.code) || t('tryAgain')
      error.replaceChildren(node('p','',message))
      if (e.code==='CONFLICT' && conflict) error.append(button(t('reload'),conflict))
      else if (!e.code || ['UNAVAILABLE','INTERNAL'].includes(e.code) || !body.childElementCount)
        error.append(button(t('retry'),()=>run(operation,{write,success,conflict})))
      focusAfter=error
    } finally {
      busy=false
      body.inert=false
      body.removeAttribute('aria-busy')
      if (!disposed && focusAfter) focus(focusAfter)
    }
  }
  const send=(action,input,after,success='',conflict)=>{
    const key=crypto.randomUUID()
    return run(async()=>{
      const result=await call(action,input,key)
      if (!disposed) await after(result)
    },{write:true,success,conflict})
  }

  function sourceForm(ids,sources) {
    const form=node('form','ic-stack ic-source')
    const id=dataField()
    id.required=true
    id.pattern=ui.mode==='pilot' ? '-[0-9]{1,16}' : '[a-zA-Z0-9_\\-]{1,128}'
    id.maxLength=128
    id.autocomplete='off'
    const category=choice(ids.map(k=>[k,name(k)]))
    const add=node('button','ic-main',t('add'))
    form.append(ui.mode==='demo'?note(ui.t('desk.channelDemo')):note(t('about')),node('div','ic-grid',label(t('sourceId'),id),label(t('category'),category)),line(add))
    form.addEventListener('submit',event=>{
      event.preventDefault()
      const sourceId=id.value.trim()
      const existing=sources.find(src=>src.sourceId===sourceId)
      if (existing?.enabled) {
        id.setCustomValidity(t('active'))
        id.reportValidity()
        return
      }
      send('source',{sourceId,generation:existing?.generation??0,enabled:true,categoryId:category.value},()=>loadList(),t('sourceChanged'),()=>run(loadList))
    })
    id.addEventListener('input',()=>id.setCustomValidity(''))
    if (!sources.length) return form
    return node('details','',node('summary','',t('newSource')),form)
  }
  function sourceBlock(src,open) {
    const {sourceId,categoryId,enabled,generation}=src
    const row=line(node('strong','',name(categoryId)),node('span','ic-id',sourceId),
      note(t(enabled?'active':'inactive')),note(t('generation')+' '+generation))
    if (ui.can('settings')) row.append(button(t(enabled?'disable':'enable'),()=>{
      send('source',{...src,enabled:!enabled},()=>loadList(),t('sourceChanged'),()=>run(loadList))
    }))
    const access=!open||!enabled?'Приём сообщений отключён':src.lastPost?
      'Последнее сообщение · '+new Date(src.lastPost).toLocaleString('ru-RU',{timeZone:ui.config.timezone}):
      'Источник разрешён. Ожидаем первое сообщение для проверки прав бота.'
    const block=node('div','ic-block',row,note(access))
    if (open && enabled && ui.mode==='demo') {
      const text=dataField(t(categoryId==='tools'?'sampleTools':'sample'),true)
      text.maxLength=4096
      const test=button(t('submitTest'),()=>{
        send('test',{sourceId,generation,text:text.value},async result=>{
          offset=0
          await loadDraft(result.draftId)
        })
      },true)
      block.append(node('details','',node('summary','',t('test')),stack(label(t('caption'),text),line(test))))
    }
    return block
  }

  async function loadList(target=offset) {
    const {sources,categories,drafts,more,open}=await call('list',{offset:target})
    offset=target
    if (disposed) return
    const header=line(node('h2','',t('sources')),button(t('refresh'),()=>run(loadList)))
    const parts=[header,note('При отключении источника старые черновики останутся для чтения. Даже после повторного включения их нельзя применить.')]
    if (!categories.length || !open) parts.push(note(t('closed')))
    else if (ui.mode==='demo') parts.push(note(t('demo')))
    if (categories.length && ui.can('settings')) parts.push(sourceForm(categories,sources))
    else if (!sources.length && categories.length) parts.push(note(t('emptySources')))
    parts.push(...sources.map(src=>sourceBlock(src,open)))
    if (sources.length || drafts.length) {
      parts.push(node('h2','',t('drafts')))
      if (!drafts.length) parts.push(note(t('empty')))
      for (const d of drafts) {
        const open=button('',()=>run(()=>loadDraft(d.draftId)))
        open.className='ic-open'
        open.append(node('strong','',d.title||t('unnamed')),
          node('span','ic-note',[name(d.categoryId),d.sourceId,t(d.groupId?'album':'post'),t('summary')+' '+d.accepted+'/'+d.count].join(' · ')))
        if (d.pending) open.append(node('strong','',t('changes')+' · '+d.pending))
        parts.push(open)
      }
      const pager=line()
      if (offset>0) pager.append(button(t('previous'),()=>run(()=>loadList(offset-20))))
      if (more) pager.append(button(t('next'),()=>run(()=>loadList(offset+20))))
      if (pager.childElementCount) parts.push(pager)
    }
    body.replaceChildren(...parts)
    focusAfter=header.querySelector('h2')
  }
  const edits=new Map()
  function variantBlock(d,row,index,conflicted) {
    const block=node('article','ic-block')
    block.dataset.row=row.rowId
    const current=row.variantId && row.candidates[0]
    const title=current?.label || current?.title || row.fields.label || row.fields.title || t('unnamed')
    const header=line(node('h3','',(index+1)+'. '+title))
    if (row.variantId) header.append(note(t('accepted')))
    block.append(header)
    const attrs=cat(d.categoryId)?.fields??[]
    const captions={title:t('title'),brand:t('brand'),description:t('description'),label:t('label')}
    for (const f of attrs) captions['attrs.'+f.id]=f.title
    if (row.missing) block.append(note(t('removed')))
    const editable=!row.missing && d.active && !row.variantId
    const canApply=d.active && !row.missing && ui.can('content')
    const target={draftId:d.draftId,version:d.version,rowId:row.rowId}
    const reload=()=>run(()=>loadDraft(d.draftId,row.rowId,true))
    const refresh=async()=>{
      edits.delete(row.rowId)
      await loadDraft(d.draftId,row.rowId)
    }
    const changes=edits.get(row.rowId)??{}
    const controls=stack()
    const changed=()=>Object.keys(changes).length>0
    if (!row.variantId || row.missing || conflicted && changed()) {
      const grid=node('div','ic-grid')
      for (const [key,text] of Object.entries(captions)) {
        const value=row.fields[key]??''
        if (!editable && !value && !changes[key]) continue
        const field=dataField(changes[key]??value,key==='description')
        field.maxLength=({title:180,brand:100,description:2000})[key]??200
        field.readOnly=!editable
        const wrapper=label(text,field)
        if (row.manual.includes(key)) wrapper.append(node('span','ic-note',t('manual')))
        if (conflicted && Object.hasOwn(changes,key)) wrapper.append(node('span','ic-note',t('current')+' · '+(value||'—')))
        field.addEventListener('input',()=>{
          const previouslyChanged=changed()
          if (field.value===value) delete changes[key]
          else changes[key]=field.value
          if (changed()) edits.set(row.rowId,changes)
          else edits.delete(row.rowId)
          if (previouslyChanged!==changed()) renderControls()
        })
        grid.append(wrapper)
      }
      block.append(grid)
    }
    function renderControls() {
      controls.replaceChildren()
      if (editable && changed()) {
        controls.append(note(t('savedFields')),line(button(t('save'),()=>{
          send('save',{...target,fields:{...changes}},refresh,t('saved'),reload)
        },true)))
        return
      }
      if (!canApply) {
        if (!ui.can('content') && editable) controls.append(note(t('readOnly')))
        return
      }
      const candidates=row.candidates
      const exact=candidates.filter(x=>x.exact)
      const options=candidates.map(x=>[x.id,[x.brand,x.title,x.label || Object.values(x.attrs).join(' · '),x.exact?t('exact'):''].filter(Boolean).join(' · ')])
      if (!exact.length) options.unshift(['new',t('fresh')])
      const selected=row.variantId || (exact.length===1 ? exact[0].id : candidates.length ? '' : 'new')
      const pick=choice([['',t('select')],...options],selected)
      const preview=stack()
      if (!row.variantId && candidates.length) controls.append(label(t('choose'),pick))
      const compare=()=>{
        preview.replaceChildren()
        if (!pick.value) return
        if (pick.value==='new') {
          preview.append(line(button(t('create'),()=>send('apply',target,refresh,t('linked'),reload),true)))
          return
        }
        const item=candidates.find(x=>x.id===pick.value)
        const selectedKeys=new Set()
        if (item.changes.length) {
          preview.append(node('strong','',t('changes')),note(t('diffHint')))
          for (const change of item.changes) {
            const check=node('input')
            check.type='checkbox'
            check.addEventListener('change',()=>check.checked ? selectedKeys.add(change.key) : selectedKeys.delete(change.key))
            const diff=stack(node('strong','',captions[change.key]),
              node('span','ic-note',t('from')+' · '+(change.from||'—')),
              node('span','',t('to')+' · '+(change.to||'—')))
            preview.append(node('label','ic-check',check,diff))
          }
        } else if (row.variantId) {
          preview.append(note(t('unchanged')))
          if (!row.pending) return
        }
        preview.append(line(button(t(row.variantId?'review':'link'),()=>{
          send('apply',{...target,variantId:item.id,productVersion:item.version,keys:[...selectedKeys]},refresh,t('linked'),reload)
        },true)))
      }
      pick.addEventListener('change',compare)
      compare()
      controls.append(preview)
    }
    renderControls()
    block.append(controls)
    return block
  }

  async function loadDraft(draftId,rowId,conflicted=false) {
    const d=await call('get',{draftId})
    if (disposed) return
    const back=button(t('back'),()=>run(loadList))
    const sync=button(t('refresh'),()=>run(()=>loadDraft(draftId,null,true)))
    const parts=[line(back,sync),node('h2','',d.title||t('unnamed')),
      note([name(d.categoryId),d.sourceId,t(d.groupId?'album':'post'),d.groupId??d.messages[0]?.messageId].join(' · ')),
      note(t(d.active?'noStock':'sourceClosed'))]
    const messages=node('details','',node('summary','',t('messages')+' · '+d.messages.length))
    for (const m of d.messages) {
      messages.append(note([m.messageId,new Date(m.editedAt).toLocaleString(ui.config.locale,{timeZone:ui.config.timezone})+' · '+ui.config.timezone].join(' · ')),
        node('p','ic-caption',m.text||'—'))
    }
    if (d.attachments.length) messages.append(note(t('files')+' · '+d.attachments.join(', ')))
    parts.push(messages)
    if (!d.rows.length) parts.push(note(t('waiting')))
    parts.push(...d.rows.map((row,i)=>variantBlock(d,row,i,conflicted)))
    body.replaceChildren(...parts)
    focusAfter=[...body.querySelectorAll('article')].find(el=>el.dataset.row===rowId)??back
  }
  run(loadList)
  const dispose=()=>{disposed=true;edits.clear();panel.remove()}
  dispose.dirty=()=>!!edits.size
  return dispose
}
