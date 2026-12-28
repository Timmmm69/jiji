import { h, row, split, stack, grid, card, note, title, btn, field, select, badge, icon, check } from './ui.mjs'
import { scanner, media } from './media.mjs'

const filters = ['all', 'new', 'unpriced', 'hidden', 'low', 'uncovered', 'covered']
const pageSize = 24
const shared = ['title', 'brand', 'seriesCover']
const individual = ['label', 'description', 'variantCover', 'attrs']
const pathFor = id => 'products/' + encodeURIComponent(id)
const nameOf = p => [p.title, p.label].filter(Boolean).join(' · ')
const category = (ui, id) => ui.config.categories.find(c => c.id === id)
const normalized = s => s.normalize('NFKC').toLowerCase().replaceAll('ё','е').replaceAll(',', '.').trim()
const priceText = minor => minor == null ? '' : (minor / 100).toFixed(2).replace('.', ',')
const maxMinor = Math.floor(Number.MAX_SAFE_INTEGER / 100000)
const uniqueSeries = rows => [...new Map(rows.map(p => [p.seriesId, p])).values()]
const localCovers = ['1','2','3','4','5','6','7']

export function coverPath(mode, product) {
  const id = [product.variantCover,product.seriesCover].find(value => localCovers.includes(value))
  return mode === 'local' && id ? '/local-covers/'+id+'.png' : null
}

function preview(ui, product) {
  if (ui.mode !== 'local') return null
  const src = coverPath(ui.mode,product)
  return h('span',{class:'dp-art','aria-hidden':'true'},
    src ? h('img',{src,alt:'',loading:'lazy',decoding:'async'}) : icon('products'))
}

export function publicationBlocked(mode, product, category) {
  const kind = mode === 'local' ? 'regulated' : 'safe'
  return mode === 'closed' || product.kind !== kind || category?.kind !== kind || !category.active
}

// The supplier can print the unit directly in the value. Keep that marking intact.
export function attributeText(mode, value, unit) {
  if (mode === 'local' && !/^\d+(?:[.,]\d+)?$/.test(value.trim())) return value
  return [value,unit].filter(Boolean).join(' ')
}

export function parsePrice(input) {
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(input.trim())
  if (!match) return null
  const minor = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'))
  return minor > 0 && minor <= maxMinor ? minor : null
}

export function inventoryView(rows, {q = '', categoryId, filter}) {
  const words = normalized(q).split(/\s+/)
  const matches = rows.filter(p => {
    if (categoryId && p.categoryId !== categoryId) return false
    if (filter === 'hidden' && p.published || filter === 'unpriced' && p.price != null ||
        filter === 'new' && (p.published || p.price != null) || filter === 'low' && p.stock.free > 2 ||
        filter === 'covered' && !p.variantCover && !p.seriesCover && !p.thumb ||
        filter === 'uncovered' && (p.variantCover || p.seriesCover || p.thumb)) return false
    if (!words[0]) return true
    const haystack = normalized([p.title, p.brand, p.label, p.id, p.seriesId, ...Object.values(p.attrs)].join(' '))
    return words.every(word => haystack.includes(word))
  })
  return filter === 'uncovered' || filter === 'series' ? uniqueSeries(matches) : matches
}

// Keep a conflict actionable even when a concurrent price edit removes a row from “Без цены”.
export function inventoryPage(items, options, target = {}) {
  const rows = inventoryView(items,options)
  const count = rows.length
  const pinned = target.conflict || (target.pin && target.price)
  if (pinned && !rows.some(p => p.id === pinned)) {
    const current = items.find(p => p.id === pinned)
    if (current) rows.unshift(current)
  }
  const index = rows.findIndex(p => p.id === (pinned || target.price))
  const limit = index >= options.limit ? (Math.floor(index / pageSize) + 1) * pageSize : options.limit
  return {rows, count, pinned, limit}
}

// Never pass a cached object wholesale to goods.save. Price and visibility use their own rights.
export function productPayload(product, mode) {
  const keys = mode === 'series' ? shared : mode === 'create' ? ['categoryId', ...shared, ...individual]
    : ['seriesId', ...individual]
  const payload = mode === 'series' || mode === 'variant' ? {id:product.id, version:product.version} : {}
  for (const key of keys) {
    const value = product[key]
    if (key === 'attrs') {
      payload.attrs = Object.fromEntries(Object.entries(value).map(([id, text]) => [id, text.trim()]).filter(([, text]) => text))
    } else {
      payload[key] = value?.trim() || (key.endsWith('Cover') ? null : '')
    }
  }
  return payload
}

