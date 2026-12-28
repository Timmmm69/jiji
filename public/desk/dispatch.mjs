import { h, field, btn, day, note, row, split, stack, card, badge, title, select, form, submit } from './ui.mjs'
import { shopInstant } from './time.mjs'
import { parsePrice } from './products.mjs'
import { stages, personal, shipping, labels, tariff } from '../store/methods.mjs'

export const taskNames = {
  review: 'Нужен ответ', pack: 'Собрать', pickup: 'Выдать', ship: 'Передать в доставку',
  late: 'Срок прошёл', issue: 'Проблемы', returns: 'Возвраты'
}
export function variantCode(id) {
  const compact = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id) ? id.slice(0, 8) : id
  return h('small', { class: 'd-muted', title: id }, compact)
}
const claims = { requested: 'На рассмотрении', approved: 'Ждём товар', received: 'Принят на осмотр',
  settled: 'Расчёт подтверждён', rejected: 'Отклонено' }
const issue = stage => ['delayed', 'damaged', 'lost', 'noShow'].includes(stage)
const openClaim = d => d?.claim && ['requested', 'approved', 'received'].includes(d.claim.stage)
const units = lines => lines.reduce((n, l) => n + l.qty, 0)
const amount = lines => lines.reduce((n, l) => n + l.price * l.qty, 0)
const packedQty = (d, line) => d.packed?.find(l => l.variantId === line.variantId)?.qty || 0
const packed = ({ lines, delivery }) => lines.length === 1 && !delivery.packed ||
  lines.every(l => packedQty(delivery, l) === l.qty)

export function orderTasks(order) {
  const { delivery: d, status } = order
  if (status === 'returning' || openClaim(d)) return ['returns']
  if (!['new', 'agreed', 'transit'].includes(status)) return []
  const result = []
  if (order.overdue && status !== 'new' && !d?.cancelRequest || d?.offer?.expired) result.push('late')
  if (issue(d?.stage)) result.push('issue')
  if (!d) return status === 'agreed' ? [...result, 'pack'] : result
  if (d.cancelRequest || d.addressReview || d.reduction || d.offer?.expired ||
      !d.offer && (d.requote || d.fee == null || status === 'new')) result.push('review')
  else if (status === 'agreed' && !d.offer) {
    if (d.stage === 'ready') result.push(order.overdue ? 'review' : 'pickup')
    else if (d.stage === 'registered' || !personal(d.method) && d.packed && packed(order)) result.push('ship')
    else result.push('pack')
  }
  return result
}

export function deliveryPrice(order, money) {
  const goods = order.total - (order.bonus?.discount || 0)
  const d = order.delivery
  if (!d || order.status === 'returning') return money(goods)
  return d.fee == null ? money(goods) + ' + доставка' : money(goods + d.fee)
}

const details = (caption, ...children) => h('details', { class: 'dq-more' }, h('summary', null, caption), stack(children))
const strong = text => h('strong', null, text)
const alert = text => h('div', { class: 'd-alert', role: 'status' }, text)
const reason = () => h('input', { required: true, maxlength: 500, autocomplete: 'off' })
const consent = text => h('label', { class: 'd-check' }, h('input', { type: 'checkbox', required: true }), text)
const price = (money, fee) => fee == null ? 'По согласованию' : fee ? money(fee) : 'Бесплатно'

function totals({ ui, order, d, method }, total = order.total, fee = d.fee) {
  const discount = Math.min(order.bonus?.discount || 0, Math.max(0, total - 1))
  return h('div', { class: 'dq-totals' },
    !!discount && split('Бонус', '−' + ui.money(discount)),
    split(method.payer === 'carrier' && fee ? 'Доставка · оплата службе' : 'Получение', price(ui.money, fee)),
    split(strong(fee == null ? 'Без доставки' : 'Всего'), strong(ui.money(total - discount + (fee || 0)))))
}

