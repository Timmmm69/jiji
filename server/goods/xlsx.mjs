import { crc32, inflateRawSync } from 'node:zlib'
import { unzipSync } from 'fflate'
import { InvoiceError, reject, readInvoice } from './invoice.mjs'

const maxBytes = 4 * 1024 * 1024

// Обычный однодисковый ZIP. Каталог проверяем до распаковки. Размеру из
// каталога не доверяем: ограничиваем и фактический вывод DEFLATE, сверяем CRC.
function archive(encoded) {
  if (typeof encoded !== 'string' || !encoded) reject('file')
  if (encoded.length > Math.ceil(maxBytes / 3) * 4) reject('limit')
  const zip = Buffer.from(encoded, 'base64')
  if (zip.length > maxBytes) reject('limit')
  if (zip.length < 22 || zip.toString('base64') !== encoded || zip.readUInt32LE(0) !== 0x04034b50) reject('file')

  const end = zip.lastIndexOf('PK\u0005\u0006', zip.length - 22)
  if (end < 0 || end + 22 + zip.readUInt16LE(end + 20) !== zip.length || zip.readUInt32LE(end + 4)) reject('file')
  const count = zip.readUInt16LE(end + 8)
  if (count > 96) reject('limit')
  const start = zip.readUInt32LE(end + 16)
  if (!count || count !== zip.readUInt16LE(end + 10) || start + zip.readUInt32LE(end + 12) !== end) reject('file')

  const files = new Map()
  let cursor = start, bytes = 0, packed = 0
  unzipSync(zip, { filter({ name, size, originalSize, compression }) {
    if (zip.readUInt32LE(cursor) !== 0x02014b50 || files.has(name)) reject('file')
    if ((bytes += originalSize) > 16 * 1024 * 1024 || (packed += size) > zip.length) reject('limit')
    if (!/^[A-Za-z0-9_.[\]/-]{1,200}$/.test(name) || name.startsWith('/') || name.includes('..') ||
        !/(\.xml|\.rels|\/)$/.test(name) || /externalLinks|macrosheets|vbaProject|embeddings|activeX/i.test(name)) reject('unsafe')
    const offset = zip.readUInt32LE(cursor + 42)
    const flags = zip.readUInt16LE(cursor + 8)
    if (flags & 1 || ![0, 8].includes(compression)) reject('unsafe')
    if (zip.readUInt32LE(offset) !== 0x04034b50 || zip.readUInt16LE(offset + 6) !== flags ||
        zip.readUInt16LE(offset + 8) !== compression) reject('file')
    const filenameEnd = offset + 30 + zip.readUInt16LE(offset + 26)
    const from = filenameEnd + zip.readUInt16LE(offset + 28)
    if (from + size > start || zip.toString('utf8', offset + 30, filenameEnd) !== name) reject('file')
    const crc = zip.readUInt32LE(cursor + 16)
    files.set(name, () => {
      const data = zip.subarray(from, from + size)
      const raw = compression ? inflateRawSync(data, { maxOutputLength: originalSize || 1 }) : data
      if (raw.length !== originalSize || crc32(raw) !== crc) reject('file')
      if (raw[0] === 80 && raw[1] === 75) reject('unsafe')
      return raw
    })
    cursor += 46 + zip.readUInt16LE(cursor + 28) + zip.readUInt16LE(cursor + 30) + zip.readUInt16LE(cursor + 32)
    return false
  } })
  if (cursor !== end || files.size !== count) reject('file')
  return files
}

export function parseInvoice(fileBase64) {
  try {
    return readInvoice(archive(fileBase64))
  } catch (error) {
    if (error instanceof InvoiceError) throw error
    reject('file')
  }
}
