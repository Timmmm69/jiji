import { h, field, btn, day } from './ui.mjs'
import { shopInstant } from './time.mjs'
import { publicationBlocked } from './products.mjs'

const groups = ['all', 'newGroup', 'agreedGroup', 'doneGroup']
const stage = {
  new: 'newGroup', agreed: 'agreedGroup', transit: 'agreedGroup',
  returning: 'agreedGroup', sold: 'doneGroup', expired: 'doneGroup', cancelled: 'doneGroup'
}

function normalized(s) {
  return s.toLocaleLowerCase('ru').replaceAll('ё', 'е').replace(/\s+/g, ' ').trim()
}

function due(order) {
  return Date.parse(order.status === 'new' ? order.expiresAt : order.agreedAt) || 0
}

export function queueView(orders, query, group) {
  const words = normalized(query).replace(/^№\s*/, '').split(' ')
  const counts = Object.fromEntries(groups.map(name => [name, 0]))
  const rows = []
  for (const order of orders) {
    const contents = normalized([order.number, ...order.lines.map(line => line.title)].join(' '))
    if (!words.every(word => contents.includes(word))) continue
    const groupKey = stage[order.status]
    counts[groupKey]++
    counts.all++
    if (group === 'all' || group === groupKey) rows.push(order)
  }
  rows.sort((a, b) => {
    const bucket = groups.indexOf(stage[a.status]) - groups.indexOf(stage[b.status])
    if (bucket) return bucket
    if (stage[a.status] === 'doneGroup') return Date.parse(b.createdAt) - Date.parse(a.createdAt)
    return Number(b.status === 'returning') - Number(a.status === 'returning') ||
      Number(!!b.overdue) - Number(!!a.overdue) || due(a) - due(b)
  })
  return { rows, counts }
}

function expired(order) {
  return order.status === 'new' && (order.overdue ?? Date.parse(order.expiresAt) <= Date.now())
}

export function orderActions(order) {
  if (expired(order)) return []
  return {
    new: ['agree', 'amend', 'cancel'],
    agreed: ['complete', 'dispatch', 'amend', 'cancel'],
    transit: ['complete', 'cancel'],
    returning: ['receiveBack']
  }[order.status] || []
}

export const confirmationKeys = {
  agree: 'saveTime', amend: 'saveAmend', dispatch: 'saveDispatch', complete: 'saveComplete',
  cancel: 'saveCancel', receiveBack: 'saveReceiveBack'
}

// Match the server quote: a reduction retains the reservation, an increase
// purchases the entire line at the current price and version.
function pricedLine(original, line) {
  return original && line.qty <= original.qty ? { ...original, qty: line.qty } : line
}

export function reviewLines(order, lines) {
  if (!lines.length) return { error: 'emptyLines' }
  const original = new Map(order.lines.map(line => [line.variantId, line]))
  let total = 0
  const ids = new Set()
  const payload = []
  for (const line of lines) {
    const { variantId, qty, version, price } = pricedLine(original.get(line.variantId), line)
    if (price == null) return { error: 'unavailable' }
    if (!Number.isSafeInteger(qty) || qty < 1 || qty > 100000 || ids.has(variantId) ||
        !Number.isSafeInteger(price) || price < 1 || lines.length > 50) return { error: 'invalidQty' }
    ids.add(variantId)
    total += qty * price
    if (!Number.isSafeInteger(total)) return { error: 'invalidQty' }
    const item = { variantId, qty, price }
    if (version != null) item.version = version
    payload.push(item)
  }
  const unchanged = original.size === lines.length && lines.every(line => original.get(line.variantId)?.qty === line.qty)
  return { total, payload, unchanged }
}

export function contactLink(contact) {
  const value = contact.trim()
  if (/^\+?[\d ()-]+$/.test(value) && /^\+?\d{6,15}$/.test(value.replace(/[ ()-]/g, ''))) {
    return 'tel:' + value.replace(/[ ()-]/g, '')
  }
  if (/^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/.test(value)) return 'mailto:' + value
  return null
}