function deliveryInfo(s) {
  const { d, method, date, order, deadline } = s
  const latest = d.events.at(-1)
  const url = method.carrier === 'cdek' ? 'https://www.cdek.ru/ru/tracking/' :
    method.carrier === 'post' ? 'https://www.pochta.ru/tracking' : ''
  const track = h('code', { class: 'dq-contact', tabindex: 0 }, d.tracking)
  return card(split(title(method.name), badge(stages[d.stage])),
    deadline, d.rescheduleUntil && note('Если перенос не согласован к сроку, бронь снимется.'),
    d.tracking && [split('Трек', track), row(btn('Скопировать трек', () => s.run(async () => {
      try {
        await navigator.clipboard.writeText(d.tracking)
        s.notify('Трек скопирован')
      } catch {
        track.focus()
        window.getSelection()?.selectAllChildren(track)
        s.notify('Скопируйте выделенный трек вручную')
      }
    })), url && h('a', { class: 'dq-reach', href: url, target: '_blank', rel: 'noopener noreferrer' }, 'Сайт службы'))],
    latest && note(latest.source + ' · ' + date(latest.at)),
    d.agreement && h('p', null, d.agreement),
    d.cancelOutcome && note('Ответ на отмену · ' + d.cancelOutcome),
    d.addressDeclined && note('Изменение получателя отклонено. Действуют прежние данные.'),
    d.reductionDeclined && note('Уменьшение заказа отклонено. Действует прежний состав.'),
    details('Условия при оформлении', [d.seller, d.support, method.eta, method.terms,
      method.address, method.hours].filter(Boolean).map(text => h('p', null, text)),
      note('Версия условий ' + order.termsVersion)),
    details('История получения', d.events.slice().reverse().map(event =>
      split(strong(stages[event.stage]), note(event.source + ' · ' + date(event.at))))),
    note('Создана ' + date(order.createdAt) + ' · ' + s.ui.config.timezone + ' · Версия ' + order.version))
}

function team(s) {
  const { d, order, ui, save, act } = s
  const editor = h('input', { value: d.internalNote || '', maxlength: 500, autocomplete: 'off' })
  const mine = d.assignee === ui.actor.id
  const mayAssign = ['new', 'agreed', 'transit', 'returning'].includes(order.status) || openClaim(d)
  return card(title('Для сотрудников'),
    mayAssign && split(d.assignee ? 'В работе · ' + (mine ? 'вы' : d.assignee) : 'Ответственный не назначен',
      (mine || !d.assignee || ui.can('settings')) && act(mine ? 'Освободить' : 'Взять в работу',
        { action: 'assign', release: mine }, s.other ? 'Заявка перейдёт к вам от сотрудника ' + d.assignee + '.' : null)),
    d.internalNote && h('p', { class: 'dq-private' }, d.internalNote),
    details(d.internalNote ? 'Изменить заметку' : 'Оставить заметку',
      form(s, () => save({ action: 'note', note: editor.value.trim() }), field('Заметка для смены', editor,
        'Покупатель её не увидит. Чтобы убрать заметку, очистите поле.'), submit('Сохранить заметку'))))
}

const postalKeys = ['name', 'phone', 'postcode', 'city', 'address', 'point', 'pointCode']
function address(s, data) {
  const entries = Object.entries(data || {}).filter(([key, value]) => Object.hasOwn(labels, key) && value)
  const postal = postalKeys.map(key => data?.[key]).filter(Boolean).join(', ')
  const output = h('div', { class: 'dq-address' }, entries.map(([key, value]) =>
    h('div', null, note(key === 'contact' ? 'Контакт' : labels[key]), h('span', { class: 'dq-contact' }, value))))
  const fallback = h('input', { hidden: true, readonly: true, 'aria-label': 'Почтовые данные', value: postal })
  return stack(output, postal && btn('Скопировать данные для отправки', () => s.run(async () => {
    try {
      await navigator.clipboard.writeText(postal)
      s.notify('Скопированы только почтовые данные')
    } catch {
      fallback.hidden = false
      fallback.focus()
      fallback.select()
      s.notify('Скопируйте выделенные данные вручную')
    }
  })), fallback)
}

