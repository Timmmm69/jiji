import { h, btn, field, check, select, title, note, row, split, stack, card, grid, badge } from './ui.mjs'

export const tabs=['appearance','texts','help','bot','categories','schedule','versions']
export const surfaces=['web','mini','desk','bot']
export const editorSurfaces=mode=>mode==='local'?['web','desk']:surfaces
export const editorTabs=mode=>mode==='local'?tabs.filter(tab=>tab!=='bot'):tabs

// Keep the full revision intact. Hide only controls absent from the local shop.
const hiddenLocalTexts = new Set([
  'desk.channelDemo','desk.contact','desk.order.contact','desk.order.copy','desk.order.copied',
  'desk.order.copyHint','desk.order.reach','store.contact','store.contactHint','store.contactInfo',
  'store.invalidContact','store.shopContact','store.noContact','store.message','store.write',
  'store.copyContact','store.copyMessage','store.copyNumber','store.recovery','store.recoveryInfo',
  'store.recoveryToken','store.issueCode','store.restore','store.restoreInfo','store.restoreConfirm',
  'store.tokenRequired','store.tokenWarning'
])

export function sample(text,long=false,mode) {
  const example=long ? {number:'Л-000129876',total:'2 547 120,00',expiresAt:'31 декабря 2026, 18:00',
    agreedAt:'29 декабря 2026, 10:30',title:'Блокнот в клетку с плотной зелёной обложкой, 240 страниц',
    count:'100000',qty:'100000',name:'Блокнот с закладкой и резинкой',price:'125 750,50'} :
    {number:'1',total:'12,00',expiresAt:'10:00',agreedAt:'15:00',title:'А5',name:'А5',price:'1,00'}
  if(mode==='local') {
    example.title=long?'Тестовая серия · Вариант с длинным названием и описанием':'Серия'
    example.name=long?'Тестовый вариант с дополнительной характеристикой':'Вариант'
  }
  return text.replace(/\{(\w+)\}/g,(_,k)=>Object.hasOwn(example,k)?example[k]:long?'1234567890':'1')
}

export function matches(registry,texts,{q='',screen='',surface='',bot=false},mode) {
  const query=q.trim().toLocaleLowerCase('ru')
  return Object.entries(registry).filter(([key,d])=>
    (mode!=='local'||!hiddenLocalTexts.has(key)) &&
    (bot?d.surfaces.includes('bot'):d.surfaces.some(s=>s!=='bot')) &&
    (!screen||screen===d.group) && (!surface||d.surfaces.includes(surface)) &&
    (!query||[key,d.group,d.text,...Object.values(texts).map(v=>v[key])].some(v=>v?.toLocaleLowerCase('ru').includes(query))))
}

export function surfacesFor(definition) {
  return definition.surfaces.filter(surface=>surface!=='common')
}

