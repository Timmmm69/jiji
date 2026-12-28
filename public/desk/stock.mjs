import { h, btn, card, stack, row, split, grid, badge, note, field, form, submit, reason, day, title, select } from './ui.mjs'

const name=p=>[p.title,p.label].filter(Boolean).join(' · ')
const qtyInput=(value,max=100000,min=1)=>h('input',{type:'number',inputmode:'numeric',min,max,step:1,value,required:true})
const balance=(t,s)=>grid(...['physical','reserved','transit','isolated','free'].map(k=>s[k]!=null&&split(t(k),h('strong',null,s[k]))))
const header=(ctx,key)=>split(h('h1',null,ctx.t(key)),btn(ctx.t('products'),()=>ctx.go('products'),'quiet'))

// Store just an opaque attempt ID, scoped to this tab, shop and employee.
function saleAttempt({state,ui},key) {
  const slot='shop.sale.'+JSON.stringify([ui.installId,ui.actor.id])
  if(key!==undefined) state.saleKey=key
  try {
    if(key===null) sessionStorage.removeItem(slot)
    else if(key) sessionStorage.setItem(slot,key)
    else if(state.saleKey===undefined) state.saleKey=sessionStorage.getItem(slot)
  } catch { /* The in-memory attempt survives navigation in this tab. */ }
  return state.saleKey
}

export function stockActions(ctx,p) {
  const {ui,t,go,state,notify}=ctx
  const link=key=>btn(t(key),()=>{
    state.variant=p
    go(key+'/'+encodeURIComponent(p.id))
  },'quiet')
  return row(ui.can('sell')&&btn(t('addSale'),()=>{
    if(saleAttempt(ctx)) return go('register')
    if(!p.price) return notify(t('noPrice'))
    const cart=state.cart??=[]
    const existing=cart.find(l=>l.id===p.id)
    if(existing && existing.qty<p.stock.free) existing.qty++
    else if(!existing && cart.length<50 && p.stock.free>0) cart.push({...p,qty:1})
    else return notify(t('limit'))
    state.ticket=null
    go('register')
  },'',{disabled:!p.price||!p.stock.free}),
  ui.can('stock')&&[link('movements'),link('adjust')])
}

async function findVariants(ctx,ids) {
  const found=new Map()
  for(let offset=0;found.size<ids.size;) {
    const {items,total}=await ctx.call('goods.list',{offset,limit:250})
    for(const p of items) if(ids.has(p.id)) found.set(p.id,p)
    offset+=items.length
    if(!ctx.active()||!items.length||offset>=total) break
  }
  return found
}

export function ticket(cart) {
  let total=0
  const lines=[]
  const receiptLines=[]
  for(const item of cart) {
    const {id,qty,price,stock,version}=item
    if(!Number.isInteger(qty)||qty<1||qty>Math.min(stock.free,100000)||!Number.isSafeInteger(price)||price<=0) return null
    total+=price*qty
    if(!Number.isSafeInteger(total)) return null
    lines.push({variantId:id,qty,price,version})
    receiptLines.push({title:name(item),qty,price})
  }
  return lines.length ? {lines,total,receiptLines} : null
}