// Merge only edits made locally. Concurrent changes in other fields must survive a rebase.
export function rebaseProduct(base, local, current, mode) {
  const next = {...current}
  const fields = mode === 'series' ? shared : ['seriesId', ...individual]
  for (const key of fields) {
    if (key === 'attrs') {
      next.attrs = {...current.attrs}
      for (const id of new Set([...Object.keys(base.attrs), ...Object.keys(local.attrs)])) {
        if (base.attrs[id] !== local.attrs[id]) next.attrs[id] = local.attrs[id] ?? ''
      }
    } else if (base[key] !== local[key]) next[key] = local[key]
  }
  return next
}

export const productDraftPrefix = ui => 'desk.products:' + JSON.stringify([ui.installId, ui.actor.id]) + ':'

export function clearProductDrafts(ui) {
  try {
    const prefix = productDraftPrefix(ui)
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(prefix)) sessionStorage.removeItem(key)
    }
  } catch { /* This browser has disabled storage. Drafts in state are dropped on logout. */ }
}

// Keep the creation key with the draft if a successful reply is lost across reloads.
export function productDraft(base, local, previous) {
  if (base.id) return {base,local}
  return {base,local,attempt:previous?.attempt ?? crypto.randomUUID()}
}

function draftSlot(ctx, mode, id) {
  const key = productDraftPrefix(ctx.ui) + JSON.stringify([mode, id])
  const memory = ctx.state.products.drafts
  let draft = memory.get(key)
  if (!draft) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(key))
      if (saved?.base && saved.local != null && (saved.base.id ?? saved.base.seriesId ?? '') === id &&
          (mode === 'price' ? typeof saved.local === 'string' : typeof saved.local === 'object' && saved.local.attrs)) {draft = saved; memory.set(key,draft)}
    } catch { /* No valid draft in this tab. */ }
  }
  return {
    get value() { return draft },
    clearIfUnchanged(submitted) {
      if (submitted && memory.get(key)===submitted) this.set(null)
    },
    set(value) {
      draft = structuredClone(value)
      if (value) memory.set(key, draft)
      else memory.delete(key)
      try {
        if (value) sessionStorage.setItem(key, JSON.stringify(value))
        else sessionStorage.removeItem(key)
      } catch {
        if (!ctx.state.products.warned) {
          ctx.state.products.warned = true
          ctx.notify(ctx.tr('noDraftStorage'))
        }
      }
    }
  }
}

async function readInventory(ctx) {
  const rows = new Map()
  let offset = 0
  do {
    const {items, total} = await ctx.call('goods.list', {offset, limit:500})
    if (!ctx.active()) return []
    for (const p of items) rows.set(p.id, p)
    offset += items.length
    if (!items.length || offset >= total) break
  } while (ctx.active())
  return [...rows.values()]
}

function stockLine(t, stock) {
  return h('dl',{class:'dp-stock','data-availability':stock.free===0?'none':stock.free<=2?'low':'normal'}, ['free','reserved','physical','transit','isolated'].map(key =>
    h('div',null,h('dt',null,t(key)),h('dd',null,stock[key]))))
}

export function seriesCaption(items, id) {
  const target=items.find(p=>p.seriesId===id)
  if (!target) return id
  const same=items.some(p=>p.seriesId!==id && p.title===target.title && p.brand===target.brand)
  return [target.brand,target.title,same && id].filter(Boolean).join(' · ')
}