export async function orders(ctx) {
  const { root, ui, path, t, state, active, call } = ctx
  const label = key => t('order.' + key)
  const common = { ...ctx, label }
  if (!ui.can('orders')) throw Object.assign(new Error(), { code: 'FORBIDDEN' })
  if (!path[1]) {
    const saved = state.orders ??= { group: 'all', q: '' }
    const group=ctx.params.get('stage')
    if (groups.includes(group) && !saved.anchor) Object.assign(saved,{group,q:''})
    return queue(common, saved)
  }
  root.replaceChildren(h('p', { role: 'status' }, label('loading')))
  const { order } = await call('order.get', { id: path[1] })
  if (active()) card(common, order)
}

function badge(order, label) {
  return h('span', { class: 'd-pill', 'data-stage':order.status }, label('status.' + order.status))
}

function deadline(order, label, timezone) {
  if (order.status === 'returning') return h('strong', null, label('pending'))
  if (!['new', 'agreed', 'transit'].includes(order.status)) return null
  const isNew = order.status === 'new'
  const warning = expired(order) ? label('checkExpiry') : order.overdue ? label('overdue') : ''
  return h('div', { class: 'dq-deadline' },
    h('span', null, label(isNew ? 'expires' : 'delivery'), ' ', day(isNew ? order.expiresAt : order.agreedAt, timezone)),
    warning && h('strong', null, warning))
}

async function queue(ctx, saved) {
  const { root, label, ui, go, call, onDispose, active, error } = ctx
  let entries = [], loaded = false, lastUpdate = '', pending = false
  const search = h('input', { type: 'search', value: saved.q, maxlength: 100, placeholder: label('query'),
    oninput() {
      saved.q = search.value
      saved.group = 'all'
      render()
    }
  })
  const filters = groups.map(name => btn('', () => {
    saved.group = name
    render()
  }))
  const info = h('span', { class: 'd-muted' }, label('loading'))
  const warning = h('div', { role: 'status' })
  const list = h('div', { class: 'dq-list' })
  const reset = btn(label('clear'), () => {
    search.value = saved.q = ''
    saved.group = 'all'
    render()
    search.focus()
  }, 'quiet')
  root.replaceChildren(h('div', { class: 'd-stack' },
    h('div', { class: 'd-split' }, h('h1', null, label('queue')), btn(label('refresh'), () => load())),
    h('div', { class: 'dq-search' }, field(label('search'), search), reset),
    h('div', { class: 'd-row dq-groups', role: 'group', 'aria-label': label('groups') }, filters),
    h('div', null, info, warning), list))

  function render() {
    const { rows, counts } = queueView(entries, saved.q, saved.group)
    reset.hidden = !saved.q
    filters.forEach((button, index) => {
      const key = groups[index]
      button.textContent = label(key) + ' · ' + counts[key]
      button.setAttribute('aria-pressed', String(key === saved.group))
    })
    const cards = rows.map(order => {
      const node = h('a', { href: '#/orders/' + encodeURIComponent(order.id), class: 'd-card dq-link',
        'data-order': order.id, onclick(event) {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          saved.anchor = { id: order.id, top: node.getBoundingClientRect().top }
          go('orders/' + encodeURIComponent(order.id))
        } },
        h('div', { class: 'd-split' }, h('strong', null, '№ ', order.number), badge(order, label)),
        h('span', { class: 'd-muted' }, day(order.createdAt, ctx.ui.config.timezone)),
        h('div', null, order.lines.map(item => item.title + ' × ' + item.qty).join(' · ')),
        h('div', { class: 'd-split' }, deadline(order, label, ctx.ui.config.timezone), h('strong', { class: 'd-money' }, ui.money(order.total))))
      return node
    })
    if (!cards.length && loaded) cards.push(h('div', { class:'d-blank', role:'status' },
      h('strong',null,label(saved.q && !counts.all ? 'noResults' : 'empty')),
      saved.q || saved.group!=='all' ? btn(label('clear'),()=>reset.click()) :
        ui.can('sell') && btn(ctx.t('startSale'),()=>go('products'),'primary')))
    list.replaceChildren(...cards)
  }

  function remember() {
    const focus = document.activeElement
    const anchor = list.contains(focus) ? focus :
      Array.from(list.children).find(row => row.getBoundingClientRect().bottom > 0)
    if (!anchor?.dataset.order) return null
    return { id: anchor.dataset.order, top: anchor.getBoundingClientRect().top, focus: anchor === focus }
  }

  function restore(anchor) {
    if (!anchor || !active()) return
    const row = Array.from(list.children).find(row => row.dataset.order === anchor.id)
    if (!row) return
    if (anchor.focus) row.focus({ preventScroll: true })
    const delta = row.getBoundingClientRect().top - anchor.top
    if (Math.abs(delta) > 1) window.scrollBy({ top: delta, behavior: 'instant' })
  }

  async function load() {
    if (pending || document.hidden || !active()) return
    pending = true
    list.setAttribute('aria-busy', 'true')
    try {
      const data = await call('order.queue', {})
      if (!active()) return
      const changed = !loaded || data.orders.length !== entries.length ||
        data.orders.some((next, index) => {
          const prev = entries[index]
          return prev.id !== next.id || prev.version !== next.version || prev.overdue !== next.overdue
        })
      const anchor = changed || warning.childElementCount ? remember() : null
      entries = data.orders
      loaded = true
      lastUpdate = day(new Date(), ui.config.timezone) + ' · ' + ui.config.timezone
      warning.replaceChildren()
      info.textContent = label('updated') + ' ' + lastUpdate
      if (changed) render()
      if (saved.anchor) {
        const target = { ...saved.anchor, focus: true }
        delete saved.anchor
        requestAnimationFrame(() => restore(target))
      } else if (anchor && (anchor.focus || window.scrollY > 0)) restore(anchor)
    } catch (e) {
      if (!active()) return
      if (e.code === 'FORBIDDEN' || e.code === 'UNAUTHORIZED') {
        entries = []
        list.replaceChildren()
        error(e)
        return
      }
      if (!lastUpdate) info.textContent = ''
      const anchor = remember()
      warning.replaceChildren(h('div', { class: 'd-alert' }, label('stale')))
      if (anchor && (anchor.focus || window.scrollY > 0)) restore(anchor)
    } finally {
      pending = false
      list.removeAttribute('aria-busy')
    }
  }

  render()
  onDispose(pollVisible(load, document, window))
  await load()
}

