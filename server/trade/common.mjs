export function invalid(c, field, reason = 'invalid') {
  c.fail('VALIDATION', { field, reason })
}

export function positive(c, value, field, max = Number.MAX_SAFE_INTEGER, min = 1) {
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid(c, field, 'range')
  return value
}

export function string(c, value, field, max = 200, required = true) {
  if (typeof value !== 'string' || value.length > max || /[\x00-\x1f\x7f]/u.test(value)
    || (required && !value.trim())) invalid(c, field)
  return value.trim()
}

export function reason(c, input) {
  return string(c, input.reason, 'reason', 500)
}

export function query(c, input) {
  return string(c, input.q ?? '', 'q', 200, false).toLowerCase()
}

export function iso(value) {
  return value == null ? null : new Date(value).toISOString()
}

export function instant(c, value, field) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value))
    invalid(c, field)
  const ms = Date.parse(value)
  if (!Number.isFinite(ms) || iso(ms).slice(0, 19) !== value.slice(0, 19)) invalid(c, field)
  return ms
}

export function label(product) {
  return [product.title, product.label].filter(Boolean).join(' · ')
}
