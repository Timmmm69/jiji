// One registry for markup, controls, accessible names and announcements.
export const texts = {
  'store.zeroOther': { text:'Без уточнения категории', group:'Спрос', surfaces:['desk'] }
}
function group(group, entries) {
  for (const [key, text] of Object.entries(entries)) {
    const required = [...new Set(Array.from(text.matchAll(/\{(\w+)\}/g), m => m[1]))]
    texts['store.' + key] = { text, group, surfaces: ['web', 'mini'], required, optional: [] }
  }
}

group('Витрина', {
  catalog:'Каталог', saved:'Сохранённое', cart:'Корзина', orders:'Заявки', demo:'Демо',
  nav:'Разделы магазина', help:'Помощь', menu:'Меню', back:'Назад', close:'Закрыть',
  returnCatalog:'В каталог', keepShopping:'Продолжить выбор', loading:'Загружаем…', retry:'Повторить',
  remove:'Удалить', change:'Изменить', cancel:'Отмена', ok:'Готово', choose:'Выбрать',
  collapse:'Свернуть', expand:'Раскрыть всё', confirm:'Подтвердить', copied:'Скопировано',
  manualCopy:'Выделите текст и скопируйте его вручную.', copy:'Скопировать',
  unknown:'Не удалось выполнить действие. Попробуйте ещё раз.',
  stale:'Наличие не подтверждено. Проверьте подключение и обновите данные.',
  unavailable:'Этот вариант больше недоступен.', expiredSession:'Сессия изменилась. Обновите страницу.',
  refreshing:'Проверяем наличие…', localOnly:'Данные останутся только до закрытия этой страницы.',
  activeOrders:'Активных заявок — {count}', orderNumber:'Заявка № {number}',
  menuHelp:'Помощь и правила', shopContact:'Связь с магазином', noContact:'Контакт магазина пока не указан.',
  recovery:'Доступ к заявкам', recoveryInfo:'Чтобы открыть свои заявки и сохранённое в другом браузере, получите одноразовый код. Храните его в безопасном месте и никому не передавайте.',
  issueCode:'Получить код', recoveryToken:'Одноразовый код', restore:'Восстановить доступ',
  restoreInfo:'Введите код из прежнего браузера. Доступ в нём закроется. Текущая корзина и заявки этого браузера не перенесутся.',
  restoreConfirm:'Сменить сессию и восстановить доступ', tokenRequired:'Введите одноразовый код.',
  tokenWarning:'Код виден только сейчас. Следующий код заменит этот.',
  privacy:'Конфиденциальность', info:'О магазине', emptyHelp:'Магазин ещё не добавил ответы.',
  orderCount:'Товаров в корзине — {count}'
})
group('Поиск и фильтры', {
  search:'Поиск', searchHint:'Название, цвет или формат', clearSearch:'Очистить поиск', showSearch:'Найти',
  suggestions:'Подходящие серии', searchInstead:'Возможно, вы искали «{query}»?', all:'Все', categories:'Категории',
  nextCategory:'Следующие категории', filters:'Фильтры', brand:'Бренд', anyBrand:'Любой бренд',
  onlyStock:'Только в наличии', price:'Цена за штуку', min:'От', max:'До', sort:'Сортировка',
  relevance:'По совпадению', asc:'Сначала дешевле', desc:'Сначала дороже', title:'По названию',
  invalidPrice:'Введите сумму с точностью до сотых.', invalidRange:'Верхняя граница ниже нижней.',
  apply:'Показать', applyCount:'Показать · {count}', reset:'Сбросить', resetAll:'Сбросить всё',
  clearFilter:'Снять условие «{label}»', removedFields:'Несовместимые условия сняты.',
  seriesCount:'Серий — {count}', more:'Показать ещё', progress:'{loaded} из {total}',
  zero:'По вашему запросу ничего нет', zeroInfo:'Попробуйте убрать одно из условий или изменить запрос.',
  emptyCatalog:'В каталоге пока нет товаров', filterValues:'Найти значение', priceFrom:'От {price}', priceTo:'До {price}',
  includeZero:'Включая закончившиеся', searchTerm:'Поиск по названию', stock:'Наличие'
})
group('Карточка товара', {
  last:'Осталась 1 шт.', available:'В наличии · {count} шт.', soldOut:'Нет в наличии',
  variants:'Варианты', variantSearch:'Поиск по вариантам', allVariants:'Все варианты · {count}',
  variantCount:'Вариантов в серии · {count}', previousCategory:'Предыдущие категории',
  selected:'Выбрано', characteristics:'Характеристики', aboutProduct:'О серии',
  add:'В корзину', added:'Добавлено в корзину', inCart:'Уже в корзине · {qty} шт.',
  goCart:'Перейти в корзину', quantity:'Количество', minus:'Уменьшить количество', plus:'Увеличить количество',
  invalidQty:'Введите целое число от 1 до {max}.', limit:'В корзине может быть до 50 разных вариантов.',
  alternatives:'Похожие варианты', budget:'Бюджет за штуку', alternativesWhy:'Те же характеристики, другая серия.',
  sameFormat:'Тот же формат, другой цвет или серия.', sameSize:'Тот же размер, другой цвет или серия.',
  noAlternatives:'Подходящих замен в этом бюджете пока нет.', checkCart:'Сначала проверьте изменения в корзине.'
})
group('Корзина', {
  cartEmpty:'Корзина пока пуста', cartInfo:'Добавьте нужный вариант из каталога.',
  cartNotice:'Товары остаются свободными до отправки заявки. Оплата при передаче.',
  total:'Итого', units:'{qty} шт.', line:'{qty} × {price}', checkout:'Отправить заявку',
  contact:'Как с вами связаться', contactHint:'Телефон или имя в мессенджере',
  contactInfo:'Контакт нужен продавцу, чтобы согласовать передачу.', invalidContact:'Укажите контакт для связи.',
  terms:'Условия бронирования', acceptTerms:'Принимаю условия бронирования и обработки данных',
  consentRequired:'Подтвердите согласие с условиями.', termsChanged:'Условия обновились. Прочитайте их и подтвердите ещё раз.',
  changed:'Предложение изменилось', was:'Было · {qty} × {price}', now:'Сейчас · {price} за штуку', newQty:'Доступно только {qty} шт.',
  agreeChange:'Принять изменения', removeUnavailable:'Удалите недоступные позиции, чтобы продолжить.',
  submitting:'Отправляем…', ambiguous:'Ответ не получен. Проверьте результат той же заявки, чтобы не создать вторую.',
  resume:'Проверить заявку', backToCart:'Вернуться в корзину',
  notReceived:'Заявка пока не найдена. При возврате в корзину мы остановим эту попытку и сохраним товары.',
  otherCart:'В другой вкладке корзина изменилась. Обновите её перед отправкой.',
  invalidTotal:'Сумма слишком велика. Уменьшите количество товаров.',
  removeLine:'Удалить из корзины · {title}',
  refreshCart:'Обновить корзину', failedSave:'Не удалось сохранить корзину в браузере.',
  retryPending:'Сначала проверьте предыдущую заявку в корзине.', removed:'Позиция удалена.', undo:'Вернуть'
})
group('Заявки', {
  noOrders:'Здесь появятся ваши заявки', noOrdersHint:'Выберите товар и отправьте заявку из корзины.',
  new:'На проверке', agreed:'Согласовано', transit:'В пути', sold:'Завершена', expired:'Срок истёк',
  returning:'Возвращается в магазин', cancelled:'Отменена', active:'В работе', history:'История',
  received:'Заявка принята', cancelledOk:'Заявка отменена', reservedUntil:'Бронь до {time}',
  agreedTime:'Передача · {time}', overdue:'Срок прошёл. Уточните статус у магазина.',
  createdAt:'Создана · {time}', orderMissing:'Заявка недоступна в этой сессии.', orderLines:'Состав заявки',
  message:'Здравствуйте! Хочу уточнить детали заявки № {number}.', write:'Связаться с магазином',
  copyNumber:'Скопировать номер', copyMessage:'Скопировать сообщение', copyContact:'Скопировать контакт',
  cancelOrder:'Отменить заявку', confirmCancel:'Отменить заявку № {number}?', cancelInfo:'Все товары из этой заявки снова станут доступны другим покупателям.',
  cancelReason:'Отменено покупателем', keepOrder:'Оставить заявку', orderChanged:'Статус заявки изменился. Проверьте его ещё раз.'
})
group('Сохранённое', {
  favorite:'В избранное · {title}', unfavorite:'Из избранного · {title}', favorites:'Избранное', searches:'Охота',
  arrivals:'Для меня', saveSearch:'Сохранить поиск', savedSearch:'Поиск сохранён', existingSearch:'Этот поиск уже сохранён.',
  savedInfo:'Новые совпадения появятся в разделе «Для меня». Сохранение не бронирует товары.',
  favoritesEmpty:'В избранном пока пусто', favoritesInfo:'Нажмите на сердечко у нужного варианта.',
  searchesEmpty:'Нет сохранённых поисков', searchesInfo:'Сохраните запрос или фильтры из каталога.',
  arrivalEmpty:'Новых совпадений пока нет', arrivalInfo:'Здесь появятся поступления по вашим активным поискам.',
  notification:'Сообщать о поступлениях в Telegram', notifyOff:'Отключить уведомления', notifyOn:'Включить уведомления',
  pause:'Приостановить', paused:'На паузе', resumeSearch:'Возобновить', editSearch:'Изменить поиск',
  saveEdit:'Сохранить изменения', viewResults:'Посмотреть', matches:'Совпадений · {count}', noMatch:'Нет совпадений',
  newArrival:'Новинка', restock:'Снова в наличии', because:'По запросу «{label}»', exact:'Выбранный вариант',
  deleteSearch:'Удалить поиск?', deleteInfo:'Новые совпадения и уведомления по этому запросу прекратятся.',
  favoriteRemoved:'Удалено из избранного', favoriteAdded:'Добавлено в избранное', searchDeleted:'Поиск удалён',
  criteriaRequired:'Введите запрос или выберите условия.', allProducts:'Все товары', editInfo:'Настройте поиск и сохраните новые условия.'
})
