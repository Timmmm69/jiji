import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { createShop } from './core/index.mjs'
import { ensurePrivate, readMode } from './core/install.mjs'
import { checkPassword } from './core/auth.mjs'
import { dictionary } from './core/config.mjs'
import { digest, transaction } from './core/db.mjs'
import { actions } from './goods/catalog.mjs'

// Only this entry point has access to the private workbook and the cover directory.
// The fingerprint binds the order of the cover assignments to the verified delivery.
const delivery = '1426a4b2079f861c5c2caeabe6dcab884b66ae62e4fed63a51c58623178bb4c5'
const coverOrder = ['6','7','4','5','3','1','2']
const png = Buffer.from('89504e470d0a1a0a','hex')

function loadCovers(dir) {
  const base = realpathSync(dir)
  const images = new Map()
  for (const id of coverOrder) {
    const path = realpathSync(join(base,id+'.png'))
    if (dirname(path)!==base || statSync(path).size>8*1024*1024) throw Error('Проверьте каталог обложек.')
    const data = readFileSync(path)
    if (!data.subarray(0,png.length).equals(png)) throw Error('Для обложек нужен PNG.')
    images.set('/local-covers/'+id+'.png',data)
  }
  return images
}

function localRegistry() {
  const registry = dictionary()
  const unused = new Set([
    'mini','bot','inbox','taskDelivery','attempts','enabled','disabled','sent','skipped',
    'claimed','sending','blocked','retryDelivery','retryable','pending','failed','indeterminate',
    'deliveryExpired','deliveryChanged','retryWarning','queued'
  ].map(name=>'desk.'+name))
  const copy = {
    'store.searchHint':'Серия, вкус или сопротивление',
    'store.checkout':'Отправить тестовую заявку',
    'store.received':'Тестовая заявка принята',
    'store.agreed':'Выдача согласована',
    'store.sold':'Выдано',
    'store.overdue':'Срок прошёл. Обновите статус заявки.',
    'store.cartNotice':'Тестовая заявка создаст бронь только на этом компьютере.',
    'store.contactInfo':'Используйте вымышленное имя.',
    'store.deleteInfo':'Новые совпадения по этому запросу больше не появятся.',
    'desk.order.completeHint':'Подтвердите тестовую выдачу. Бронь закроется, товар спишется со склада.',
    'desk.order.transitHint':'Подтвердите тестовую выдачу. Повторного списания со склада не будет.',
    'desk.sellHint':'После подтверждения тестовой выдачи остаток уменьшится на указанное количество.',
    'desk.publishHint':'После публикации изменения появятся при следующей загрузке магазина.'
  }
  for (const [key,def] of Object.entries(registry)) {
    const surfaces = def.surfaces.filter(name=>name==='web'||name==='desk')
    if (!surfaces.length || unused.has(key) ||
        /^(telegram\.|goods\.channel\b|store\.notif|desk\.(cloud|currency|event\.(channel|telegram)\.))/.test(key)) {
      delete registry[key]
    } else registry[key] = {...def,surfaces,text:copy[key]??def.text}
  }
  return registry
}

function verify({rows,totals}) {
  const liquids = rows.filter(r=>r.categoryId==='liquid')
  const cartridges = rows.filter(r=>r.categoryId==='cartridge')
  const fingerprint = digest(JSON.stringify(rows.map(r=>[r.title,r.unit,r.docQty,r.unitCost])))
  if (fingerprint!==delivery || totals.rowCount!==17 || totals.docQty!==28 || totals.stockQty!==37 ||
      totals.amount!==10200_00 || rows.some(r=>r.section!=='fresh') ||
      liquids.length!==13 || new Set(liquids.map(r=>r.product.title)).size!==7 ||
      new Set(liquids.map(r=>r.product.label)).size!==13 || liquids.reduce((n,r)=>n+r.stockQty,0)!==22 ||
      cartridges.length!==2 || cartridges.some(r=>r.factor!==4) ||
      !cartridges.some(r=>r.product.attrs.resistance==='0,4' && r.stockQty===8) ||
      !cartridges.some(r=>r.product.attrs.resistance==='0,6' && r.stockQty===4)) {
    throw Error('Состав начальной поставки не совпадает с проверенной накладной.')
  }
}

