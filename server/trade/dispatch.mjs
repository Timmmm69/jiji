import { randomInt, timingSafeEqual } from 'node:crypto'
import { instant, invalid, iso, positive, reason, string } from './common.mjs'
import { personal, shipping, tariff } from '../../public/store/methods.mjs'
import { addEvent, eligible, validateRecipient } from './delivery.mjs'
import { deadline, missed, schedule } from './deadlines.mjs'
import { move } from './ledger.mjs'
import { sell, isolate } from './counter.mjs'
import { quote } from './pricing.mjs'

const amount=lines=>lines.reduce((n,l)=>n+l.price*l.qty,0)
const buyerActions=['acceptOffer','declineOffer','recipient','reduce','returnRequest','cancel']
function quantities(c,items,lines) {
  if (!Array.isArray(items)||items.length!==lines.length) invalid(c,'lines')
  return lines.map(l=>({...l,qty:positive(c,items.find(x=>x?.variantId===l.variantId)?.qty,'qty',l.qty,0)}))
}
function same(a,b) {
  return a.length===b.length&&a.every(l=>b.some(x=>x.variantId===l.variantId&&x.qty===l.qty))
}
export function dispatch(c,row,input,d,{reserve,update,transition}) {
  const {status,id}=row, {action}=input
  const buyer=c.actor.role==='buyer', data=d.data, m=data.method
  const lines=JSON.parse(row.lines), before=['new','agreed'].includes(status)
  const check=ok=>{if(!ok)c.fail('INVALID_STATE')}
  const decision=()=>{
    if (typeof input.approve!=='boolean') invalid(c,'approve')
    return input.approve
  }
  if (buyer&&!buyerActions.includes(action)) c.fail('FORBIDDEN')
  if (!buyer&&buyerActions.includes(action)&&action!=='cancel') c.fail('FORBIDDEN')
  if (data.cancelRequest&&!['cancel','reviewCancel','assign','note','event'].includes(action)) c.fail('INVALID_STATE')
  if (!buyer&&data.assignee&&data.assignee!==c.actor.id&&!['assign','note'].includes(action)) c.fail('INVALID_STATE')
  const save=(patch={},next=status,note='',type='order.changed')=>{
    schedule(c,row,data)
    d.save()
    return update(c,row,type,next,note,patch)
  }
  const advance=stage=>addEvent(c,data,stage)
  const clearRegistration=()=>{
    delete data.tracking
    delete data.packed
    delete data.holdUntil
    delete d.secret.code
    if (status==='agreed'&&!data.rescheduleUntil&&data.stage!=='packing') advance('packing')
  }
  function setRecipient(recipient) {
    d.secret.recipient=recipient
    clearRegistration()
    data.fee=tariff(m,row.total)
    delete data.agreement
    if (['meet','chat'].includes(m.kind)) data.requote=true
  }
  function offer(replacement,fee,details,at) {
    const until=Math.min(status==='new'?row.expiresAt:Infinity,at??Infinity,
      data.rescheduleUntil?Date.parse(data.rescheduleUntil):Infinity,
      data.holdUntil?Date.parse(data.holdUntil):Infinity,Date.parse(deadline(c,row,c.now,m.quoteHours)))
    if (fee!=null) positive(c,fee+(replacement?.total??row.total),'total')
    data.offer={...replacement,fee,details,until:iso(until),at}
    delete data.declined
    delete data.timer
    return save()
  }
  const ready=()=>check(!data.offer&&!data.reduction&&!d.secret.pending&&data.fee!=null&&!data.requote)
  const packed=()=>check((lines.length===1&&!data.packed)||same(lines,data.packed??[]))
  switch(action) {
    case 'assign':
      check(before||['transit','returning'].includes(status)||data.claim)
      check(!data.assignee||data.assignee===c.actor.id||c.can('settings'))
      if (input.release!==undefined&&typeof input.release!=='boolean') invalid(c,'release')
      data.assignee=input.release?null:c.actor.id
      return save({},status,'','order.internal')
    case 'note':
      d.secret.internalNote=string(c,input.note,'note',500,false)
      return save({},status,'','order.internal')
    case 'quote': {
      check(before&&!data.reduction&&!d.secret.pending)
      const fee=positive(c,input.fee,'fee',1000000000,0)
      const at=input.at?instant(c,input.at,'at'):null
      const mustDate=data.requote||data.declined||['meet','chat'].includes(m.kind)
      if ((at!=null&&at<=c.now)||(mustDate&&!at)) invalid(c,'at')
      return offer(null,fee,reason(c,input),at)
    }
    case 'amend': {
      check(before&&!d.secret.pending&&!data.reduction&&!data.rescheduleUntil)
      const next=quote(c,input.lines,{previous:lines})
      if (same(lines,next.lines)) invalid(c,'lines','unchanged')
      eligible(c,m,d.secret.recipient,next.lines,next.total)
      return offer(next,tariff(m,next.total),reason(c,input))
    }
    case 'acceptOffer':
    case 'declineOffer': {
      const o=data.offer
      check(before&&o)
      delete data.offer
      if (action==='declineOffer') {
        data.declined=true
        return save()
      }
      check(!o.expired&&Date.parse(o.until)>c.now&&(!o.at||o.at>c.now)&&input.consent===true)
      let patch={}
      if (o.lines) {
        const next=quote(c,o.lines,{previous:lines})
        eligible(c,m,d.secret.recipient,next.lines,next.total)
        reserve(c,id,lines,next.lines,'amend',o.details)
        patch={lines:JSON.stringify(next.lines),total:next.total}
      } else {
        data.requote=false
        data.agreement=o.details
      }
      if (o.at) delete data.rescheduleUntil
      clearRegistration()
      data.fee=o.fee
      if (o.at) {
        patch.agreedAt=o.at
        if (status==='new') advance('packing')
      }
      return save(patch,o.at?'agreed':status,o.details,o.at?'order.agreed':'order.changed')
    }
    case 'reduce': {
      check(before&&!data.offer&&!data.reduction&&!d.secret.pending)
      delete data.reductionDeclined
      const next=quantities(c,input.lines,lines).filter(x=>x.qty)
      if (!next.length||same(next,lines)) invalid(c,'lines')
      const total=amount(next)
      eligible(c,m,d.secret.recipient,next,total)
      const fee=tariff(m,total)
      if (status==='new'&&fee===data.fee) {
        reserve(c,id,lines,next,'reduce')
        return save({lines:JSON.stringify(next),total})
      }
      data.reduction={lines:next,total,fee}
      return save()
    }
    case 'reviewReduction': {
      check(before&&data.reduction)
      const next=data.reduction
      delete data.reduction
      if (!decision()) {
        data.reductionDeclined=true
        return save()
      }
      if (next.fee!==data.fee) return offer(next,next.fee,'Уточнённый состав и доставка')
      clearRegistration()
      reserve(c,id,lines,next.lines,'reduce')
      return save({lines:JSON.stringify(next.lines),total:next.total})
    }
    case 'recipient': {
      check(before&&!data.reduction&&!d.secret.pending)
      const next=validateRecipient(c,m,input.recipient)
      eligible(c,m,next,lines,row.total)
      delete data.offer
      delete data.addressDeclined
      if (data.stage==='registered') {
        d.secret.pending=next
        data.addressReview=true
      } else {
        setRecipient(next)
      }
      return save()
    }
    case 'reviewAddress':
      check(before&&data.addressReview&&d.secret.pending)
      if (decision()) setRecipient(d.secret.pending)
      else data.addressDeclined=true
      delete d.secret.pending
      delete data.addressReview
      return save()
    case 'agree':
      check(status==='new')
      ready()
      check(!['meet','chat'].includes(m.kind)||data.agreement)
      advance('packing')
      d.save()
      return transition(c,row,input)
    case 'pack':
      check(status==='agreed'&&data.stage==='packing')
      ready()
      data.packed=quantities(c,input.lines,lines).map(({variantId,qty})=>({variantId,qty}))
      return save({},status,'','order.internal')
    case 'register': {
      check(status==='agreed'&&!personal(m)&&['packing','registered'].includes(data.stage))
      ready()
      packed()
      const track=string(c,input.tracking??'','tracking',80,shipping(m))
      if (track&&!/^[a-zA-Z0-9_-]+$/.test(track)) invalid(c,'tracking')
      data.tracking=track
      advance('registered')
      return save()
    }
    case 'ready': {
      check(status==='agreed'&&personal(m)&&data.stage==='packing')
      ready()
      packed()
      if (m.code) d.secret.code=String(randomInt(100000,1000000))
      data.holdUntil=deadline(c,row,Math.max(c.now,row.agreedAt),m.holdHours)
      advance('ready')
      return save()
    }
    case 'dispatch':
    case 'complete':
    case 'partial': {
      ready()
      const packing=status==='agreed'
      if (packing) packed()
      if (action==='dispatch') {
        check(packing&&!personal(m)&&(!shipping(m)||(data.stage==='registered'&&data.tracking)))
        check(m.kind!=='courier'||data.stage==='registered')
        advance('transit')
      } else {
        check(status==='transit'||(packing&&((personal(m)&&data.stage==='ready')||m.kind==='chat')))
        if (m.code) {
          check(typeof input.code==='string'&&/^\d{6}$/.test(input.code)&&d.secret.code&&
            timingSafeEqual(Buffer.from(input.code),Buffer.from(d.secret.code)))
          delete d.secret.code
        }
        if (action==='partial') {
          check(m.partial&&shipping(m)&&status==='transit'&&input.consent===true)
          const given=quantities(c,input.lines,lines)
          const back=lines.map((l,i)=>({...l,qty:l.qty-given[i].qty})).filter(x=>x.qty)
          const taken=given.filter(x=>x.qty)
          check(back.length&&taken.length)
          const sale={lines:taken,total:amount(taken)}
          const {saleId}=sell(c,sale,row)
          data.split={taken,back}
          advance('partial')
          return save({saleId,lines:JSON.stringify(back),total:amount(back)},'returning','','order.changed')
        }
        delete data.holdUntil
        delete data.timer
        advance('sold')
      }
      d.save()
      return transition(c,row,input)
    }
    case 'undoDispatch': {
      check(status==='transit'&&data.stage==='transit'&&input.present===true)
      check(!data.events.slice(data.events.findLastIndex(e=>e.stage==='registered')+1)
        .some(e=>['arrival','delayed','damaged','lost'].includes(e.stage)))
      const note=reason(c,input)
      for (const l of lines) move(c,l.variantId,'undoDispatch',id,{physical:l.qty,reserved:l.qty,transit:-l.qty},note)
      advance(data.tracking?'registered':'packing')
      return save({},'agreed',note)
    }
    case 'event':
      check(input.stage!==data.stage)
      check((status==='transit'&&['arrival','delayed','damaged','lost','transit'].includes(input.stage))||
        (status==='agreed'&&personal(m)&&data.stage==='ready'&&input.stage==='noShow'))
      if (input.stage==='noShow') {
        missed(c,row,d,Math.min(c.now,Date.parse(data.holdUntil)))
      } else advance(input.stage)
      return save()
    case 'reviewCancel':
    case 'cancel': {
      check(before||status==='transit')
      if (action==='reviewCancel') {
        check(data.cancelRequest)
        if (!decision()) {
          data.cancelOutcome=reason(c,input)
          delete data.cancelRequest
          return save()
        }
      }
      if (buyer) {
        check(!data.cancelRequest)
        d.secret.cancelReason=reason(c,input)
        delete data.cancelOutcome
        if (status!=='new') {
          data.cancelRequest={at:iso(c.now)}
          return save()
        }
      } else data.cancelOutcome=reason(c,input)
      delete data.cancelRequest
      delete data.offer
      delete data.reduction
      delete data.addressReview
      delete data.holdUntil
      delete data.rescheduleUntil
      delete data.timer
      delete d.secret.pending
      delete d.secret.code
      advance(status==='transit'?'returning':'cancelled')
      d.save()
      return transition(c,row,{action:'cancel',reason:buyer?'Отказ покупателя':input.reason})
    }
    case 'receiveBack':
      check(status==='returning')
      advance('returned')
      if (data.split) {
        for (const l of lines) isolate(c,{...l,orderId:id},'Частичное получение')
        const {taken}=data.split
        return save({lines:JSON.stringify(taken),total:amount(taken)},'sold','','order.sold')
      }
      d.save()
      return transition(c,row,input)
    case 'returnRequest': {
      check(status==='sold'&&(!data.claim||['settled','rejected'].includes(data.claim.stage)))
      const line=lines.find(x=>x.variantId===input.variantId)
      if (!line) invalid(c,'variantId')
      const returned=c.db.prepare('SELECT sum(qty) n FROM trade_returns WHERE saleId=? AND variantId=?')
        .get(row.saleId,line.variantId).n??0
      const qty=positive(c,input.qty,'qty',line.qty-returned)
      if (data.claim) (data.previousClaims??=[]).push(data.claim)
      data.claim={stage:'requested',variantId:line.variantId,qty,at:iso(c.now)}
      d.secret.claimReason=reason(c,input)
      return save()
    }
    case 'claim': {
      const claim=data.claim
      check(status==='sold'&&claim)
      const next=input.stage
      check(({requested:['approved','rejected'],approved:['received'],received:['settled']})[claim.stage]?.includes(next))
      if (next==='received') {
        c.require('sell')
        const l=lines.find(x=>x.variantId===claim.variantId)
        const n=c.db.prepare('SELECT sum(qty) n FROM trade_returns WHERE saleId=? AND variantId=?').get(row.saleId,l.variantId).n??0
        check(n+claim.qty<=l.qty)
        claim.returnId=isolate(c,{saleId:row.saleId,variantId:l.variantId,title:l.title,qty:claim.qty},'По обращению').returnId
      }
      if (next==='settled') {
        c.require('sell')
        claim.decision=c.db.prepare('SELECT decision FROM trade_returns WHERE id=?').get(claim.returnId)?.decision
        check(input.consent===true&&claim.decision)
      }
      if (next==='rejected') claim.outcome=reason(c,input)
      claim.stage=next
      claim.updatedAt=iso(c.now)
      data.assignee=c.actor.id
      return save()
    }
    default:invalid(c,'action')
  }
}