export async function register(ctx) {
  const {ui,root,t,state,go,redraw,call,confirm,notify}=ctx
  const cart=state.cart??=[]
  const links=row(btn(t('sales'),()=>go('sales')),ui.can('stock')&&btn(t('inspection'),()=>go('inspection')))
  root.append(split(h('h1',null,t('register')),links))
  const pending=saleAttempt(ctx)
  if(pending) {
    root.append(note(t('saleCheck')))
    const {sale}=await call('stock.recover',{},pending)
    if(!ctx.active())return
    saleAttempt(ctx,null)
    if(sale) { state.ticket=sale; state.cart=[] }
    else notify(t('saleMissing'))
    return redraw()
  }
  if(!cart.length) {
    const last=state.ticket
    return root.append(card(last ? [title(t('saleDone')),note(last.number?'№ '+last.number:last.saleId),
      last.lines.map(line=>split(line.title,line.qty+' × '+ui.money(line.price))),
      split(t('total'),badge(ui.money(last.total))),note(t('soldBy')+' · '+ui.actor.id)] : note(t('cashHint')),
      btn(t(last?'continueSale':'choose'),()=>go('products'),'primary')))
  }
  const current=await findVariants(ctx,new Set(cart.map(p=>p.id)))
  const list=stack(), total=h('strong',{class:'d-money'}), finish=submit(t('checkout'))
  const refresh=()=>{
    const result=ticket(cart)
    total.textContent=result ? ui.money(result.total) : t('limit')
    finish.disabled=!result || cart.some(p=>p.conflict)
  }
  for(const p of cart) {
    const now=current.get(p.id)
    p.conflict=!now || now.price!==p.price || now.version!==p.version || now.stock.free!==p.stock.free
    const qty=qtyInput(p.qty,p.stock.free)
    qty.addEventListener('input',()=>{p.qty=qty.valueAsNumber;refresh()})
    list.append(card(split(title(name(p)),btn(t('remove'),()=>{
      cart.splice(cart.indexOf(p),1)
      redraw()
    },'quiet')),split(t('productPrice'),ui.money(p.price)),field(t('count'),qty,t('free')+' · '+p.stock.free),
    p.conflict&&h('div',{class:'d-alert d-stack'},t('linesChanged'),now ?
      [name(now),split(t('current'),ui.money(now.price)+' · '+t('free')+' '+now.stock.free),
        now.price>0&&now.stock.free>0&&btn(t('actual'),()=>{Object.assign(p,now);redraw()})] : t('notFound'))))
  }
  refresh()
  root.append(form(ctx,async()=>{
    const result=ticket(cart)
    if(!result || cart.some(p=>p.conflict)) return notify(t('limit'))
    if(!await confirm(t('checkout'),stack(...result.receiptLines.map(p=>split(p.title,p.qty+' × '+ui.money(p.price))),
      split(t('total'),ui.money(result.total)),note(t('sellHint'))),t('checkout'))) return
    if(!ctx.active()) return
    root.inert=true
    const key=saleAttempt(ctx,crypto.randomUUID())
    try {
      const receipt=await call('stock.sell',{lines:result.lines},key)
      if(saleAttempt(ctx)!==key) return
      saleAttempt(ctx,null)
      state.ticket={...receipt,lines:result.receiptLines}
      state.cart=[]
      if(!ctx.active())return
      // Commit succeeded. A failed receipt lookup must never prompt a second sale.
      const record=await call('stock.sales',{q:receipt.saleId}).catch(()=>null)
      if(!ctx.active())return
      const sale=record?.sales.find(s=>s.id===receipt.saleId)
      if(sale) state.ticket={...state.ticket,number:sale.number,lines:sale.lines}
      await redraw()
    } catch(e) {
      if(saleAttempt(ctx)!==key) throw e
      if(!e.code || ['UNAVAILABLE','INTERNAL','RATE_LIMIT'].includes(e.code)) {
        if(ctx.active()) return redraw()
        return
      }
      saleAttempt(ctx,null)
      if(!ctx.active())return
      if(['OFFER_CHANGED','OUT_OF_STOCK','CONFLICT'].includes(e.code)) { notify(t('recalculate')); await redraw() }
      else throw e
    } finally {
      root.inert=false
    }
  },title(t('cashier')),list,btn(t('choose'),()=>go('products')),
  h('div',{class:'d-sticky d-split'},total,finish)))
}

export function remaining(line) { return line.qty-(line.returned||0) }

export async function sales(ctx) {
  const {t,root,ui,state,call,write,confirm,redraw,notify}=ctx
  const input=h('input',{type:'search',value:state.saleQuery||''})
  root.append(header(ctx,'sales'),form(ctx,()=>{state.saleQuery=input.value;return redraw()},field(t('saleQuery'),input),submit(t('search'))))
  const {sales}=await call('stock.sales',state.saleQuery?{q:state.saleQuery}:{})
  if(!sales.length) root.append(note(t('noData')))
  function lineView(sale,line) {
    const available=remaining(line)
    const qty=qtyInput(1,available), why=reason()
    const block=stack(split(h('strong',null,line.title),line.qty+' × '+ui.money(line.price)),
      note(t('returned')+' · '+(line.returned||0)))
    if(!available) return stack(block,note(t('noReturn')))
    return stack(block,h('details',null,h('summary',null,t('returnSale')),form(ctx,async()=>{
      const data={saleId:sale.id,variantId:line.variantId,qty:qty.valueAsNumber,
        reason:why.value.trim(),expectedReturned:line.returned??0}
      if(!await confirm(t('returnSale'),stack(sale.number,line.title+' × '+data.qty,data.reason,note(t('returnHint'))),t('returnSale'))) return
      await write('stock.return',data)
      notify(t('received'))
      await redraw()
    },field(t('count'),qty,t('remaining')+' · '+available),field(t('reason'),why),submit(t('returnSale')))))
  }
  for(const sale of sales) root.append(card(split(title(t('saleNumber')+' № '+sale.number),badge(ui.money(sale.total))),
    note(day(sale.at,ctx.ui.config.timezone)),sale.lines.map(line=>lineView(sale,line))))
}

