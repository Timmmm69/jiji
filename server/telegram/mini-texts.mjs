const labels = {
  retry: 'Повторить',
  offline: 'Нет ответа от магазина',
  chatTitle: 'Эмулятор бота',
  chatInfo: 'Демо · Локальный бот',
  chatCommands: 'Команды',
  chatHistory: 'Переписка',
  chatInput: 'Команда или текст',
  chatSend: 'Отправить',
  chatOpen: 'Открыть Mini App',
  chatRepeat: 'Повторить событие',
  chatRetry: 'Повторить запрос',
  chatRetryInfo: 'Связь прервалась. Повторите тот же запрос, чтобы избежать дубля.',
  chatNewTab: 'Откроется в новой вкладке',
  chatDuplicate: 'Событие уже обработано. Повторного ответа нет.',
  chatRefresh: 'Обновить',
  chatEmpty: 'Новых уведомлений нет.',
  chatPending: 'Ожидаем ответ…',
  chatStart: 'Начать',
  chatOrders: 'Мои заявки',
  chatSearch: 'Поиск',
  chatSaved: 'Сохранённое',
  chatHelp: 'Помощь',
  chatContact: 'Контакты',
  chatNotify: 'Уведомления',
  chatStop: 'Отключить сообщения'
}

export const texts = Object.fromEntries(Object.entries(labels).map(([key, text]) => [
  'telegram.mini.' + key,
  { text, group: key.startsWith('chat') ? 'Эмулятор бота' : 'Mini App', surfaces: ['mini'] }
]))