function differences(ctx, base, mine, current) {
  const {tr:t, ui, items} = ctx
  const cells = []
  const show = (label, a, b, c, format=value=>value) => {
    if (a === b && b === c) return
    const values = [[t('before'), a]]
    if (a !== c) values.push([t('after'), c])
    if (b !== a) values.push([t('mine'), b])
    cells.push(h('div',{class:'dp-change'}, h('strong',null,label),
      values.map(([label, value]) => split(note(label), h('span',null,format(value) || t('noValue'))))))
  }
  const display = (key, value) => {
    if (key === 'price') return value == null ? t('noPrice') : ui.money(value)
    if (key === 'published') return t(value ? 'published' : 'private')
    if (key === 'seriesId') return seriesCaption(items,value)
    return value
  }
  for (const key of ['version', 'seriesId', ...shared, 'label', 'description', 'variantCover', 'price', 'published']) {
    const label = key === 'title' ? 'name' : key === 'seriesId' ? 'series' : key
    show(t(label),base[key],mine[key],current[key],value=>display(key,value))
  }
  for (const field of category(ui,current.categoryId)?.fields || []) {
    show(field.title,base.attrs[field.id],mine.attrs[field.id],current.attrs[field.id])
  }
  return cells
}

function conflictBox(ctx, base, mine, current, rebase, discard) {
  const {tr:t} = ctx
  return h('section',{class:'d-alert d-stack',role:'alert',tabindex:-1},
    title(t('conflict')), note(t('conflictHint')), differences(ctx,base,mine,current),
    row(btn(t('rebase'),rebase,'primary'),btn(t('takeLatest'),discard)))
}

function focusPrice(input) {
  if (!input) return
  input.focus({preventScroll:true})
  input.select()
  input.scrollIntoView({block:'center'})
}

function priceEditor(ctx, p, next) {
  const {ui, tr:t, run, write, notify} = ctx
  if (!ui.can('price')) return h('strong',{class:'d-money'},p.price == null ? t('noPrice') : ui.money(p.price))
  const slot = draftSlot(ctx,'price',p.id)
  const base = slot.value?.base || p
  const input = h('input',{type:'text', inputmode:'decimal', enterkeyhint:next ? 'next' : 'done',
    value:slot.value?.local ?? priceText(p.price), maxlength:14, autocomplete:'off',
    'aria-label':t('priceFor',{name:nameOf(p)}), placeholder:'0,00', 'data-price':p.id})
  const warning = h('small',{role:'alert',hidden:true},t('validPrice'))
  const hint = h('small',{class:'d-muted',hidden:!slot.value},t('draft'))
  const submit = h('button',{type:'submit', 'aria-label':next ? t('saveNext') : t('savePrice')},
    next ? [ui.mode === 'local' ? 'Сохранить' : t('next'),icon('arrow')] : t('savePrice'))
  const form = h('form',{class:'dp-price'}, field(ui.mode === 'local' ? ctx.t('productPrice') : t('price'),input),submit)
  const panel = stack(form,warning,hint)
  if (slot.value && base.version !== p.version) {
    submit.disabled = true
    const proposed = {...base,price:parsePrice(input.value)}
    const box = conflictBox(ctx,base,proposed,p,() => {
      slot.set({base:p,local:input.value})
      ctx.paint({price:p.id, pin:true})
    },() => {
      slot.set(null)
      ctx.paint({price:p.id})
    })
    input.readOnly = true
    panel.append(box)
    return panel
  }
  input.addEventListener('input',() => {
    warning.hidden = true
    input.removeAttribute('aria-invalid')
    const changed = input.value !== priceText(p.price)
    hint.hidden = !changed
    slot.set(changed ? {base:p,local:input.value} : null)
  })
  form.addEventListener('submit',event => {
    event.preventDefault()
    run(async() => {
      const price = parsePrice(input.value)
      if (price == null) {
        warning.hidden = false
        input.setAttribute('aria-invalid','true')
        input.focus()
        return
      }
      if (price !== p.price) {
        input.readOnly = true
        try {
          const {product} = await write('goods.price',{id:p.id,version:p.version,price})
          if (!ctx.active()) return
          Object.assign(p,product)
          slot.set(null)
          notify(t('priceSaved'))
        } catch (e) {
          if (e.code !== 'CONFLICT') throw e
          await ctx.refresh({conflict:p.id})
          return
        } finally { input.readOnly = false }
      } else {
        slot.set(null)
        if (!next) notify(t('noChange'))
      }
      ctx.paint({price:next || (ctx.state.products.filter==='unpriced'?undefined:p.id)})
      if(!next && ctx.state.products.filter==='unpriced') ctx.root.querySelector('[role=status]')?.focus()
    })
  })
  return panel
}