export async function inspection(ctx) {
  const {root,t,call,write,confirm,redraw,notify}=ctx
  root.append(header(ctx,'inspection'),note(t('isolation')))
  const {items}=await call('stock.pending')
  if(!items.length) root.append(note(t('zeroReturn')))
  for(const item of items) {
    const why=reason()
    const action=select(['release','discard'].map(k=>[k,t(k)]),'release')
    root.append(card(split(title(item.title),badge('× '+item.qty)),note(item.returnId),form(ctx,async()=>{
      const data={returnId:item.returnId,action:action.value,reason:why.value.trim()}
      if(!await confirm(t(data.action),stack(item.title+' × '+item.qty,data.reason,note(t(data.action+'Hint'))),
        t(data.action),data.action==='discard')) return
      await write('stock.inspect',data)
      notify(t('inspected'))
      await redraw()
    },field(t('action'),action),field(t('reason'),why),submit(t('next')))))
  }
}

export async function adjust(ctx) {
  const {t,root,path,notify,write,confirm,redraw}=ctx
  root.append(header(ctx,'adjust'))
  const p=(await findVariants(ctx,new Set([path[1]]))).get(path[1])
  if(!p) return root.append(note(t('notFound')))
  const qty=qtyInput('',p.stock.free), why=reason(), receipt=h('input',{maxlength:120}), hint=note(t('writeoffHint'))
  const action=select([['writeoff',t('writeoff')],['count',t('recount')]],'writeoff',v=>{
    const isCount=v==='count'
    hint.textContent=t(isCount?'recountHint':'writeoffHint')
    qty.min=isCount?p.stock.reserved+p.stock.isolated:1
    qty.max=isCount?100000:p.stock.free
    qty.value=''
  })
  root.append(card(title(name(p)),balance(t,p.stock),form(ctx,async()=>{
    const data={variantId:p.id,expectedStock:p.stock,action:action.value,qty:qty.valueAsNumber,reason:why.value.trim()}
    if(receipt.value.trim()) data.receiptId=receipt.value.trim()
    const next=data.action==='count'?data.qty:p.stock.physical-data.qty
    const label=t(data.action==='count'?'recount':'writeoff')
    if(!await confirm(label,stack(name(p),split(t('physical'),p.stock.physical+' → '+next),
      split(t('free'),p.stock.free+' → '+(next-p.stock.reserved-p.stock.isolated)),data.reason),label,true)) return
    try { await write('stock.adjust',data) }
    catch(e) {
      if(e.code!=='CONFLICT'||!ctx.active()) throw e
      notify(t('stockChanged'))
      await redraw()
      return
    }
    notify(t('changedStock'))
    await redraw()
  },field(t('action'),action),hint,field(t('count'),qty),field(t('reason'),why),
    field(t('receiptId'),receipt,t('optional')),submit(t('next')))))
}

export async function movements(ctx) {
  const {root,t,call,path,state}=ctx
  const variantId=path[1]
  root.append(header(ctx,'movements'),title(state.variant?.id===variantId?name(state.variant):variantId),note(t('historyHint')))
  const {items}=await call('stock.history',{variantId})
  if(!items.length) root.append(note(t('noMovements')))
  for(const item of items) {
    const label=({count:'recount',cancel:'cancelReserve'})[item.type]||item.type
    root.append(card(split(title(t(label)||item.type),note(day(item.at,ctx.ui.config.timezone))),balance(t,item.delta),
      item.reason&&h('p',null,item.reason),note(t('author')+' · '+item.actorId),note(t('operation')+' · '+item.entityId)))
  }
}
