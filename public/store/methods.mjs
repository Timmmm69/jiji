// The same method definitions drive the editor, checkout and server-side validation.
export const templates = [
  ['meet', 'Встреча по договорённости', 'meet'],
  ['own', 'Привезу сам', 'own'],
  ['yandex', 'Яндекс Доставка', 'courier'],
  ['cdek', 'СДЭК · пункт выдачи', 'point'],
  ['cdek-door', 'СДЭК · до двери', 'door'],
  ['post', 'Почта России · отделение', 'post'],
  ['post-door', 'Почта России · до двери', 'door'],
  ['pickup', 'Самовывоз', 'pickup'],
  ['chat', 'Согласуем с продавцом', 'chat'],
  ['custom', 'Свой способ', 'courier']
]
export const kinds = { pickup:'Самовывоз', meet:'Встреча', own:'Доставлю сам', courier:'Курьер',
  point:'Пункт выдачи службы', door:'Служба до двери', post:'Отделение почты', chat:'По договорённости' }
export const labels = {contact:'Как с вами связаться',city:'Город',name:'ФИО получателя', phone:'Телефон',
  address:'Улица, дом и квартира', point:'Адрес пункта выдачи', pointCode:'Код пункта', postcode:'Индекс отделения',
  area:'Район или станция', window:'Удобное время', instruction:'Инструкция для курьера', comment:'Комментарий продавцу'}
export const optional = ['instruction','comment','pointCode']
export const personal = m => ['meet','pickup'].includes(m.kind)
export const shipping = m => ['door','point','post'].includes(m.kind)
export function preset(key, id) {
  const [,name,kind]=templates.find(t=>t[0]===key)
  const direct=['meet','pickup'].includes(kind)
  return { id, name, kind, carrier:key.split('-')[0], enabled:false, cities:[], categories:[], min:0,
    fee:direct?0:null, freeFrom:0, payer:'seller', eta:'', terms:'', address:'', hours:'',
    code:direct, partial:false, appointment:false, quoteHours:4, holdHours:24 }
}
export function fields(m) {
  const keys={
    pickup:['contact',...(m.appointment?['window']:[])], meet:['contact','area','window'], chat:['contact'],
    own:['phone','address','window','instruction'], courier:['name','phone','address','window','instruction'],
    point:['name','phone','point','pointCode'], door:['name','phone','address','instruction'],
    post:['name','phone','postcode','point']
  }[m.kind]
  return [...(m.cities.length||(!personal(m)&&m.kind!=='chat')?['city']:[]), ...keys, 'comment']
}
export function validField(k,value) {
  if (!Object.hasOwn(labels,k)||typeof value!=='string'||value.length>(k==='phone'?32:300)||
      /[\x00-\x1f\x7f-\x9f<>\p{Cf}]/u.test(value)) return false
  if (!value.trim()) return optional.includes(k)
  if (k==='phone') {
    const digits=value.replace(/\D/g,'')
    return digits.length>=10&&digits.length<=15&&/^\+?[\d -]*(?:\(\d+\)[\d -]*)?$/.test(value)
  }
  if (k==='postcode') return /^\d{6}$/.test(value)
  if (k==='name') return /^\p{L}[\p{L}\p{M} ’'.-]+$/u.test(value.trim())&&/\p{L}.*\p{L}/u.test(value)
  return true
}
export const cityKey = v => v.normalize('NFKC').trim().toLowerCase().replaceAll('ё','е').replace(/\s+/g,' ')
export function accepts(m,city,total,categories) {
  return m.enabled && total>=m.min && (!m.cities.length||typeof city==='string'&&m.cities.some(v=>cityKey(v)===cityKey(city))) &&
    (!m.categories.length||categories.every(v=>m.categories.includes(v)))
}
export const tariff = (m,total) => m.freeFrom && total>=m.freeFrom ? 0 : m.fee
export const stages = {created:'Заявка отправлена',packing:'В сборке',ready:'Можно забирать',registered:'Отправление оформлено',
  transit:'В пути',arrival:'Ожидает выдачи',delayed:'Задержка',damaged:'Повреждение',lost:'Поиск отправления',
  returning:'Возвращается продавцу',cancelled:'Отменено',returned:'Возврат принят на осмотр',sold:'Получено',
  partial:'Часть получена, остальное возвращается',noShow:'Встреча не состоялась',expired:'Срок истёк'}
