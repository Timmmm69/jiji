const paper = [
  'Лён','Роща','Отлив','Клевер','Мел','Озеро','Речной песок','Вереск','Плато','Полдень',
  'Липа','Ольха','Иней','Залив','Тёплый ветер','Кора','Облака','Полынь','Янтарь','Туман',
  'Папоротник','Поляна','Кромка леса','Дюна','Терраса','Черёмуха','Горизонт','Сосна','Прилив',
  'Хлопок','Тихая гавань','Сумерки','Можжевельник','Листопад','Песчаник','Север','Ясень',
  'Заросли мяты','Ива','Раннее утро на берегу залива'
]
const tools = [
  'Штрих','Точка','Линия','Ритм','Контур','Перо','Искра','Волна',
  'Графит','Дождь','Луч','След','Дуга','Исток','Акцент','Эскиз'
]
const shades = ['Зелёный','Графитовый','Песочный','Синий','Терракотовый','Молочный','Мятный','Бордовый']
const paperStyles = [
  'Хлопковая обложка, кремовые листы в точку и закладка из тесьмы.',
  'Чистые страницы для набросков. Мягкая обложка с рельефом и скруглённые углы.',
  'Тетрадь в клетку с плотной бумагой и открытым корешком.',
  'Блокнот в линейку с карманом для записок на последнем развороте.',
  'Недатированный ежедневник. Неделя на развороте и место для заметок.'
]
const toolStyles = [
  'Гелевая ручка с матовым корпусом. Плавная подача чернил.',
  'Линер для чертежей и быстрых зарисовок. Колпачок с зажимом.',
  'Ручка со сменным стержнем и мягкой зоной захвата.',
  'Капиллярная ручка для тонких линий и подписей на полях.'
]

export function seed(c) {
  if (c.mode!=='demo') c.fail('FORBIDDEN')
  if (!c.db.prepare("INSERT OR IGNORE INTO goods_seed VALUES('paper-v1')").run().changes) return
  const series = c.db.prepare('INSERT INTO goods_series VALUES(?,?,?,?,?,?)')
  const variant = c.db.prepare('INSERT INTO goods_variants (id,seriesId,label,description,attrs,price,published,createdAt,appeared) VALUES (?,?,?,?,?,?,1,?,1)')
  const receiptId = c.id()
  let row = 0
  for (const [i,title] of [...paper,...tools].entries()) {
    const seriesId = c.id()
    const book = i<paper.length
    series.run(seriesId,title,'Лист',book?'paper':'tools','safe',null)
    for (let j=0;j<(i%5===0?4:3);j++) {
      const color = shades[(i+j*3)%shades.length]
      const attrs = book ? {format:['A5','A6','A4','B5'][j],color} : {size:['0,5','0,7','0,3','1,0'][j],color}
      const label = (book ? attrs.format : attrs.size+' мм')+' · '+color
      const price = book ? [49000,32000,69000,58000][j]+i%7*3500 : 9500+i%6*2500+j*1000
      const id = c.id()
      variant.run(id,seriesId,label,book?paperStyles[i%5]:toolStyles[i%4],JSON.stringify(attrs),price,c.now)
      const qty = [9,1,0,6,4,2,12,3,7,0,5][row++%11]
      if (qty) c.s.trade.receive(c,{receiptId,row,variantId:id,qty,amount:qty*Math.floor(price/2)})
    }
  }
  c.audit('goods.seed',receiptId,{variants:row})
}