// The same tab may receive both events on return. The later one replaces the timer.
export function pollVisible(load, page, host) {
  let timer, stopped = false
  function schedule(ms) {
    host.clearTimeout(timer)
    if (page.hidden || stopped) return
    timer = host.setTimeout(async () => {
      if (page.hidden || stopped) return
      await load()
      schedule(30000)
    }, ms)
  }
  const resume = () => schedule(150)
  page.addEventListener('visibilitychange', resume)
  host.addEventListener('focus', resume)
  schedule(30000)
  return () => {
    stopped = true
    host.clearTimeout(timer)
    page.removeEventListener('visibilitychange', resume)
    host.removeEventListener('focus', resume)
  }
}

function receipt({ label, ui }, lines, total) {
  return h('div', { class: 'dq-receipt' },
    lines.map(item => h('div', { class: 'd-split' },
      h('div', null, h('strong', null, item.title),
        h('div', { class: 'd-muted' }, ui.money(item.price), ' × ', item.qty, ' ', label('units'))),
      h('span', { class: 'd-money' }, ui.money(item.price * item.qty)))),
    h('div', { class: 'd-split' }, h('strong', null, label('total')), h('strong', { class: 'd-money' }, ui.money(total))))
}

function contactPanel({ label, notify, run }, contact) {
  const href = contactLink(contact)
  const text = h('div', { class: 'dq-contact', tabindex: 0 }, contact)
  const copy = btn(label(href ? 'copy' : 'reach'), () => run(async () => {
    try {
      await navigator.clipboard.writeText(contact)
      notify(label('copied'))
    } catch {
      text.focus()
      window.getSelection()?.selectAllChildren(text)
      notify(label('copyHint'))
    }
  }), 'quiet')
  return h('section', { class: 'd-card d-stack' }, h('h2', null, label('contact')), text,
    h('div', { class: 'd-row' }, href && h('a', { href, class: 'dq-reach' }, label('reach')), copy))
}