function dictionary({t,ui},ed,dirty,bot) {
  const {config:{texts},registry}=ed
  const query=ed[bot?'botSearch':'search']??={bot}
  const list=h('div',{class:'d-dictionary'})
  const search=h('input',{type:'search',value:query.q||'',oninput:e=>{query.q=e.target.value;render()}})
  const defs=matches(registry,texts,{bot},ui.mode)
  const groups=Array.from(new Set(defs.map(([,d])=>d.group))).sort((a,b)=>a.localeCompare(b,'ru'))
  const screen=select([['',t('all')],...groups.map(g=>[g,g])],query.screen||'',v=>{query.screen=v;render()})
  const surface=select([['',t('all')],...editorSurfaces(ui.mode).filter(s=>s!=='bot').map(s=>[s,t(s)])],query.surface||'',v=>{query.surface=v;render()})
  function render() {
    const found=matches(registry,texts,query,ui.mode)
    if(bot) found.sort((a,b)=>Number(b[0].startsWith('telegram.'))-Number(a[0].startsWith('telegram.')))
    list.replaceChildren(note(t('texts')+' · '+found.length))
    if(!found.length) list.append(note(t('noData')))
    let offset=0
    const more=btn(t('more'),()=>{const start=list.children.length-1;page();list.children[start]?.querySelector('summary')?.focus()})
    function page() {
      more.remove()
      for(const [key,def] of found.slice(offset,offset+24)) {
        const preferred=bot?'bot':query.surface||(def.surfaces.length===1?def.surfaces[0]:null)
        const summary=h('summary',null,h('span'),note(''))
        function summarize() {
          summary.firstChild.textContent=texts[preferred]?.[key]??texts.common[key]??def.text
          const labels=def.surfaces.map(s=>t(s)+(Object.hasOwn(texts[s],key)?' · '+t('activeText'):''))
          summary.lastChild.textContent=[...new Set([def.group,...labels])].join(' · ')
        }
        summarize()
        const detail=h('details',{class:'d-definition','data-key':key},summary)
        detail.addEventListener('toggle',()=>{
          if(!detail.open) return
          ed.focusKey=key
          ed.focusSurface=preferred
          const content=stack(note(key),note(t('original')+' · '+def.text))
          const vars=[...(def.required||[]),...(def.optional||[])]
          content.append(vars.length?row(...vars.map(v=>badge('{'+v+'} · '+t(def.required?.includes(v)?'required':'optional')))):note(t('noVariables')))
          function edit(s) {
            const name=s==='common'?t(s):t(s)+' · '+t('override')
            const el=stack()
            function draw() {
              const value=texts[s][key]
              const common=texts.common[key]??def.text
              function change(v) {
                if(v===undefined) delete texts[s][key]
                else texts[s][key]=v
                dirty()
                draw()
                summarize()
                el.querySelector('textarea,button')?.focus()
              }
              if(s!=='common' && value===undefined) {
                el.replaceChildren(split(note(t(s)+' · '+t('inherited')),btn(t('override')+' · '+t(s),()=>change(texts.common[key]??def.text))))
                return
              }
              const samples=stack()
              const input=h('textarea',{rows:3,maxlength:4096,value:value??common,'data-surface':s,
                onfocus:()=>{ed.focusKey=key;ed.focusSurface=s==='common'?preferred:s},
                oninput:()=>{input.removeAttribute('aria-invalid');texts[s][key]=input.value;dirty();examples()}})
              function examples() {
                samples.replaceChildren(...(vars.length?[false,true]:[false]).map(long=>
                  note(t(vars.length?long?'long':'short':'example')+' · '+sample(input.value,long,ui.mode))))
                summarize()
              }
              examples()
              el.replaceChildren(field(name,input),samples,btn(t(s==='common'?'resetText':'useCommon'),()=>{
                change(s==='common'?def.text:undefined)
              },'quiet'))
            }
            draw()
            return el
          }
          content.classList.add('d-definition-content')
          content.append(edit('common'),...surfacesFor(def).map(edit))
          detail.querySelector('.d-definition-content')?.remove()
          detail.append(content)
          if(ed.issue?.key===key) {
            const target=content.querySelector('[data-surface="'+ed.issue.surface+'"]')??content.querySelector('textarea')
            target.setAttribute('aria-invalid','true')
            target.focus()
            target.scrollIntoView({block:'center'})
            ed.issue=null
          }
        })
        list.append(detail)
        if(ed.issue?.key===key) detail.open=true
      }
      offset+=24
      if(offset<found.length) list.append(more)
    }
    page()
    while(ed.issue && offset<found.length && !list.querySelector('details[open]')) page()
  }
  render()
  return stack(h('div',{class:'d-grid d-text-filters'},field(t('searchText'),search),field(t('section'),screen),!bot&&field(t('surface'),surface)),list)
}