function visibility(ctx, p) {
  const {ui, tr:t, run, write, confirm, notify} = ctx
  const status = badge(t(p.published ? 'published' : 'private'))
  if (!ui.can('publish')) return status
  const categoryInfo = category(ui,p.categoryId)
  const restricted = publicationBlocked(ui.mode,p,categoryInfo)
  const reason = !p.price ? 'needPrice' : restricted ? 'restricted' : null
  const label = t(p.published ? 'hide' : 'publish')
  const action = btn(label,() => run(async() => {
    const published = !p.published
    const summary = stack(h('strong',null,nameOf(p)), p.price && ui.money(p.price),
      note(t(published ? 'publishHint' : 'hideHint')))
    if (!await confirm(t(published ? 'publishPrompt' : 'hidePrompt'),summary,label,!published) || !ctx.active()) return
    try {
      const {product} = await write('goods.publish',{id:p.id,published,version:p.version})
      if (!ctx.active()) return
      Object.assign(p,product)
      notify(t('visibilitySaved'))
      ctx.paint()
    } catch (e) {
      if (e.code !== 'CONFLICT') throw e
      await ctx.refresh()
      const current = ctx.items.find(item => item.id === p.id)
      if (current) await confirm(t('conflict'),stack(differences(ctx,p,{...p,published},current)),t('takeLatest'))
    }
  }),'quiet',{disabled:!p.published && !!reason})
  return stack(split(status,action),reason && note(t(reason)))
}

