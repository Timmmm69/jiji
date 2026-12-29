// Serverless runs in V8 without Node's Buffer. Encode UTF-8 and omit Base64 padding.
function startParam(route) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  const bytes = encodeURIComponent(route).replace(/%([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
  let out = '', bits = 0, value = 0
  for (const byte of bytes) {
    value = (value << 8) | byte.charCodeAt(0)
    bits += 8
    while (bits >= 6) {
      bits -= 6
      out += alphabet[(value >>> bits) & 63]
    }
  }
  if (bits) out += alphabet[(value << (6 - bits)) & 63]
  return out
}

function button(item, username) {
  const { text, data, route } = item ?? {}
  if (typeof text !== 'string' || !text.trim()) return null
  if (typeof data === 'string' && route === undefined && /^[\x21-\x7e]{1,64}$/.test(data)) {
    return { text, callback_data: data }
  }
  if (data === undefined && typeof route === 'string' &&
      /^#\/(?:catalog|orders|saved|help|cart|order\/[\w-]{1,128}|item\/[\w-]{1,128}\/[\w-]{1,128})$/.test(route)) {
    return {text,web_app:{url:'https://app9258878039.tgcloud.ai/?tgWebAppStartParam='+startParam(route)}}
  }
  return null
}

export function message(chatId, reply, username) {
  if (typeof reply?.text !== 'string' || !reply.text.trim() || reply.text.length > 4096) return null
  const data = { chat_id: chatId, text: reply.text, link_preview_options: { is_disabled: true } }
  const rows = Array.isArray(reply.buttons) ? reply.buttons : []
  const keyboard = rows.filter(Array.isArray).map(row =>
    row.map(item => button(item, username)).filter(Boolean)
  ).filter(row => row.length)
  if (keyboard.length) data.reply_markup = { inline_keyboard: keyboard }
  return data
}