function recipient(s) {
  const { order, d, act } = s
  const panel = stack()
  const show = btn('Показать получателя и комментарий', () => s.run(async () => {
    const data = await s.call('order.recipient', { id: order.id })
    if (!s.active() || !panel.isConnected) return
    if (data.version !== order.version) return s.reload(alert(s.label('conflict')))
    const hide = btn('Скрыть реквизиты', () => {
      panel.replaceChildren(show)
      show.focus()
    }, 'quiet')
    panel.replaceChildren(hide, address(s, data.recipient))
    if (d.addressReview && data.pending && !s.other && !d.cancelRequest) {
      panel.append(title('Новый получатель'), address(s, data.pending),
        note('При одобрении переоформите отправку с новыми данными и проверьте тариф.'),
        row(act('Принять исправление', { action: 'reviewAddress', approve: true },
          'Прежняя регистрация отправления будет сброшена.', 'primary'),
        act('Оставить прежние данные', { action: 'reviewAddress', approve: false }, 'Отклонить исправление покупателя?')))
    }
    if (d.cancelRequest && !s.other) {
      const why = reason()
      panel.append(title('Запрос на отмену'), note(s.date(d.cancelRequest.at)), strong(data.cancelReason || ''),
        field('Ответ покупателю', why), row(...[true, false].map(approve => {
          const text = approve ? 'Одобрить отмену' : 'Отказать в отмене'
          return btn(text, () => s.run(async () => {
            why.value = why.value.trim()
            if (!why.reportValidity()) return
            await s.save({ action: 'reviewCancel', approve, reason: why.value }, text,
              stack(why.value, approve && s.label(order.status === 'transit' ? 'recallHint' : 'cancelHint')))
          }), approve ? 'primary' : '')
        })))
    }
    if (data.claimReason && d.claim) panel.append(title('Причина возврата'), h('p', null, data.claimReason))
    hide.focus()
  }))
  panel.append(show)
  return card(title('Реквизиты'), d.addressReview && alert('Сверьте исправления получателя перед отправкой.'),
    d.cancelRequest && alert('Покупатель просит отменить заказ. Откройте реквизиты, чтобы ответить.'), panel)
}

function nextTime(s, required) {
  const control = h('input', { type: 'datetime-local', required })
  control.addEventListener('input', () => control.setCustomValidity(''))
  return {
    field: field(personal(s.method) ? 'Дата и время выдачи' : 'Дата и время передачи', control,
      s.ui.config.timezone + (required ? '' : ' · необязательно')),
    value() {
      if (!required && !control.value) return null
      const date = shopInstant(control.value, s.ui.config.timezone)
      if (date && date.getTime() > Date.now()) return date.toISOString()
      control.setCustomValidity(s.label(date ? 'future' : 'clockChange'))
      control.reportValidity()
      return false
    }
  }
}

function agreement(s) {
  const when = nextTime(s, true)
  return form(s, () => {
    const agreedAt = when.value()
    if (agreedAt) return s.save({ action: 'agree', agreedAt }, 'Подтвердить время',
      stack(strong(s.date(agreedAt) + ' · ' + s.ui.config.timezone), totals(s), s.label('agreeHint')))
  }, when.field, submit('Подтвердить время'))
}