function review(ctx, order, proposal) {
  const { label } = ctx
  const { action, reason, agreedAt, draft } = proposal
  const hint = ({ agree: 'agreeHint', amend: 'amendHint', dispatch: 'dispatchHint',
    complete: order.status === 'transit' ? 'transitHint' : 'completeHint',
    cancel: order.status === 'transit' ? 'recallHint' : 'cancelHint', receiveBack: 'receiveBackHint' })[action]
  return h('div', { class: 'd-stack' },
    h('strong', null, '№ ', order.number, ' · ', label('version'), ' ', order.version),
    agreedAt && h('strong', null, label('delivery'), ' ', day(agreedAt, ctx.ui.config.timezone), ' · ', ctx.ui.config.timezone),
    reason && h('div', null, label(action === 'cancel' ? 'cancelReason' : 'reason'), ' · ', reason),
    draft && h('h3', null, label('before')),
    receipt(ctx, order.lines, order.total),
    draft && h('h3', null, label('after')),
    draft && receipt(ctx, draft.lines, draft.total),
    h('p', null, label(hint)))
}

function card(ctx, order, conflict) {
  const { root, label, call, write, run, notify, go, confirm, active } = ctx
  const actions = orderActions(order)
  const editor = h('section', { class: 'd-stack', hidden: true })
  const buttons = h('div', { class: 'd-row d-sticky dq-actions' }, actions.map((name, index) =>
    btn(label(name), () => choose(name), name === 'cancel' ? 'danger' : index === 0 ? 'primary' : '')))
  const heading = h('h1', { tabindex: -1 }, label('card'), ' № ', order.number)

  function showEditor(...children) {
    buttons.hidden = true
    editor.hidden = false
    editor.replaceChildren(...children)
    editor.querySelector('input,textarea')?.focus()
  }

  function hideEditor() {
    editor.hidden = true
    editor.replaceChildren()
    buttons.hidden = false
    buttons.querySelector('button')?.focus()
  }

  async function submit(proposal) {
    const { draft, ...input } = proposal
    const { action } = input
    const submitKey = confirmationKeys[action]
    const verify = action === 'complete' || action === 'amend'
    if (!await confirm(label(verify ? 'verify' : action), review(ctx, order, proposal), label(submitKey), action === 'cancel')) return
    if (!active()) return
    try {
      const result = await write('order.change', { id: order.id, version: order.version, ...input })
      if (!active()) return
      card(ctx, result.order)
      notify(label('saved'))
    } catch (e) {
      if (!active()) return
      if (!['CONFLICT', 'INVALID_STATE', 'OFFER_CHANGED', 'OUT_OF_STOCK'].includes(e.code)) throw e
      const fresh = await call('order.get', { id: order.id })
      if (!active()) return
      const message = fresh.order.version === order.version && draft ? 'offer' : 'conflict'
      card(ctx, fresh.order, { message, old: order, proposal, differences: e.details?.lines })
    }
  }

  function choose(action) {
    if (action === 'amend') {
      return run(async () => {
        const { items } = await call('goods.list', { ids: order.lines.map(l => l.variantId) })
        if (!active() || !buttons.isConnected) return
        showEditor(amendments(ctx, order, hideEditor, submit, items))
      })
    }
    if (action === 'agree' || action === 'cancel') {
      const isTime = action === 'agree'
      const control = isTime
        ? h('input', { type: 'datetime-local', required: true })
        : h('input', { type: 'text', maxlength: 240, required: true })
      control.addEventListener('input', () => control.setCustomValidity(''))
      showEditor(h('div', { class: 'd-stack d-card' }, field(label(isTime ? 'agreedAt' : 'cancelReason'),
        control, isTime ? ctx.ui.config.timezone : null),
        h('div', { class: 'd-row' }, btn(label(action), () => run(async () => {
          if (!isTime) control.value = control.value.trim()
          if (!control.reportValidity()) return
          const proposal = { action }
          if (isTime) {
            const date = shopInstant(control.value,ctx.ui.config.timezone)
            if (!date || date.getTime() <= Date.now()) {
              control.setCustomValidity(label(date ? 'future' : 'clockChange'))
              control.reportValidity()
              return
            }
            proposal.agreedAt = date.toISOString()
          } else proposal.reason = control.value
          await submit(proposal)
        }), isTime ? 'primary' : 'danger'), btn(label('close'), hideEditor, 'quiet'))))
      return
    }
    run(() => submit(action === 'complete' ? { action, consent: true } : { action }))
  }

  const refresh = async () => {
    const fresh = await call('order.get', { id: order.id })
    if (active()) card(ctx, fresh.order)
  }
  const compare = conflict && h('section', { class: 'd-card d-stack' },
    h('div', { class: 'd-alert', role: 'alert' }, label(conflict.message)),
    conflict.differences?.map(item => {
      const line = conflict.proposal.draft?.lines.find(row => row.variantId === item.variantId)
      return h('div', null, line?.title, ' · ', label('current'), ' · ',
        item.price ? ctx.ui.money(item.price) : label('unavailable'), ' · ', label('free'), ' ', item.free)
    }),
    h('h2', null, label('draft'), ' · ', label(conflict.proposal.action)),
    review(ctx, conflict.old, conflict.proposal),
    h('div', { class: 'd-row' },
      conflict.proposal.draft && actions.includes('amend') && btn(label('reselect'), () => choose('amend')),
      btn(label('discard'), () => compare.remove(), 'quiet')))
  root.replaceChildren(h('div', { class: 'd-stack' },
    h('div', { class: 'd-split' }, btn(label('back'), () => go('orders'), 'quiet'),
      btn(label('refresh'), () => run(refresh))),
    h('div', { class: 'd-split' }, heading, badge(order, label)), compare,
    conflict && h('h2', null, label('current')),
    h('div', { class: 'd-grid' },
      h('section', { class: 'd-card d-stack' }, h('h2', null, label('items')), receipt(ctx, order.lines, order.total)),
      h('div', { class: 'd-stack dq-side' },
        h('div', { class: 'd-card d-stack' }, deadline(order, label, ctx.ui.config.timezone),
          h('div', null, label('created'), ' ', day(order.createdAt, ctx.ui.config.timezone)),
          order.saleId && h('div', null, label('sale'), ' · ', order.saleId),
          h('small', { class: 'd-muted' }, ctx.ui.config.timezone, ' · ', label('version'), ' ', order.version, ' · ', label('terms'), ' ', order.termsVersion)),
        order.contact && (ctx.ui.mode === 'local'
          ? h('div', { class: 'd-card d-stack' }, h('strong', null, order.contact),
            h('p', { class: 'd-muted' }, 'Статус изменится только в локальной витрине.'))
          : contactPanel(ctx, order.contact)))),
    editor, actions.length ? buttons : null))
  heading.focus({preventScroll:!conflict})
}