function productList(ctx) {
  const {root, ui, go, state, tr:t, params} = ctx
  const options = state.products
  const local = ui.mode === 'local'
  const available = local ? ['all','series',...filters.slice(1)] : filters
  const incoming = params.get('filter')
  if (available.includes(incoming) && (!options.linked || options.linked !== incoming)) {
    Object.assign(options,{filter:incoming, q:'', categoryId:'', limit:pageSize, scroll:0, focus:null})
  }
  options.linked = incoming
  const search = h('input',{type:'search', maxlength:300, value:options.q, placeholder:t('hint'),
    oninput: e => change({q:e.target.value})})
  const categories = select([['',t('allCategories')], ...ui.config.categories.map(c => [c.id,c.title])],
    options.categoryId, categoryId => change({categoryId}))
  const filtersBar = h('div',{class:'dp-filters',role:'group','aria-label':t('filters')},
    available.map(filter => btn(filter==='series'?'Линейки':t(filter), () => change({filter}),'quiet',{'data-filter':filter})))
  const status = h('p',{class:'d-muted',role:'status',tabindex:-1})
  const results = h('div',{class:'dp-list'})
  const tail = h('div',{class:'d-row'})
  const reset = btn(t('reset'),() => {
    categories.value = search.value = ''
    change({q:'',categoryId:'',filter:'all'})
    search.focus()
  },'quiet')
  const refresh = btn([icon('refresh'),t('refresh')],() => ctx.run(() => ctx.refresh()),'quiet')
  const bulk=row(),selected=new Map()
  let selecting=false,rank=null
  function editSelection(){
    if(!ui.can('publish')||local)return
    const action=btn('Скрыть выбранные · '+selected.size,()=>ctx.run(async()=>{
      const items=[...selected.values()]
      if(!await ctx.confirm('Скрыть варианты?',stack(items.map(p=>nameOf(p))),'Скрыть',true))return
      await ctx.write('goods.hideMany',{items:items.map(({id,version})=>({id,version}))})
      ctx.notify('Скрыто · '+items.length)
      await ctx.refresh()
    }),'primary',{disabled:!selected.size})
    bulk.replaceChildren(btn(selecting?'Отменить выбор':'Выбрать несколько',()=>{
      selecting=!selecting;selected.clear();editSelection();paint()
    },'quiet'),...(selecting?[action]:[]))
  }
  editSelection()
  const priority=!local&&ui.can('reports')&&ui.config.features.saved&&btn('Скрытые по спросу',()=>ctx.run(async()=>{
    const data=await ctx.call('report.rank')
    rank=new Map(data.items.map(x=>[x.id,x.n]))
    change({filter:'hidden',ranked:true})
  }),'quiet')
  root.replaceChildren(
    split(h('h1',null,t('title')),ui.can('content') && btn([icon('plus'),t('create')],() => go('products/new'),'primary')),
    h('div',{class:'d-stack dp-controls'},h('div',{class:'dp-find'},field(t('search'),search),field(t('category'),categories)),
      filtersBar,row(priority,scanner(ctx,q=>{search.value=q;change({q,filter:'all'})}),bulk),
      h('div',{class:'d-split dp-status'},status,row(reset,refresh))),results,tail)

  function change(changes) {
    if(changes.filter&&!changes.ranked)rank=null
    Object.assign(options,changes,{limit:pageSize,focus:null,scroll:0})
    paint()
  }
  function paint(target = {}) {
    const items=rank?[...ctx.items].sort((a,b)=>(rank.get(b.id)||0)-(rank.get(a.id)||0)):ctx.items
    const {rows, count, pinned, limit} = inventoryPage(items,options,target)
    options.limit = limit
    const visible = rows.slice(0,options.limit)
    for (const button of filtersBar.children) {
      button.setAttribute('aria-pressed',String(button.dataset.filter === options.filter))
    }
    reset.hidden = !options.q && !options.categoryId && options.filter === 'all'
    const lines = options.filter === 'series'
    const grouped = lines || options.filter === 'uncovered'
    status.textContent = lines ? 'Линеек найдено '+count : t(grouped ? 'seriesFound' : 'found',{count})
    if(local && !grouped && count && !pinned) {
      const total = key => rows.reduce((sum,p)=>sum+p.stock[key],0)
      status.textContent += ' · '+t('physical')+' '+total('physical')+' · '+t('reserved')+' '+total('reserved')+' · '+t('free')+' '+total('free')
    }
    results.classList.toggle('dp-series-list',local && grouped)
    const entries = visible.map((p,index) => {
      const label = grouped ? p.title : nameOf(p)
      const open = btn([h('span',null,label),icon('arrow')],() => {
        options.focus = p.id
        options.scroll = window.scrollY
        go(pathFor(p.id))
      },'dp-open',{'data-open':p.id, 'aria-label':t('open',{name:label})})
      const subtitle = note([p.brand,category(ui,p.categoryId)?.title].filter(Boolean).join(' · '))
      if (local && grouped && p.id !== pinned) {
        const siblings = ctx.items.filter(s=>s.seriesId===p.seriesId)
        return card(h('div',{class:'dp-local-name'},preview(ui,{seriesCover:p.seriesCover}),stack(subtitle,open)),
          row(siblings.map(s => btn([s.label||s.title,badge(s.stock.free)],()=>go(pathFor(s.id)),'',
            {'aria-label':nameOf(s)+' · '+t('free')+' '+s.stock.free}))),
          ui.can('content') && btn(t('seriesEdit'),()=>go(pathFor(p.id)+'?edit=series')))
      }
      if (grouped && p.id !== pinned) return card(subtitle,open,ui.can('content') &&
        btn(t('seriesEdit'),() => go(pathFor(p.id)+'?edit=series')))
      const identity = h('div',{class:'dp-identity'},subtitle,open,badge(t(p.published?'published':'private')))
      if(rank)identity.append(note('Ожидают · '+(rank.get(p.id)||0)))
      if(selecting&&p.published)identity.append(check('Выбрать',selected.has(p.id),on=>{
        if(on&&selected.size>=50){ctx.notify('За один раз можно скрыть до 50 вариантов');paint();return}
        if(on)selected.set(p.id,{...p})
        else selected.delete(p.id)
        editSelection()
      }))
      return h('section',{class:'d-card dp-line'},
        local ? h('div',{class:'dp-local-name'},preview(ui,p),identity) :
          p.thumb?h('div',{class:'dp-local-name'},h('img',{class:'dp-image',width:64,height:64,src:p.thumb,alt:''}),identity):identity,
        stockLine(t,p.stock),priceEditor(ctx,p,rows[index+1]?.id),ctx.stockActions(p))
    })
    results.replaceChildren(...(rows.length ? entries : [note(t(ctx.items.length?'empty':'emptyCatalog'))]))
    tail.replaceChildren()
    if (visible.length < rows.length) tail.append(btn(t('more'),() => {
      options.limit += pageSize
      paint({focus:rows[visible.length].id})
    }))
    const match = (kind,id) => [...results.querySelectorAll('[data-'+kind+']')].find(el => el.dataset[kind] === id)
    if (target.price) focusPrice(match('price',target.price))
    if (target.focus) match('open',target.focus)?.focus({preventScroll:!!target.restore})
    if (target.conflict) match('price',target.conflict)?.closest('section')?.querySelector('[role=alert]:not([hidden])')?.focus()
  }
  ctx.paint = paint
  paint({focus:options.focus,restore:true})
  const frame = requestAnimationFrame(() => {
    if (ctx.active() && options.scroll) window.scrollTo(0,options.scroll)
  })
  ctx.onDispose(() => cancelAnimationFrame(frame))
}