function quotation(s) {
  const { d, order, save, method } = s
  const mustDate = d.requote || d.declined || ['meet', 'chat'].includes(method.kind)
  const when = nextTime(s, mustDate)
  const cost = h('input', { required: true, inputmode: 'decimal', placeholder: '0,00', maxlength: 12,
    value: d.fee == null ? '' : (d.fee / 100).toFixed(2).replace('.', ',') })
  const why = reason()
  const sum = h('strong', { 'aria-live': 'polite' })
  function read() {
    const fee = /^0+([.,]0{1,2})?$/.test(cost.value.trim()) ? 0 : parsePrice(cost.value)
    const valid = fee != null && fee <= 1000000000 && Number.isSafeInteger(order.total + fee)
    cost.setCustomValidity(valid ? '' : 'Укажите стоимость от 0 до 10 000 000 с точностью до сотых.')
    sum.textContent = valid ? 'Всего ' + deliveryPrice({ ...order, delivery: { fee } }, s.ui.money) : ''
    return fee
  }
  cost.addEventListener('input', read)
  read()
  return form(s, () => {
    const at = when.value()
    why.value = why.value.trim()
    if (at === false || !why.reportValidity()) return
    const fee = read()
    return save({ action: 'quote', fee, reason: why.value, ...(at ? { at } : {}) }, 'Предложить условия',
      stack(at && strong(s.date(at) + ' · ' + s.ui.config.timezone), totals(s, order.total, fee), why.value,
        note('До ответа покупателя сохраняются действующий состав и бронь.')))
  }, field('Стоимость получения', cost, '0 — бесплатно'), sum, when.field,
  field('Предложение покупателю', why, 'Опишите условия и время. Ответ в течение ' + method.quoteHours +
    ' раб. ч. в пределах срока брони.'), submit('Предложить условия'))
}

function comparison(s, offer) {
  const { order, receipt, date } = s
  return stack(offer.details && h('p', null, offer.details), offer.at && strong(date(offer.at)),
    details('Текущий заказ', receipt(order.lines, order.total, 'Товары'), totals(s)),
    offer.lines && receipt(offer.lines, offer.total, 'Новый состав'),
    totals(s, offer.total ?? order.total, offer.fee))
}

function proposed(s) {
  const { d, save, order } = s
  if (d.reduction) {
    const body = () => comparison(s, d.reduction)
    const hint = d.fee !== d.reduction.fee ? 'Тариф меняется. Покупателю поступит предложение с новой суммой.' :
      'После одобрения лишний резерв освободится. Проверьте сборку заново.'
    return card(title('Покупатель уменьшил количество'), body(), note(hint),
      row(...[true, false].map(approve => {
        const text = approve ? 'Одобрить изменение' : 'Отклонить'
        return btn(text, () => s.run(() => save({ action: 'reviewReduction', approve }, text,
          stack(body(), approve ? hint : 'Состав и резерв останутся прежними.'))), approve ? 'primary' : '')
      })))
  }
  if (!d.offer || !['new', 'agreed'].includes(order.status)) return null
  return card(title(d.offer.expired ? 'Предложение истекло' : 'Ждём решения покупателя'),
    note('Срок ответа ' + s.date(d.offer.until)), comparison(s, d.offer),
    note('Бронь прежняя. Новое предложение заменит предыдущее.'))
}

function amend(s) {
  const holder = stack()
  const start = btn('Предложить другой состав', () => s.run(async () => {
    const { items } = await s.call('goods.list', { ids: s.order.lines.map(l => l.variantId) })
    if (!s.active() || !holder.isConnected) return
    holder.replaceChildren(s.amendments(() => {
      holder.replaceChildren(start)
      start.focus()
    }, ({ draft, ...input }) => {
      const proposal = { ...draft, details: input.reason, fee: tariff(s.method, draft.total) }
      return s.save(input, 'Предложить покупателю', stack(comparison(s, proposal),
        note('Резерв изменится только после согласия покупателя.')), proposal)
    }, items))
    holder.querySelector('input')?.focus()
  }))
  holder.append(start)
  return holder
}