export function editPanel(ctx,ed,tab,dirty,render) {
  const {ui,t}=ctx, c=ed.config, owner=ui.can('settings')
  const input=(obj,key,label=key,opts={},hint='')=>field(t(label),h('input',{value:obj[key]??'','data-field':key,...opts,oninput:e=>{
    e.target.removeAttribute('aria-invalid')
    const value=e.target.value
    obj[key]=opts.type==='number'?Number(value):['logo','currency'].includes(key)&&!value?null:key==='currency'?value.toUpperCase():value
    dirty()
  }}),hint)
  const bool=(obj,key,label=key)=>check(t(label),obj[key],v=>{obj[key]=v;dirty()})
  const refresh=(item,selector)=>{
    dirty()
    render()
    const anchor=item && ed.anchors.get(item)
    const mobile=ctx.root.querySelector('.d-tab-select')
    const target=anchor?.querySelector(selector||'summary') ?? (mobile.offsetWidth?mobile:ctx.root.querySelector('[data-tab][aria-pressed=true]'))
    target?.focus({preventScroll:true})
    if(anchor) target?.scrollIntoView({block:'center'})
  }
  const anchor=(item,element)=>{ed.anchors.set(item,element);return element}
  function move(list,item) {
    const idx=list.indexOf(item)
    const shift=delta=>{list.splice(idx,1);list.splice(idx+delta,0,item);refresh(item,'button:not(:disabled)')}
    return row(btn(t('moveUp'),()=>shift(-1),'quiet',{disabled:idx===0}),
      btn(t('moveDown'),()=>shift(1),'quiet',{disabled:idx===list.length-1}))
  }
  if(tab==='texts'||tab==='bot') return dictionary(ctx,ed,dirty,tab==='bot')
  if(tab==='appearance') return stack(
    card(grid(input(c,'name'),input(c,'logo','logo',{},t('logoHint'))),
      ui.mode==='local' ? grid(input(c,'hours','hours',{disabled:!owner}),input(c,'locale','locale',{readonly:true})) : [
        grid(input(c,'contact','contact',{disabled:!owner}),input(c,'hours','hours',{disabled:!owner})),
        grid(input(c,'locale','locale',{readonly:true}),input(c,'currency','currency',{disabled:!owner,maxlength:3},t('currencyHint')))]),
    card(title(t('theme')),grid(...Object.keys(c.theme).map(k=>{
      const pick=h('input',{type:'color',value:c.theme[k],oninput:()=>{hex.value=c.theme[k]=pick.value;hex.removeAttribute('aria-invalid');dirty()}})
      const hex=h('input',{value:c.theme[k],'data-field':'theme.'+k,maxlength:7,'aria-label':t(k)+' HEX',oninput:()=>{
        hex.removeAttribute('aria-invalid')
        c.theme[k]=hex.value
        if(/^#[a-f\d]{6}$/i.test(hex.value)) pick.value=hex.value
        dirty()
      }})
      return h('div',{class:'d-colors'},field(t(k),pick),hex)
    }))),
    owner?card(title(t('features')),bool(c.features,'saved','favorites'),bool(c.features,'alternatives'),bool(c.features,'analytics')):note(t('onlyOwner')))
  if(tab==='schedule') {
    const s=c.schedule, date=h('input',{type:'date'})
    return stack(!owner&&note(t('onlyOwner')),h('fieldset',{class:'d-stack d-card',disabled:!owner},
      note(t('scheduleNote')),input(c,'timezone'),title(t('days')),
      row(...['monday','tuesday','wednesday','thursday','friday','saturday','sunday'].map((k,i)=>
        check(t(k),s.days.includes(i+1),v=>{
          s.days=v?[...s.days,i+1].sort():s.days.filter(n=>n!==i+1)
          dirty()
        }))),
      grid(input(s,'open','open',{type:'time'}),input(s,'close','end',{type:'time'})),
      grid(...['remindHours','expireHours'].map(k=>input(s,k,k,{type:'number',min:1,max:720}))),
      field(t('exceptions'),date),btn(t('addDate'),()=>{
        if(date.value&&!s.closed.includes(date.value)){s.closed.push(date.value);s.closed.sort();refresh()}
      }),s.closed.map(v=>split(v,btn(t('remove'),()=>{s.closed=s.closed.filter(d=>d!==v);refresh()})))))
  }
  if(tab==='help') return stack(!owner&&note(t('onlyOwner')),c.pages.map(page=>{
    const disabled=!owner && page.id!=='help'
    return anchor(page,card(split(title(page.title),owner&&move(c.pages,page)),
      input(page,'title','heading',{disabled,maxlength:120}),field(t('body'),h('textarea',{rows:5,value:page.body,disabled,'data-field':'body',
        oninput:e=>{page.body=e.target.value;dirty()}}))))
  }))
  const lines=(obj,k)=>field(t(k),h('textarea',{rows:3,value:obj[k].join('\n'),oninput:e=>{
    obj[k]=e.target.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
    dirty()
  }}),t('oneLine'))
  const code=(obj,existing)=>input(obj,'id','id',{readonly:existing},existing?'':t('idHint'))
  const setOpen=(item,open)=>{if(open)ed.open.add(item);else ed.open.delete(item)}
  function category(cat) {
    const before=ed.publishedItems.has(cat)
    return anchor(cat,h('details',{class:'d-card',open:ed.open.has(cat),ontoggle:e=>setOpen(cat,e.target.open)},
      h('summary',null,cat.title||t('newCategory'),' · ',cat.fields.length),
      stack(move(c.categories,cat),grid(code(cat,!!before),input(cat,'title','categoryTitle')),
        split(bool(cat,'active','activeCategory'),badge(t(cat.kind==='unknown'?'unclassified':cat.kind))),
        !before&&[note(t('policy')),btn(t('remove'),()=>{c.categories.splice(c.categories.indexOf(cat),1);refresh()})],
        title(t('fields')),cat.fields.map(f=>anchor(f,h('details',{class:'d-card',open:ed.open.has(f),ontoggle:e=>setOpen(f,e.target.open)},
          h('summary',null,f.title||t('newField')),stack(move(cat.fields,f),
            grid(code(f,ed.publishedItems.has(f)),input(f,'title','fieldTitle')),
            grid(field(t('type'),select([['text',t('string')],['number',t('number')],['select',t('select')]],f.type,
              v=>{f.type=v;dirty()})),input(f,'unit')),row(bool(f,'required'),bool(f,'filter')),
            grid(lines(f,'values'),lines(f,'aliases')),
            btn(t('deleteField'),()=>ctx.run(async()=>{
              if(!await ctx.confirm(t('deleteField'),f.title||f.id,t('remove'),true))return
              cat.fields.splice(cat.fields.indexOf(f),1); refresh(cat)
            }),'quiet'))))),
        btn(t('newField'),()=>{
          const f={id:'',title:'',type:'text',unit:'',required:false,filter:true,values:[],aliases:[]}
          cat.fields.push(f);ed.open.add(cat);ed.open.add(f);refresh(f,'input')
        }))))
  }
  return stack(c.categories.map(category),btn(t('newCategory'),()=>{
    const cat={id:'',title:'',kind:'unknown',active:true,fields:[]}
    c.categories.push(cat);ed.open.add(cat);refresh(cat,'input')
  }))
}
