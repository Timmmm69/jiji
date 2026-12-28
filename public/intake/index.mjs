import { encodeFile, opError } from './file.mjs'
import {mount as mountChannel} from './channel.mjs'
import { day, icon } from '../desk/ui.mjs'

function node(tag,attrs,...content) {
  const el=document.createElement(tag)
  for (const [key,v] of Object.entries(attrs??{})) {
    if (v==null || v===false) continue
    if (key.startsWith('on')) el.addEventListener(key.slice(2),v)
    else el.setAttribute(key,v===true?'':v)
  }
  el.append(...content.flat(Infinity).filter(x=>x!=null && x!==false))
  return el
}
const div=(cls,...items)=>node('div',{class:'in-'+cls},items)
const stack=(...x)=>div('stack',...x)
const flex=(...x)=>div('flex',...x)
const note=text=>node('p',{class:'in-note'},text)
const strong=text=>node('strong',{},text)
const heading=text=>node('h2',{},text)
const button=(label,onclick,primary=false)=>node('button',{type:'button',onclick,class:primary?'in-primary':''},label)
const field=(label,input,hint)=>node('label',{class:'in-field'},strong(label),input,hint && note(hint))
const check=(label,input)=>node('label',{class:'in-check'},input,label)
const input=(value='',attrs={})=>node('input',{value,...attrs})
const box=()=>input('yes',{type:'checkbox',required:true})
const form=(handler,...items)=>node('form',{class:'in-stack',onsubmit:e=>{e.preventDefault();handler()}},items)
const submit=(title,primary=true)=>node('button',{type:'submit',class:primary?'in-primary':''},title)
const detail=(title,...x)=>node('details',{},node('summary',{},title),x)
const formatted=d=>d.split('-').reverse().join('.')
const reference=d=>[d.sourceId,'№ '+d.number,formatted(d.date)].join(' · ')
const version=d=>({draftId:d.draftId,version:d.version})
const optionName=p=>[p.title,p.label].filter(Boolean).join(' · ')
const displayAttrs=p=>Object.values(p.attrs).join(' · ')
const textInput=(value,maxlength,required=true)=>input(value,{maxlength,required})
const qtyInput=(value,min=1)=>input(value,{type:'number',min,max:100000,step:1,required:true,inputmode:'numeric'})
export const unresolved=r=>r.section==='missing' || r.section==='possible' && !r.variantId && !r.choice
const focusFirst=area=>area.querySelector('input:not(:disabled),select:not(:disabled),button:not(:disabled)')?.focus()
const editKey=el=>el.closest('[data-row]')?.dataset.row