function balance(s, partial) {
  const { order, d, ui } = s
  const status = h('div', { class: 'dq-totals', 'aria-live': 'polite' })
  const save = submit(partial ? 'Подтвердить частичное получение' : 'Сохранить сборку')
  const inputs = order.lines.map(line => {
    const input = h('input', { type: 'number', inputmode: 'numeric', min: 0, max: line.qty,
      value: partial ? 0 : packedQty(d, line), required: true, oninput: update })
    const rest = h('small')
    const all = btn('Все', () => { input.value = line.qty; update() }, '',
      { 'aria-label': 'Все · ' + line.title })
    const item = h('div', { class: 'dq-checkline' }, h('div', { class: 'dq-item' }, s.art.image(line.variantId),
      h('div', null, strong(line.title), note([variantCode(line.variantId), ' · ', ui.money(line.price), ' × ', line.qty]))),
      row(field((partial ? 'Получено' : 'Собрано') + ' из ' + line.qty, input), all), rest)
    return { line, input, item, rest }
  })
  function update() {
    const lines = [], back = []
    for (const { line, input, item, rest } of inputs) {
      const qty = input.valueAsNumber, valid = input.validity.valid
      const remaining = line.qty - qty
      item.classList.toggle('dq-short', !valid || remaining > 0)
      rest.textContent = !valid ? 'Проверьте количество' : !remaining ? 'Полностью' :
        (partial ? 'Обратно ' : 'Не хватает ') + remaining + ' шт.'
      lines.push({ ...line, qty })
      if (remaining) back.push({ ...line, qty: remaining })
    }
    const valid = inputs.every(({ input }) => input.validity.valid)
    save.disabled = !valid || partial && (!units(lines) || !back.length)
    status.replaceChildren(valid ? split((partial ? 'Получено ' : 'Собрано ') + units(lines) + ' из ' + units(order.lines),
      strong(ui.money(amount(lines)))) : alert('Проверьте количество по каждой позиции.'))
    if (valid && back.length) status.append(split((partial ? 'Вернётся ' : 'Осталось ') + units(back) + ' шт.',
      ui.money(amount(back))))
    return { lines, back }
  }
  update()
  return form(s, () => {
    const { lines, back } = update()
    if (save.disabled) return
    const payload = lines.map(({ variantId, qty }) => ({ variantId, qty }))
    if (!partial) return s.save({ action: 'pack', lines: payload })
    return s.save({ action: 'partial', lines: payload, consent: true }, 'Подтвердить частичное получение',
      stack(s.receipt(lines.filter(l => l.qty), amount(lines), 'Продано'), totals(s, amount(lines)),
        s.receipt(back, amount(back), 'Обратно'),
        note('Проверьте расчёт за полученное. Остальное останется в пути до возврата и осмотра.')))
  }, inputs.map(v => v.item), status, save)
}

function registration(s) {
  const { method, d } = s
  const track = h('input', { value: d.tracking || '', required: shipping(method), maxlength: 80,
    pattern: '[A-Za-z0-9_\\-]+', autocapitalize: 'off', spellcheck: 'false', autocomplete: 'off' })
  return form(s, () => s.save({ action: 'register', tracking: track.value.trim() }, 'Сохранить отправление',
    stack(strong(method.name), track.value, note('Товар останется в резерве до фактической передачи.'))),
  field(shipping(method) ? 'Трек-номер' : 'Трек-номер, если есть', track, 'Латиница, цифры, дефис или подчёркивание.'),
  submit('Сохранить отправление'))
}

function complete(s) {
  const { order, method } = s
  const code = method.code && h('input', { required: true, inputmode: 'numeric', autocomplete: 'off',
    pattern: '[0-9]{6}', minlength: 6, maxlength: 6 })
  return form(s, async () => {
    const input = { action: 'complete', consent: true }
    if (code) input.code = code.value
    await s.save(input, 'Подтвердить продажу', stack(s.receipt(order.lines, order.total, 'Товары'),
      totals(s), s.label(order.status === 'transit' ? 'transitHint' : 'completeHint')))
  }, code && field('Код выдачи', code, 'Шесть цифр из заказа покупателя'),
  submit(order.status === 'transit' ? 'Получено полностью' : 'Выдать заказ'))
}