function productDetails(ctx, p) {
  const {root, ui, tr:t, go} = ctx
  const cat = category(ui,p.categoryId)
  const siblings = ctx.items.filter(item => item.seriesId === p.seriesId)
  const cover = (id, fallback) => id || t(fallback)
  const heading = stack(note([p.brand,cat?.title].filter(Boolean).join(' · ')),h('h1',null,nameOf(p)))
  const body = [
    split(btn([icon('back'),t('back')],() => go('products'),'quiet'),btn(t('refresh'),() => ctx.run(() => ctx.refresh()),'quiet')),
    ui.mode==='local' ? h('div',{class:'dp-local-name dp-detail'},preview(ui,p),heading) : heading,
    grid(
      card(stockLine(t,p.stock),note(t('stockHint')),ctx.stockActions(p)),
      card(priceEditor(ctx,p),visibility(ctx,p))),
    ...(ui.mode!=='local'&&ui.mode!=='closed'&&p.kind==='safe'?[media(ctx,p,publicationBlocked(ui.mode,p,cat))]:[]),
    grid(card(split(title(t('variant')),ui.can('content') && btn(t('variantEdit'),() => go(pathFor(p.id)+'?edit=variant'))),
        p.label && h('strong',null,p.label),p.description && h('p',{class:'dp-description'},p.description),
        cat?.fields.filter(f => p.attrs[f.id]).map(f => split(note(f.title),h('span',null,attributeText(ui.mode,p.attrs[f.id],f.unit)))),
        split(note(t('variantCover')),h('span',null,cover(p.variantCover,p.seriesCover?'inherited':'neutral'))),
        split(note(t('code')),h('code',null,p.id))),
      card(split(title(t('series')),ui.can('content') && btn(t('seriesEdit'),() => go(pathFor(p.id)+'?edit=series'))),
        h('strong',null,p.title),p.brand && note(p.brand),
        split(note(t('seriesCover')),h('span',null,cover(p.seriesCover,'neutral'))),
        split(title(t('variants')),ui.can('content') && btn(t('add'),() => go('products/new?series='+encodeURIComponent(p.seriesId)))),
        row(siblings.map(s => btn(ui.mode==='local' ? [s.label || s.title,badge(t('free')+' '+s.stock.free)] : s.label || s.title,() => go(pathFor(s.id)),s.id===p.id?'primary':'',
          {'aria-current':s.id===p.id?'true':null})))))]
  root.replaceChildren(...body)
}

export async function products(context) {
  const {ui, state, params, path, go, root, active, t} = context
  state.products ??= {drafts:new Map(),filter:'all',q:'',categoryId:'',limit:pageSize}
  const ctx = {...context,tr:(key,vars) => t('product.'+key,vars)}
  const id = path[1]
  const tr = ctx.tr
  ctx.items = await readInventory(ctx)
  if (!active()) return

  function paint(target = {}) {
    if (!active()) return
    if (!id) return productList(ctx)
    const add = id === 'new'
    const series = params.get('series')
    const p = ctx.items.find(item => add ? item.seriesId === series : item.id === id)
    const edit = params.get('edit')
    const mode = add ? (series ? 'add' : 'create') : ['series','variant'].includes(edit) ? edit : null
    if ((!p && mode !== 'create') || (add && !ui.can('content'))) {
      root.replaceChildren(h('h1',null,tr('missing')),btn(tr('back'),() => go('products')))
    } else if (ui.can('content') && mode) {
      productForm(ctx,p,mode)
    } else {
      productDetails(ctx,p)
      if (target.conflict) root.querySelector('[role=alert]:not([hidden])')?.focus()
    }
  }
  ctx.paint = paint
  ctx.refresh = async (target = {}) => {
    try {
      const items = await readInventory(ctx)
      if (!active()) return
      ctx.items = items
      root.querySelector('.dp-stale')?.remove()
      ctx.paint(target)
    } catch (e) {
      if (active() && !root.querySelector('.dp-stale')) {
        root.prepend(h('div',{class:'d-alert dp-stale',role:'alert'},tr('stale'),
          btn(tr('refresh'),() => ctx.run(() => ctx.refresh()))))
      }
      throw e
    }
  }
  paint()
  const onVisible = () => {
    if (!document.hidden && active()) ctx.run(() => ctx.refresh())
  }
  document.addEventListener('visibilitychange',onVisible)
  ctx.onDispose(() => document.removeEventListener('visibilitychange',onVisible))
}