function amendments(ctx, order, close, submit, items) {
  const { label, ui, call, run, active, error, onDispose } = ctx
  const snapshot = new Map(order.lines.map(l => [l.variantId, l]))
  const actual = line => pricedLine(snapshot.get(line.variantId), line)
  const offer = (product, qty) => ({ variantId: product.id, qty, version: product.version,
    title: [product.title, product.label].filter(Boolean).join(' · '), price: product.price })
  const lines = order.lines.map(line => {
    const product = items.find(p => p.id === line.variantId)
    return product ? offer(product, line.qty) : { ...line, price: null }
  })
  const list = h('div', { class: 'dq-receipt' })
  const total = h('strong', { class: 'd-money', 'aria-live': 'polite' })
  const reason = h('input', { type: 'text', required: true, maxlength: 240 })
  const consent = h('input', { type: 'checkbox', required: true })
  const notice = h('div', { role: 'alert' })
  const results = h('div', { class: 'dq-results' })
  const limit = 6
  let version = 0, timer, page, offset = 0
  const search = h('input', { type: 'search', maxlength: 200, placeholder: label('productQuery'),
    oninput: () => find(0, 250) })

  function update() {
    consent.checked = false
    notice.replaceChildren()
    const review = reviewLines(order, lines)
    total.textContent = review.error ? label(review.error) : ui.money(review.total)
  }

  function draw() {
    list.replaceChildren(...lines.map(line => {
      const name = h('strong'), amount = h('div', { class: 'd-muted' })
      const displayPrice = () => {
        const item = actual(line), before = snapshot.get(item.variantId)
        name.textContent = item.title
        amount.textContent = !item.price ? label('unavailable') :
          (before && before.price !== item.price ? ui.money(before.price) + ' → ' : '') + ui.money(item.price)
      }
      displayPrice()
      const quantity = h('input', { type: 'number', inputmode: 'numeric', required: true,
        min: 1, max: 100000, step: 1, value: line.qty, oninput() {
          line.qty = quantity.valueAsNumber
          displayPrice()
          update()
        } })
      const remove = btn(label('remove'), () => {
        const index = lines.indexOf(line)
        lines.splice(index, 1)
        draw()
        const inputs = list.querySelectorAll('input')
        const focus = inputs[index] || inputs[index - 1] || search
        focus.focus()
      }, 'quiet', { 'aria-label': label('remove') + ' · ' + line.title })
      return h('div', { class: 'd-split' },
        h('div', null, name, amount),
        h('div', { class: 'dq-quantity' }, field(label('qty'), quantity), remove))
    }))
    update()
    if (page) showResults()
  }

  function showResults() {
    const products = page.items.map(product => {
      const original = order.lines.find(line => line.variantId === product.id)
      const included = lines.some(line => line.variantId === product.id)
      const category = ui.config.categories.find(item => item.id === product.categoryId)
      const available = product.published && product.price > 0 &&
        !publicationBlocked(ui.mode,product,category) && (product.stock.free > 0 || original)
      const title = original?.title || [product.title, product.label].filter(Boolean).join(' · ')
      const price = original?.price ?? product.price
      const action = included ? 'included' : available ? 'add' : 'unavailable'
      const add = btn(label(action), () => {
        lines.push(offer(product, 1))
        draw()
        const quantity = list.querySelectorAll('input')[lines.length - 1]
        quantity.focus()
        quantity.select()
      }, '', { disabled: included || !available || lines.length >= 50, 'aria-label': label(action) + ' · ' + title })
      return h('div', { class: 'd-split' }, h('div', null, h('strong', null, title),
        h('div', { class: 'd-muted' }, price && ui.money(price) + ' · ', label('free'), ' ', product.stock.free)), add)
    })
    if (!products.length) products.push(h('p', null, label('none')))
    if (offset || page.total > limit) products.push(h('div', { class: 'd-split' },
      btn(label('prev'), () => find(offset - limit), '', { disabled: !offset }),
      h('span', null, offset + 1, '–', offset + page.items.length, ' / ', page.total),
      btn(label('next'), () => find(offset + limit), '', { disabled: offset + limit >= page.total })))
    results.replaceChildren(...products)
  }

  function find(start, delay = 0) {
    const request = ++version
    clearTimeout(timer)
    page = null
    results.replaceChildren(h('progress', { 'aria-label': label('find') }))
    timer = setTimeout(async () => {
      if (!active() || !results.isConnected) return
      try {
        const data = await call('goods.list', { q: search.value.trim(), limit, offset: start })
        if (request !== version || !active() || !results.isConnected) return
        page = data
        offset = start
        showResults()
      } catch (e) {
        if (request !== version || !active() || !results.isConnected) return
        results.replaceChildren(btn(label('refresh'), () => find(start)))
        error(e)
      }
    }, delay)
  }

  const save = btn(label('saveAmend'), () => run(async () => {
    const review = reviewLines(order, lines)
    if (review.error || review.unchanged) {
      notice.replaceChildren(h('div', { class: 'd-alert' }, label(review.error || 'unchanged')))
      return
    }
    reason.value = reason.value.trim()
    if (!reason.reportValidity() || !consent.reportValidity()) return
    await submit({ action: 'amend', reason: reason.value, consent: true, lines: review.payload,
      draft: { lines: lines.map(line => ({ ...actual(line) })), total: review.total } })
  }), 'primary')
  draw()
  find(0)
  onDispose(() => clearTimeout(timer))
  return h('div', { class: 'd-card d-stack' }, h('h2', null, label('amend')),
    h('div', { class: 'd-muted' }, label('amendHint')),
    h('div', { class: 'd-grid' },
      h('div', { class: 'd-stack dq-side' }, list,
        h('div', { class: 'd-split' }, label('after'), total)),
      h('div', { class: 'd-stack dq-side' }, field(label('find'), search), results)),
    field(label('reason'), reason),
    h('label', { class: 'd-check' }, consent, label('consent')),
    notice, h('div', { class: 'd-row d-sticky dq-actions' }, save, btn(label('close'), close, 'quiet')))
}