function packing(s) {
  const { d, method, order, act } = s
  if (d.stage === 'ready') return stack(
    !order.overdue && complete(s),
    act('Покупатель не пришёл', { action: 'event', stage: 'noShow' },
      'Старый код выдачи перестанет действовать. Для переноса предложите покупателю другое время.'))
  const done = packed(order), registered = d.stage === 'registered'
  const showChecklist = !registered && (order.lines.length > 1 || d.packed)
  return stack(
    showChecklist && (done ? details('Собрано полностью · проверить', balance(s, false)) : balance(s, false)),
    done && personal(method) && act('Готово к выдаче', { action: 'ready' },
      stack(s.receipt(order.lines, order.total, 'Товары'), note('Покупатель увидит готовность и срок выдачи.')), 'primary'),
    done && !personal(method) && [
      !registered && (shipping(method) || method.kind === 'courier') ? registration(s) :
        details(registered ? 'Исправить трек' : 'Зарегистрировать отправление', registration(s)),
      (registered || !(shipping(method) || method.kind === 'courier')) &&
        act(method.kind === 'own' ? 'Выехал с заказом' : 'Передано в доставку', { action: 'dispatch' },
          stack(s.receipt(order.lines, order.total, 'Товары'), d.tracking && strong(d.tracking),
            note('Подтвердите фактическую передачу. ' + s.label('dispatchHint'))), 'primary'),
      method.kind === 'chat' && complete(s)
    ])
}

function transit(s) {
  const { d, method, order } = s
  const events = ['arrival', 'delayed', 'lost', 'damaged', 'transit'].filter(key => key !== d.stage)
  const control = select([['', 'Выберите событие'], ...events.map(key => [key, stages[key]])], '')
  control.required = true
  const canUndo = d.stage === 'transit' && !d.events.slice(d.events.findLastIndex(e => e.stage === 'registered') + 1)
    .some(e => ['arrival', 'delayed', 'lost', 'damaged'].includes(e.stage))
  const why = reason()
  return stack(form(s, () => s.save({ action: 'event', stage: control.value }, 'Записать событие',
    stack(strong(stages[control.value]), 'Покупатель увидит статус, источник и время.')),
  field('Статус по данным службы', control), submit('Записать событие')),
  details('Подтвердить получение', complete(s),
    method.partial && shipping(method) && units(order.lines) > 1 && details('Частичное получение', balance(s, true))),
  canUndo && details('Исправить ошибочную передачу', form(s, () => {
    why.value = why.value.trim()
    if (!why.reportValidity()) return
    return s.save({ action: 'undoDispatch', reason: why.value, present: true }, 'Исправить передачу',
      stack(why.value, 'Товар вернётся в резерв на складе. Если посылка у службы, оформите возврат.'))
  }, field('Причина исправления', why), consent('Весь заказ физически на складе, служба его не получила'),
  submit('Исправить передачу'))))
}

function cancel(s) {
  const why = reason()
  const recall = s.order.status === 'transit'
  const text = recall ? 'Оформить возврат из доставки' : s.label('cancel')
  return details(text, form(s, () => {
    why.value = why.value.trim()
    if (!why.reportValidity()) return
    return s.save({ action: 'cancel', reason: why.value }, text,
      stack(why.value, s.label(recall ? 'recallHint' : 'cancelHint')))
  }, recall && note('Сначала обратитесь в службу самостоятельно. Здесь фиксируется только статус заказа.'),
  field('Причина для покупателя', why), h('button', { type: 'submit', class: 'danger' },
    recall ? 'Отметить обратную перевозку' : s.label('saveCancel'))))
}

function inspection(s) {
  return s.ui.can('stock') ? h('a', { class: 'dq-reach', href: '#/inspection' }, 'Перейти к осмотру') :
    note('Попросите сотрудника с доступом к складу провести осмотр.')
}