const capital = text=>text.charAt(0).toUpperCase()+text.slice(1).toLowerCase()
function presentation(product) {
  const {id,version,categoryId,attrs} = product
  const edit = {id,version}
  if (product.description) edit.description = capital(product.description)
  if (categoryId==='device' || categoryId==='plate') {
    edit.label = product.label.split(' ').map(capital).join(' ')
    edit.attrs = {...attrs,[categoryId==='plate'?'flavor':'color']:edit.label}
  }
  const pair = /^(\p{L}+) и (\p{L}+) на (.+)$/u.exec(product.title)
  if (pair) {
    edit.brand = pair[1]+' и '+capital(pair[2])
    edit.title = edit.brand+' на '+pair[3].split(' ').map(capital).join(' ')
  }
  return edit
}

// Use the same validated actions as the desk, with one outer BEGIN IMMEDIATE
// for the receipt, ledger, variants, retail prices, publications and seed flag.
function initialize(shop,invoice) {
  const {db} = shop
  if (!db.prepare('UPDATE core_install SET seeded=1 WHERE seeded=0').run().changes) return
  const c = shop.context({id:'owner',role:'owner',channel:'desk'},'local-initial')
  function run(name,input) {
    const action = actions[name]
    c.require(action.access)
    return action.run(c,input)
  }
  if (statSync(invoice).size>4*1024*1024) throw Error('Слишком большой файл накладной.')
  const draft = run('receipt.preview',{sourceId:'Начальная поставка',number:'Без номера',date:'2026-01-01',
    fileBase64:readFileSync(invoice,'base64')})
  verify(draft)
  const {variantIds} = run('receipt.accept',{draftId:draft.draftId,version:draft.version,
    totals:draft.totals,rows:draft.rows.map(({row})=>({row,confirmed:true}))})
  if (new Set(variantIds).size!==17) throw Error('Проверьте варианты начальной поставки.')

  // Independent demonstration prices per unit, in hundredths. No markup on cost.
  const retail = {liquid:390_00,cartridge:290_00,plate:350_00,device:3290_00}
  const covered = new Set()
  for (const id of variantIds) {
    const item = c.s.goods.get(c,id)
    const edit = presentation(item)
    if (item.categoryId==='liquid' && !covered.has(item.seriesId)) {
      edit.seriesCover = coverOrder[covered.size]
      covered.add(item.seriesId)
    }
    const product = edit.seriesCover || edit.title || edit.label || edit.description ?
      run('goods.save',{product:edit}).product : item
    const price = retail[item.categoryId]
    const priced = run('goods.price',{id,version:product.version,price}).product
    run('goods.publish',{id,version:priced.version,published:true})
  }
  if (covered.size!==7) throw Error('Проверьте соответствие линеек и обложек.')
}

export function openLocal({dir,invoice,ownerPassword,covers}) {
  if (![dir,invoice,covers].every(path=>typeof path==='string' && isAbsolute(path)))
    throw Error('Нужны абсолютные пути к данным, накладной и обложкам.')
  if (!checkPassword(ownerPassword)) throw Error('Проверьте пароль владельца.')
  ensurePrivate(dir)
  const file = join(dir,'shop.sqlite')
  if (existsSync(file) && readMode(file)!=='local') throw Error('Нужна отдельная локальная установка.')
  const images = loadCovers(covers)
  const shop = createShop({file,mode:'local',ownerPassword,localRegistry:localRegistry()})
  try {
    transaction(shop.db,true,()=>initialize(shop,invoice))
    shop.covers = images
    return shop
  } catch (error) {
    shop.close()
    throw error
  }
}
