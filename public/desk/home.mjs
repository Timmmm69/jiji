import { h, icon, btn, note, title, split } from './ui.mjs'
import { queueView } from './orders.mjs'

// Render each independent source in place. A failed count is never shown as zero.
export async function home(ctx) {
  const {root,ui,t,call,active,error}=ctx
  const {timezone:timeZone,locale}=ui.config
  const date=new Date().toLocaleDateString(locale,{day:'numeric',month:'long',weekday:'long',timeZone})
  const link=(route,...children)=>h('a',{href:'#/'+route},...children)
  const action=(route,name,key)=>link(route,icon(name),h('span',null,t(key)),icon('arrow'))
  const count=()=>h('strong',null,'…')
  const jobs=[]
  function load(action,input,nodes,apply) {
    jobs.push(call(action,input).then(data=>{if(active()) apply(data)}).catch(e=>{
      nodes.forEach(node=>node.textContent='—')
      error(e)
    }))
  }

  const orders=count(), fresh=count(), agreed=count()
  const upcoming=h('div',{class:'dh-upcoming'})
  const queue=h('section',{class:'dh-orders'},
    link('orders?stage=all',h('span',null,icon('orders'),t('taskOrders')),icon('arrow')),
    icon('papers'), orders,
    h('div',{class:'dh-stages'},
      link('orders?stage=newGroup',h('span',null,t('order.newGroup')),fresh),
      link('orders?stage=agreedGroup',h('span',null,t('order.agreedGroup')),agreed)))
  load('order.queue',{},[orders,fresh,agreed],data=>{
    const {rows,counts}=queueView(data.orders,'','all')
    const total=counts.newGroup+counts.agreedGroup
    orders.textContent=total
    fresh.textContent=counts.newGroup
    agreed.textContent=counts.agreedGroup
    if(!total) {
      upcoming.append(icon('check'),note(t('noActive')))
      return
    }
    for(const order of rows.slice(0,Math.min(3,total))) {
      const stamp=order.status==='returning'?null:order.status==='new'?order.expiresAt:order.agreedAt
      const when=stamp&&new Date(stamp).toLocaleString(locale,{timeZone,day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})
      upcoming.append(link('orders/'+encodeURIComponent(order.id),h('strong',null,'№ '+order.number),
        h('span',null,t('order.status.'+order.status)),when&&h('time',{datetime:stamp},t(order.status==='new'?'order.expires':'order.delivery')+' '+when),icon('arrow')))
    }
  })
  const tasks=h('section',{class:'dh-rows'},title(t('tasks')))
  for (const [name,route,key,api,input,read] of [
    ['price','products?filter=unpriced','taskPrices','goods.list',{filter:'unpriced',limit:1},r=>r.total],
    ['inspection','inspection','taskReview','stock.pending',{},r=>r.items.length],
    ui.mode==='local'
      ? ['products','products?filter=uncovered','product.uncovered','goods.list',{filter:'uncovered',limit:1},r=>r.total]
      : ['inbox','inbox','taskDelivery','telegram.status',{summaryOnly:true},r=>r.retryable]
  ]) {
    const number=count()
    tasks.append(link(route,icon(name),h('span',null,t(key)),number,icon('arrow')))
    load(api,input,[number],r=>{
      const value=read(r)
      number.textContent=value??'—'
      if(value) number.className='dh-attention'
    })
  }
  const all=count()
  load('goods.list',{limit:1},[all],r=>{all.textContent=r.total})
  const stock=h('div',{class:'dh-stock'},
    link('products?filter=all',icon('products'),h('span',null,t('catalogSize')),all,icon('arrow')),
    action('intake','intake','taskIntake'))
  const refresh=btn([icon('refresh'),h('span',null,t('refresh'))],ctx.redraw,'quiet',{'aria-label':t('refresh')})
  const sale=link('products?filter=all',icon('plus'),t('startSale'))
  sale.className='dh-sale'
  root.append(h('div',{class:'dh-header'},h('div',null,
    h('h1',null,t('home')),note(date+' · '+timeZone)),refresh,sale),
    h('div',{class:'dh-board'},
      h('div',{class:'dh-column'},queue,upcoming),
      h('div',{class:'dh-column'},tasks,stock)),
    h('section',{class:'dh-links'},title(t('shortcuts')),
      h('div',null,action('sales','sales','sales'),action('reports','reports','reports'),action('settings','settings','taskEditor'))))
  await Promise.all(jobs)
}
