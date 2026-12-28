const errors = {
  VALIDATION:'Проверьте заполненные поля.', UNAUTHORIZED:'Войдите в систему ещё раз.',
  FORBIDDEN:'Недостаточно прав для этого действия.', CHANNEL_CLOSED:'Сейчас этот раздел недоступен.',
  NOT_FOUND:'Запись не найдена.', OFFER_CHANGED:'Условия изменились. Проверьте состав и стоимость.',
  OUT_OF_STOCK:'Недостаточно в наличии.', INVALID_STATE:'Эта операция больше недоступна.',
  DUPLICATE:'Такая запись уже есть.', CONFLICT:'Данные изменились. Обновите страницу и сравните изменения.',
  KEY_REUSED:'Этот запрос уже использован. Проверьте результат предыдущего действия.',
  RATE_LIMIT:'Слишком много попыток. Повторите позже.', UNAVAILABLE:'Нет связи. Попробуйте снова.',
  INTERNAL:'Не удалось завершить операцию. Повторите позже.'
}
export const texts = {
  ...Object.fromEntries(Object.entries(errors).map(([code,text])=>['core.error.'+code,
    {text,group:'Ошибки',surfaces:['web','mini','desk','bot']} ])),
  'core.retry':{text:'Повторить',group:'Интерфейс',surfaces:['web','desk']},
  'core.deskTitle':{text:'Рабочее место',group:'Интерфейс',surfaces:['desk']}
}