export function mount(root,ui) {
  const desk=(key,vars)=>ui.t('desk.'+key,vars)
  const t=(key,vars)=>ui.t('goods.'+key,vars)
  const cat=id=>ui.config.categories.find(x=>x.id===id)
  const price=x=>ui.money(x)
  let active=true,busy=false,cleanup,pending,screen
  const area=div('body')
  const status=node('div',{role:'status',class:'in-status',tabindex:-1})
  const tabs=node('nav',{'aria-label':t('tabs'),class:'in-tabs'})
  const panel=node('section',{class:'intake'},node('h1',{},t('heading')),tabs,status,area)
  root.replaceChildren(panel)
  const unsaved=()=>!!area.querySelector('form[data-edited],.in-body input[type=checkbox]:checked') || !!area.querySelector('[data-reason]')?.value || !!cleanup?.dirty?.()
  ui.guard?.(unsaved)
  const leave=()=>!unsaved() || window.confirm(desk('intakeLeave'))
  let proofs,afterDraw
  function message(text,error=false) {
    status.setAttribute('role',error?'alert':'status')
    status.replaceChildren(text)
    if (error) status.focus()
  }
  async function send(action,data) {
    const sig=JSON.stringify([action,data])
    if (pending?.sig!==sig) pending={sig,key:crypto.randomUUID()}
    try {
      const result=await ui.call(action,data,pending.key)
      pending=null
      return result
    } catch(e) {
      if (!['UNAVAILABLE','INTERNAL'].includes(e.code)) pending=null
      throw e
    }
  }
  async function run(fn) {
    if (!active || busy) return
    busy=true
    const previous=document.activeElement
    // Disable changes to the submitted snapshot until its result is known.
    const locked=[...area.querySelectorAll('input:enabled,textarea:enabled,select:enabled')]
    locked.forEach(el=>el.disabled=true)
    message(t('busy'))
    panel.setAttribute('aria-busy','true')
    try {
      await fn()
      if (active && status.textContent===t('busy')) status.replaceChildren()
    } catch (e) {
      if (!active) return
      const {reason,row,field}=e.details??{}
      const reasonText=reason && t('error.'+reason)
      const error={CONFLICT:'conflict',DUPLICATE:'duplicate',CHANNEL_CLOSED:'unsupported'}[e.code]
      message([row && t('line',{row}),error?t(error):reasonText || ui.t('core.error.'+e.code) || t('retry'),
        field && t(field)].filter(Boolean).join(' · '),true)
      if (screen?.draftId && ['CONFLICT','DUPLICATE'].includes(e.code)) status.append(button(t('reload'),()=>load(screen.draftId)))
      if (['UNAVAILABLE','INTERNAL'].includes(e.code)) status.append(button(t('retry'),()=>run(fn)))
    } finally {
      busy=false
      panel.removeAttribute('aria-busy')
      locked.forEach(el=>el.disabled=false)
      if(active && afterDraw) {const fn=afterDraw;afterDraw=null;fn()}
      else if(active && previous?.isConnected && document.activeElement===document.body) previous.focus({preventScroll:true})
    }
  }
  function replace(...content) {
    if (!active) return
    area.replaceChildren(...content)
    const focus=area.querySelector('h2')
    if (focus) { focus.tabIndex=-1; focus.focus({preventScroll:true}) }
  }
  function load(draftId) {
    if(leave()) run(async()=>showDraft(await ui.call('receipt.get',{draftId})))
  }
  function showTab(name) {
    if (busy || !active || !leave()) return
    cleanup?.()
    cleanup=null
    screen=null
    proofs=null
    status.replaceChildren()
    const sources=ui.mode==='local'?['excel','history']:['excel','history','channel']
    tabs.replaceChildren(...sources.map(key=>{
      const el=button([icon(({excel:'document',history:'audit',channel:'inbox'})[key]),t(key)],()=>showTab(key))
      el.setAttribute('aria-pressed',String(name===key))
      return el
    }))
    if (name==='channel' && ui.mode!=='local') {
      const host=div('channel')
      replace(host)
      cleanup=mountChannel(host,ui)
    } else if (name==='excel') upload()
    else {
      replace(heading(t('history')),note(t('loading')))
      run(async()=>{
        const data=await ui.call('receipt.list')
        replace(heading(t('history')),documents(data))
      })
    }
  }
  function upload() {
    const file=node('input',{type:'file',required:true,accept:'.xlsx'})
    const source=textInput('',100), number=textInput('',80), date=input('',{required:true,type:'date'})
    const sendBook=()=>run(async()=>{
      const fileBase64=await encodeFile(file.files[0])
      showDraft(await send('receipt.preview',{fileBase64,sourceId:source.value,number:number.value,date:date.value}))
    })
    const selected=node('span',{'aria-live':'polite'},desk('intakeFile'))
    const picker=node('label',{class:'in-picker'},icon('intake'),strong(t('file')),selected,
      node('span',{class:'in-choose'},desk('intakeSelect')),file)
    file.onchange=()=>{selected.textContent=file.files[0]?.name||desk('intakeFile')}
    picker.ondragover=e=>{e.preventDefault();picker.classList.add('in-over')}
    picker.ondragleave=()=>picker.classList.remove('in-over')
    picker.ondrop=e=>{
      e.preventDefault()
      picker.classList.remove('in-over')
      if(busy || !e.dataTransfer.files.length) return
      if(e.dataTransfer.files.length!==1) return message(t('error.file'),true)
      file.files=e.dataTransfer.files
      file.dispatchEvent(new Event('change',{bubbles:true}))
    }
    const block=form(sendBook,heading(t('new')),note(t('about')),picker,note(t('fileHelp')),
      ui.mode==='pilot'&&note(t('permittedBook')),
      ui.mode==='local'&&note('Начальная поставка уже принята. Для нового прихода выберите следующую накладную. Розничные цены задаются на складе за штуку.'),
      div('fields',field(t('supplier'),source,t('sourceHelp')),field(t('number'),number),field(t('date'),date)),
      flex(submit(t('preview'))))
    const recent=stack(heading(t('recent')),note(t('loading')))
    block.oninput=block.onchange=()=>{block.dataset.edited='true'}
    replace(div('upload',div('box',block),recent))
    function refreshRecent() {
      ui.call('receipt.list').then(data=>{
      if (recent.isConnected) recent.replaceChildren(heading(t('recent')),documents({items:data.items.slice(0,4)}))
      }).catch(()=>{ if (recent.isConnected) recent.replaceChildren(button(t('retry'),refreshRecent)) })
    }
    refreshRecent()
  }
  function documents({items,more},offset=0) {
    if (!items.length) return note(t('empty'))
    const list=div('documents')
    for (const doc of items) {
      const label=stack(strong(reference(doc)),note([t(doc.state),t('stockQty')+' '+doc.totals.stockQty].join(' · ')))
      const open=button([label,strong(price(doc.totals.amount))],()=>load(doc.draftId))
      list.append(open)
    }
    if (more) {
      const next=button(t('more'),()=>run(async()=>{
        const data=await ui.call('receipt.list',{offset:offset+items.length})
        const batch=documents(data,offset+items.length)
        next.replaceWith(batch)
        focusFirst(batch)
      }))
      list.append(next)
    }
    return list
  }
  function totals(data) {
    return div('totals',...['rowCount','docQty','stockQty','amount'].map((key,i)=>
      div('metric',note(t(['rows','docQty','stockQty','sum'][i])),strong(i===3?price(data[key]):String(data[key])))))
  }
  function recap(d) {
    const groups=new Map()
    for (const r of d.rows) {
      const key=r.categoryId??r.product.categoryId
      const g=groups.get(key)??{rowCount:0,docQty:0,stockQty:0,amount:0}
      g.rowCount++
      g.docQty+=r.docQty
      g.stockQty+=r.stockQty
      g.amount+=r.lineTotal
      groups.set(key,g)
    }
    return detail(t('group'),stack(...[...groups].map(([key,g])=>stack(strong(cat(key)?.title??t('missing')),totals(g)))))
  }
  function revise(d,edits,position,submitted) {
    const saved=new Map()
    for(const form of area.querySelectorAll('form[data-edited]')) {
      if(form===submitted) continue
      if(editKey(form)===String(position)) {
        message(t('dirty'),true)
        form.closest('details').open=true
        focusFirst(form)
        return
      }
      saved.set(editKey(form),form.snapshot())
    }
    const choices=proofs?.()
    run(async()=>{
      const next=await send('receipt.revise',{...version(d),edits})
      showDraft(next,position,saved,choices)
    })
  }
  function editor(d,r,content) {
    const p=r.product
    const category=node('select',{required:true,disabled:!!p.categoryId})
    category.add(new Option(t('unknown'),''))
    for (const x of ui.config.categories.filter(x=>x.id===p.categoryId || !p.categoryId && (ui.mode==='local'?x.kind==='regulated':x.kind!=='safe')))
      category.add(new Option(x.title,x.id))
    category.value=p.categoryId
    const attrs=div('fields')
    let controls={}
    function setAttrs() {
      controls={}
      attrs.replaceChildren()
      for (const f of cat(category.value)?.fields??[]) {
        const el=textInput(p.attrs[f.id]??'',200,f.required)
        controls[f.id]=el
        attrs.append(field(f.title,el))
      }
    }
    category.onchange=setAttrs
    setAttrs()
    const title=textInput(p.title,180),brand=textInput(p.brand,100,false),label=textInput(p.label,200)
    const factor=qtyInput(r.factor)
    const fields=div('fields',field(t('category'),category),field(t('brand'),brand),field(t('title'),title),field(t('label'),label))
    const edit=form(()=>{
      const product={categoryId:category.value,title:title.value,brand:brand.value,label:label.value,
        attrs:Object.fromEntries(Object.entries(controls).map(([k,v])=>[k,v.value]))}
      const patch={row:r.row}
      if (factor.valueAsNumber!==r.factor) patch.factor=factor.valueAsNumber
      if (fields.dataset.dirty || attrs.dataset.dirty || r.missing) patch.product=product
      revise(d,[patch],r.row,edit)
    },strong(t('edit')),field(t('factor'),factor),fields,attrs,
      flex(submit(t('apply')),button(t('cancel'),()=>{
        if(busy) return
        content.replaceChildren(editor(d,r,content))
        focusFirst(content)
      })))
    for (const el of [fields,attrs]) el.oninput=()=>{el.dataset.dirty='1'}
    edit.oninput=()=>{edit.dataset.edited='true'}
    edit.snapshot=()=>({factor:factor.value,brand:brand.value,title:title.value,label:label.value,category:category.value,
      attrs:Object.fromEntries(Object.entries(controls).map(([k,v])=>[k,v.value])),product:fields.dataset.dirty||attrs.dataset.dirty})
    edit.restore=value=>{
      factor.value=value.factor
      brand.value=value.brand
      title.value=value.title
      label.value=value.label
      category.value=value.category
      setAttrs()
      for(const [k,v] of Object.entries(value.attrs)) if(controls[k]) controls[k].value=v
      if(value.product) fields.dataset.dirty='1'
      edit.dataset.edited='true'
    }
    return edit
  }
  function matching(d,r) {
    const list=stack()
    const results=(items,append=false)=>{
      if(!append) list.replaceChildren()
      if (!items.length) list.append(note(t('notFound')))
      for (const p of items) {
        const chosen=r.variantId===p.id
        const info=stack(strong([p.brand,optionName(p)].filter(Boolean).join(' · ')),
          note(displayAttrs(p)),note(t('physical')+' '+(p.physical??p.stock?.physical??0)))
        const opt=button(chosen?t('linked'):t('link'),()=>revise(d,[{row:r.row,variantId:p.id,variantVersion:p.version}],r.row))
        opt.disabled=chosen
        list.append(div('match',info,opt))
      }
    }
    results(r.candidates)
    const q=textInput('',150)
    const find=(query,offset=0,more)=>run(async()=>{
      const {items,total}=await ui.call('goods.list',{q:query,categoryId:r.product.categoryId,limit:20,offset})
      more?.remove()
      const index=offset?list.childElementCount:0
      results(items,offset>0)
      const next=offset+items.length
      if(items.length && next<total) {
        const page=button(t('more'),()=>find(query,next,page))
        list.append(page)
      }
      const result=list.children[index]
      if(result){result.tabIndex=-1;result.focus()}
    })
    const lookup=form(()=>find(q.value),field(t('search'),q),flex(submit(t('find'),false)))
    const separate=button(t('newItem'),()=>revise(d,[{row:r.row,variantId:null}],r.row))
    return stack(strong(t('candidate')),lookup,list,separate)
  }
  function correction(d,r) {
    const slot=stack()
    const start=button(t('correction'),()=>run(async()=>{
      const {items}=await ui.call('goods.list',{id:r.variantId,limit:1})
      const p=items.find(x=>x.id===r.variantId)
      if (!p) throw opError('missing')
      const qty=qtyInput('',p.stock.reserved+p.stock.isolated), reason=textInput('',240)
      const correct=form(()=>run(async()=>{
        const data={variantId:p.id,receiptId:d.receipt.id,action:'count',qty:qty.valueAsNumber,reason:reason.value.trim(),expectedStock:p.stock}
        if (!await ui.confirm(t('adjust'),stack(strong(optionName(p)),node('p',{},t('physical')+' '+p.stock.physical+' → '+data.qty),
          node('p',{},desk('free')+' '+p.stock.free+' → '+(data.qty-p.stock.reserved-p.stock.isolated)),node('p',{},data.reason),note(t('correctionHint'))),t('adjust'),true)) {
          afterDraw=()=>qty.focus()
          return
        }
        try {
          await send('stock.adjust',data)
        } catch(e) {
          if(e.code!=='CONFLICT'||!e.details?.stock) throw e
          p.stock=e.details.stock
          qty.min=p.stock.reserved+p.stock.isolated
          qty.value=''
          correct.querySelector('p').textContent=t('current')+' '+p.stock.physical
          message(desk('stockChanged'),true)
          afterDraw=()=>qty.focus()
          return
        }
        slot.replaceChildren(note(t('changed')),start)
        start.focus()
      }),strong(optionName(p)),note(t('current')+' '+p.stock.physical),note(t('correctionHint')),
      field(t('quantity'),qty),field(t('reason'),reason),flex(submit(t('adjust')),button(t('cancel'),()=>{slot.replaceChildren(start);start.focus()})))
      correct.oninput=()=>{correct.dataset.edited='true'}
      slot.replaceChildren(correct)
      qty.focus()
    }))
    slot.append(start)
    return slot
  }
  function lineCard(d,r,proof) {
    const item=r.candidates.find(p=>p.id===r.variantId)??r.product
    const line=div('line')
    line.dataset.row=r.row
    const characteristics=Object.values(item.attrs).filter(value=>!item.label.includes(value)).join(' · ')
    const summary=div('split',stack(note(t('line',r)),strong(optionName(item)),characteristics && note(characteristics)),strong(price(r.lineTotal)))
    const units=[r.docQty+' '+r.unit,'× '+r.factor,'= '+r.stockQty].join(' ')
    const numbers=div('counts',strong(units),node('span',{},t('before')+' '+r.physical+'  + '+r.stockQty+'  →  '+(r.physical+r.stockQty)))
    line.append(summary,numbers, note(t('individual')+' '+price(r.stockCost)))
    if (r.remainder) line.append(note(t('splitCost',{count:r.remainder})))
    const info=stack(note(t('original')),node('p',{},r.title),note(t('documentUnit')+' '+price(r.unitCost)+' · '+t('individual')+' '+price(r.stockCost)))
    if (r.changedPack) line.append(strong(t('packChanged')))
    if (proof) line.append(check(t('confirmFactor',{factor:r.factor}),proof))
    if (!d.receipt) {
      const edit=stack()
      edit.append(editor(d,r,edit))
      if (r.product.categoryId) info.append(matching(d,r))
      info.append(edit)
      if (r.section==='possible' && !r.variantId) line.append(note(t('pick')))
    } else if (ui.can('stock')) info.append(correction(d,r))
    const details=detail(t('detail'),info)
    if (!d.receipt && unresolved(r)) details.open=true
    line.append(details)
    return line
  }
  function showDraft(d,position,saved=new Map(),choices) {
    if (!active) return
    screen=d
    proofs=null
    const checks=new Map(), packs=new Map()
    const items=stack()
    const exact=d.duplicates.some(x=>x.exact), similar=d.duplicates.some(x=>x.same)
    const accept=box(), profile=box(), reason=textInput('',240)
    reason.dataset.reason='true'
    const intro=div('box',stack(heading(reference(d)),note(t(d.state)),totals(d.totals),recap(d)))
    if (d.receipt) {
      intro.append(note(t('receipt')+' · '+d.receipt.id),note(day(d.receipt.at,ui.config.timezone)+' · '+ui.config.timezone))
      if (ui.can('price')) intro.append(node('a',{href:'#/products?filter=unpriced',class:'in-link'},t('price')))
    } else {
      if (d.duplicates.length) {
        intro.append(div('warning',strong(t(exact?'exact':similar?'similar':'sameDate')),
          ...d.duplicates.map(x=>note(reference(x)+' · '+price(x.totals.amount)))))
      }
      if (d.profileChanged) intro.append(div('warning',strong(t('profile')),note(t('oldProfile')+' · '+d.previous),
        note(t('newProfile')+' · '+d.profile),check(t('profileCheck'),profile)))
      for (const r of d.rows.filter(r=>r.needsFactor)) {
        const checkbox=box()
        checks.set(r.row,checkbox)
        const prev=choices?.checked.get(r.row)
        if(prev && prev.factor===r.factor && prev.unit===r.unit && prev.variantId===r.variantId &&
            JSON.stringify(prev.product)===JSON.stringify(r.product)) checkbox.checked=true
        const key=JSON.stringify([r.factor,r.unit,r.product.categoryId,r.product.title])
        if (!packs.has(key)) packs.set(key,[])
        packs.get(key).push(r)
      }
      for (const rows of packs.values()) {
        if (rows.length<2) continue
        const names=rows.map(x=>x.row).join(', ')
        const group=button(t('together',{factor:rows[0].factor,rows:names}),()=>{
          if(busy) return
          for (const r of rows) checks.get(r.row).checked=true
          group.setAttribute('aria-pressed','true')
        })
        for (const r of rows) checks.get(r.row).onchange=()=>group.setAttribute('aria-pressed',String(rows.every(x=>checks.get(x.row).checked)))
        group.setAttribute('aria-pressed',String(rows.every(x=>checks.get(x.row).checked)))
        intro.append(div('warning',strong(rows[0].product.title),note(rows.map(x=>x.product.label).join(' · ')),group))
      }
    }
    for (const section of ['missing','possible','known','fresh']) {
      const group=d.rows.filter(x=>x.section===section)
      if (!group.length) continue
      items.append(heading(t(section)+' · '+group.length),group.reduce((el,x)=>{el.append(lineCard(d,x,checks.get(x.row)));return el},div('sheet')))
    }
    for (const form of items.querySelectorAll('form')) {
      if(form.restore && saved.has(editKey(form))) {
        form.restore(saved.get(editKey(form)))
        form.closest('details').open=true
      }
    }
    const bottom=stack()
    if (!d.receipt && !exact) {
      if (similar) bottom.append(check(t('second'),accept),field(t('reason'),reason))
      if(choices) {
        reason.value=choices.reason
        if(choices.previous===d.previous) profile.checked=choices.profile
        if(choices.duplicates===JSON.stringify(d.duplicates)) accept.checked=choices.accept
      }
      proofs=()=>({reason:reason.value,accept:accept.checked,duplicates:JSON.stringify(d.duplicates),
        profile:profile.checked,previous:d.previous,checked:new Map(d.rows.filter(r=>checks.get(r.row)?.checked).map(r=>[r.row,r]))})
      const issue=d.rows.find(unresolved)
      const proceed=button(issue?desk('intakeResolve',{row:issue.row}):t('accept'),()=>run(async()=>{
        const dirty=items.querySelector('form[data-edited]')
        if (dirty) {
          dirty.closest('details').open=true
          message(t('dirty'),true)
          afterDraw=()=>{focusFirst(dirty);dirty.scrollIntoView({block:'center'})}
          return
        }
        if(issue) {
          const line=items.querySelector('[data-row="'+issue.row+'"]')
          line.querySelector('details').open=true
          afterDraw=()=>{line.querySelector('summary').focus();line.scrollIntoView({block:'center'})}
          return
        }
        const unchecked=[...checks.values(),...(similar?[accept,reason]:[]),...(d.profileChanged?[profile]:[])].find(x=>x.type==='checkbox'?!x.checked:!x.value.trim())
        if (unchecked) { message(t('blocked'),true); afterDraw=()=>{unchecked.focus();unchecked.reportValidity()}; return }
        const rows=d.rows.map(r=>({row:r.row,variantId:r.variantId,physical:r.physical,factor:r.factor,confirmed:checks.get(r.row)?.checked??true}))
        const result=await send('receipt.accept',{...version(d),totals:d.totals,rows,confirmDuplicate:accept.checked,
          reason:reason.value,confirmProfile:profile.checked})
        screen=null
        proofs=null
        const link=node('a',{class:'in-link',href:'#/products?filter=unpriced'},t('price'))
        replace(div('box',stack(heading(t('saved')),strong(reference(d)),totals(result.totals),
          note(t('receipt')+' · '+result.receiptId),ui.can('price') && link,
          flex(button(t('open'),()=>load(d.draftId)),button(t('back'),()=>showTab('history'))))))
        panel.scrollIntoView({block:'start'})
      }),true)
      bottom.append(heading(t('summary')),strong(t('effect',{count:d.totals.stockQty,amount:price(d.totals.amount)})),flex(proceed))
    }
    const actions=flex(button(t('back'),()=>showTab('history')))
    if (!d.receipt) {
      actions.append(button(t('update'),()=>revise(d,[])),button(t('discard'),()=>{
        if (window.confirm(t('discardConfirm'))) run(async()=>{
          await send('receipt.discard',version(d))
          for(const tab of tabs.children) tab.setAttribute('aria-pressed',String(tab===tabs.children[1]))
          screen=null
          replace(heading(t('history')),documents(await ui.call('receipt.list')))
        })
      }))
    }
    replace(intro,items,bottom,actions)
    const target=position && [...items.querySelectorAll('[data-row]')].find(el=>el.dataset.row===String(position))
    if (target) {
      target.querySelector('summary').focus({preventScroll:true})
      target.scrollIntoView({block:'center'})
    } else panel.scrollIntoView({block:'start'})
  }
  showTab('excel')
  return ()=>{active=false;cleanup?.();pending=null}
}