function productForm(ctx, item, mode) {
  const {ui, tr:t, root, go, run, confirm, write, notify} = ctx
  const categories = ui.mode==='local' ? ui.config.categories.filter(c=>c.kind==='regulated') : ui.config.categories
  if (!categories.length) {
    root.replaceChildren(h('h1',null,t('create')),note(t('noCategory')),btn(t('back'),() => go('products')))
    return
  }
  const creating = mode === 'create' || mode === 'add'
  const destination = item ? pathFor(item.id) : 'products'
  const back = () => go(destination)
  const current = creating ? {
    categoryId:item?.categoryId || categories[0].id, title:item?.title || '', brand:item?.brand || '',
    seriesCover:item?.seriesCover || null, seriesId:item?.seriesId, label:'', description:'', variantCover:null, attrs:{}
  } : item
  const slot = draftSlot(ctx,mode,current.id ?? current.seriesId ?? '')
  const base = slot.value?.base ?? current
  const local = structuredClone(slot.value?.local ?? current)
  const conflict = !creating && base.version !== current.version
  const heading = {create:'create',add:'add',series:'editSeries',variant:'editVariant'}[mode]
  const saveDraft = () => slot.set(productDraft(base,local,slot.value))
  const change = (key,value) => {
    local[key] = value
    saveDraft()
  }
  const control = (key, label, maxlength, attrs = {}, hint) => field(t(label),
    h(key === 'description' ? 'textarea' : 'input', {name:key,maxlength, value:local[key] || '',
      oninput:event => change(key,event.target.value), ...attrs}),hint)
  function coverField(key) {
    const code = control(key,key,128,{pattern:'[a-zA-Z0-9][a-zA-Z0-9_\\-]{0,127}',title:t('codeOnly')},t('coverId'))
    if (ui.mode !== 'local') return code
    const input = code.querySelector('input')
    const options = h('div',{class:'dp-gallery',role:'group','aria-label':t(key)})
    const clear = key==='seriesCover' ? 'Без фото' : 'Как у серии'
    const buttons = new Map()
    function selectCover() {
      for (const [id,button] of buttons) button.setAttribute('aria-pressed',String((input.value || null)===id))
    }
    input.addEventListener('input',selectCover)
    for (const id of [null,...localCovers]) {
      const label = id ? t(key)+' '+id : clear
      const choose = btn(id ? [preview(ui,{seriesCover:id}),id] : clear,()=>{
        input.value = id || ''
        change(key,id)
        selectCover()
      },'',{'aria-label':label})
      buttons.set(id,choose)
      options.append(choose)
    }
    selectCover()
    return stack(title(t(key)),options,h('details',{open:!!input.value && !buttons.has(input.value)},
      h('summary',null,'Код изображения'),code,note('В локальной витрине видны только изображения из этой подборки.')))
  }
  const discard = () => {
    slot.set(null)
    ctx.paint()
  }
  const cancel = () => run(async() => {
    if (slot.value && !await confirm(t('discard'),t('discardHint'),t('discardAction'),true)) return
    slot.set(null)
    back()
  })
  const createFields = () => {
    const cat = category(ui, local.categoryId)
    const fields = cat?.fields || []
    const values = fields.map(f => {
      const value = local.attrs[f.id] || ''
      const props = {value, required:f.required, name:'attrs.'+f.id, oninput:event => {
        local.attrs[f.id] = event.target.value
        saveDraft()
      }}
      const input = f.type === 'select'
        ? h('select',props,h('option',{value:''},t('select')),f.values.map(v => h('option',{value:v},v)))
        : h('input',{...props,maxlength:200,inputmode:f.type === 'number' ? 'decimal' : null})
      const unit = ui.mode==='local' && value && attributeText(ui.mode,value,f.unit)===value ? '' : f.unit
      return field(unit ? t('unit',{title:f.title,unit}) : f.title,input)
    })
    return fields.length ? stack(title(t('attributes')),grid(values)) : null
  }
  const fields = h('div')
  const updateFields = () => {
    const controls = createFields()
    fields.replaceChildren(...(controls ? [controls] : []))
    fields.hidden = !controls
  }
  updateFields()

  const contents = []
  if (mode === 'series' || mode === 'create') {
    const cat = mode === 'create' ? field(t('category'),select(categories.map(c => [c.id,c.title]),
      local.categoryId, value => {
        local.attrs = {}
        change('categoryId',value)
        updateFields()
      }),t('changedCategory')) : note(category(ui,current.categoryId)?.title)
    contents.push(card(title(t('series')),mode === 'series' && note(t('seriesHint')), cat,
      grid(control('title','name',180,{required:true}),control('brand','brand',100)),coverField('seriesCover')))
  }
  if (mode !== 'series') {
    const targets = uniqueSeries(ctx.items.filter(p => p.categoryId === current.categoryId && p.kind === current.kind))
    const move = mode === 'variant' && targets.length > 1 && field(t('move'),
      select(targets.map(p => [p.seriesId,seriesCaption(targets,p.seriesId)]),
        local.seriesId,id => change('seriesId',id)),t('moveHint'))
    contents.push(card(title(t('variant')),move,control('label','label',200), fields,
      control('description','description',2000,{rows:4}),coverField('variantCover')))
  }
  async function save() {
    if (conflict || !ctx.active()) return
    const payload = productPayload(creating ? local : {...local,id:current.id,version:current.version},mode)
    if (!creating) {
      const changes = differences(ctx,current,local,current)
      if (!changes.length || JSON.stringify(payload) === JSON.stringify(productPayload(current,mode))) {
        notify(t('noChange'))
        return
      }
      const siblings = ctx.items.filter(p => p.seriesId === current.seriesId)
      const exempt = siblings.filter(p => p.variantCover)
      const preview = stack(h('strong',null,nameOf(current)),
        (mode === 'series' ? siblings.some(p => p.published) : current.published) && note(t('publishedEdit')),
        mode === 'series' && note(t('affects',{count:siblings.length})),
        mode === 'series' && exempt.length > 0 && local.seriesCover !== current.seriesCover &&
          stack(note(t('exempt')),row(exempt.map(p => badge(p.label || p.title)))),
        changes)
      if (!await confirm(t('review'),preview,t('save')) || !ctx.active()) return
    }
    inputs.disabled = true
    try {
      if (creating && !slot.value?.attempt) saveDraft()
      const submitted=slot.value
      const {product} = creating
        ? await ctx.call('goods.save',{product:payload},submitted.attempt)
        : await write('goods.save',{product:payload})
      if (!ctx.active()) {
        slot.clearIfUnchanged(submitted)
        return
      }
      slot.set(null)
      notify(t('saved'))
      go(pathFor(product.id))
    } catch (e) {
      if (e.code !== 'CONFLICT' || creating) throw e
      await ctx.refresh()
      root.querySelector('[role=alert]')?.focus()
    } finally { inputs.disabled = false }
  }

  const inputs = h('fieldset',{class:'dp-editor d-stack',disabled:conflict},contents)
  const banner = conflict ? conflictBox(ctx,base,local,current,() => {
    slot.set({base:current,local:rebaseProduct(base,local,current,mode)})
    ctx.paint()
  },discard) : slot.value && note(t('draft'))
  root.replaceChildren(
    stack(split(btn([icon('back'),t(current.title ? 'open' : 'back',{name:nameOf(current)})],back,'quiet'),
      item && note(category(ui,item.categoryId)?.title)),h('h1',null,t(heading)),creating && note(t('newHint')),banner),
    h('form',{class:'d-stack',onsubmit:event => {event.preventDefault(); run(save)}},inputs,
      h('div',{class:'d-split d-sticky'},btn(t('cancel'),cancel,'quiet'),
        h('button',{type:'submit',class:'primary',disabled:conflict},t('save')))))
}