function claim(s) {
  const { d, order, ui, act } = s
  const c = d.claim
  const identity = item => {
    const line = order.lines.find(l => l.variantId === item.variantId)
    return (line?.title || item.variantId) + ' × ' + item.qty + ' шт.'
  }
  const why = reason()
  return card(split(title('Возврат после получения'), badge(claims[c.stage])),
    strong(identity(c)), note(s.date(c.updatedAt || c.at)), c.outcome && h('p', null, c.outcome),
    !s.other && c.stage === 'requested' && [
      note('Проверьте причину в реквизитах получателя.'),
      act('Одобрить возврат', { action: 'claim', stage: 'approved' },
        stack(identity(c), note('Остаток не изменится до физического приёма.')), 'primary'),
      details('Отклонить обращение', form(s, () => {
        why.value = why.value.trim()
        if (why.reportValidity()) return s.save({ action: 'claim', stage: 'rejected', reason: why.value },
          'Отклонить обращение', stack(identity(c), why.value))
      }, field('Причина для покупателя', why), submit('Отклонить обращение')))
    ],
    !s.other && c.stage === 'approved' && ui.can('sell') &&
      act('Принять на осмотр', { action: 'claim', stage: 'received' },
        stack(identity(c), 'Подтвердите физический приём. До осмотра товар останется в изоляции.'), 'primary'),
    c.returnId && note('Приём · ' + c.returnId),
    c.stage === 'received' && !c.decision && [inspection(s), note('После осмотра обновите заказ для подтверждения расчёта.')],
    c.decision && note(c.decision === 'release' ? 'Осмотр завершён. Товар возвращён в продажу.' : 'Осмотр завершён. Товар списан.'),
    !s.other && c.stage === 'received' && c.decision && ui.can('sell') &&
      act('Подтвердить расчёт', { action: 'claim', stage: 'settled', consent: true },
        stack(identity(c), 'Подтвердите, что уже рассчитались с покупателем. Деньги через кабинет не переводятся.'), 'primary'),
    d.previousClaims?.length > 0 && details('Прошлые обращения', d.previousClaims.map(item =>
      split(identity(item), note(claims[item.stage] + ' · ' + s.date(item.updatedAt || item.at))))))
}

function operation(s) {
  const { d, order, method, act, receipt } = s
  if (order.status === 'sold') return d.claim ? claim(s) : null
  if (['cancelled', 'expired'].includes(order.status)) return null
  if (s.other) return alert('Заявкой занимается другой сотрудник · ' + d.assignee)
  if (d.cancelRequest || d.addressReview) return null
  if (order.status === 'returning') return card(title('Обратная перевозка'),
    note('Заказ остаётся в пути до фактического приёма на склад.'),
    act('Принять возврат', { action: 'receiveBack' }, stack(receipt(order.lines, order.total, 'Вернулось'),
      s.label('receiveBackHint')), 'primary'))
  if (order.status === 'transit') return card(title('Отправление'), transit(s), cancel(s))
  if (order.status === 'new' && order.overdue) return alert(s.label('checkExpiry'))
  const quoteNeeded = d.fee == null || d.requote || d.offer?.expired ||
    ['meet', 'chat'].includes(method.kind) && !d.agreement
  const active = !d.offer && !d.reduction && !quoteNeeded
  const showQuote = !d.reduction && (quoteNeeded && (!d.offer || d.offer.expired) || d.declined)
  return stack(proposed(s), card(title(order.status === 'new' ? 'Согласование' : stages[d.stage]),
    d.declined && alert('Покупатель отклонил предложение. Действуют предыдущие условия.'),
    active && (order.status === 'new' ? agreement(s) : packing(s)),
    !d.reduction && (showQuote ? quotation(s) : details('Предложить цену или время', quotation(s))),
    !d.reduction && !d.rescheduleUntil && amend(s), cancel(s)))
}

function contents(s) {
  const { order, d, receipt } = s
  const returning = order.status === 'returning'
  const taken = d.split?.taken || order.lines
  return card(title(returning ? 'В обратном пути' : s.label('items')),
    receipt(order.lines, order.total, returning ? 'Возвращается' : 'Товары', true),
    !returning && totals(s),
    d.split && (returning ? details('Уже получено', receipt(taken, amount(taken), 'Продано')) :
      details('Не выкуплено', receipt(d.split.back, amount(d.split.back), 'На осмотр'))),
    d.receipts?.length > 0 && details('Получено и возвращено', d.receipts.map(line =>
      split(taken.find(l => l.variantId === line.variantId)?.title || line.variantId,
        'Получено ' + line.qty + ' · Возвращено ' + line.returned))),
    order.saleId && note(s.label('sale') + ' · ' + order.saleId),
    d.stage === 'returned' && inspection(s))
}

export function dispatchCard(ctx, order, parts) {
  const { root, ui, run, call, write, active, confirm, label, notify } = ctx
  const d = order.delivery
  const date = value => day(value, ui.config.timezone)
  const other = !!d.assignee && d.assignee !== ui.actor.id
  const heading = h('h1', { tabindex: -1 }, label('card'), ' № ', order.number)
  const s = { ...ctx, ...parts, order, d, method: d.method, date, other, save, reload, act }
  async function reload(warning) {
    const fresh = await call('order.get', { id: order.id })
    if (active() && heading.isConnected) parts.render(fresh.order, warning)
  }
  async function save(input, text, body, proposal) {
    if (text && !await confirm(text, stack(strong('№ ' + order.number + ' · ' + d.method.name), body), text,
      input.action === 'cancel' || input.stage === 'rejected')) return
    if (!active() || !heading.isConnected) return
    try {
      const result = await write('order.change', { id: order.id, version: order.version, ...input })
      if (!active()) return
      if (result.order?.contact) parts.render(result.order)
      else await reload()
      notify(label('saved'))
    } catch (err) {
      if (!active()) return
      if (!['CONFLICT', 'INVALID_STATE', 'OFFER_CHANGED', 'OUT_OF_STOCK'].includes(err.code)) throw err
      const message = input.code && err.code === 'INVALID_STATE' ? 'Проверьте одноразовый код и срок выдачи.' :
        label(['OFFER_CHANGED', 'OUT_OF_STOCK'].includes(err.code) ? 'offer' : 'conflict')
      await reload(stack(alert(message), proposal && details('Ваш вариант', comparison(s, proposal)),
        input.action === 'note' && input.note && details('Ваша несохранённая заметка', input.note)))
    }
  }
  function act(text, input, body, kind) {
    return btn(text, () => run(() => save(input, body && text, body)), kind)
  }
  const data = recipient(s)
  const urgent = d.addressReview || d.cancelRequest || d.claim?.stage === 'requested'
  const brief = h('div', { class: 'dq-brief' }, strong(d.method.name), parts.deadline?.cloneNode(true),
    d.assignee && note('В работе · ' + (other ? d.assignee : 'вы')))
  root.replaceChildren(h('div', { class: 'dq-work d-stack' },
    split(btn(label('back'), () => ctx.go('orders'), 'quiet'), btn(label('refresh'), () => run(() => reload()))),
    split(heading, badge(label('status.' + order.status))), brief, parts.warning,
    issue(d.stage) && alert(stages[d.stage] + '. Назначьте ответственного и запишите, что нужно сделать.'),
    h('div', { class: 'dq-columns' },
      h('div', { class: 'd-stack dq-side' }, urgent && data, operation(s), contents(s)),
      h('div', { class: 'd-stack dq-side' }, deliveryInfo(s), team(s), parts.contact, !urgent && data))))
  heading.focus()
}
