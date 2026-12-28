import { unzipSync } from 'fflate'
import { readInvoice, InvoiceError, reject } from '../server/goods/invoice.mjs'
import { describe } from '../server/goods/match.mjs'
import { encodeFile as encode, opError } from '../public/intake/file.mjs'

export { opError }

// Prevent accidental uploads from the desk. This never grants permission on
// the server. The DO independently checks ZIP structure, CRC, rows and policy.
function inspect(bytes) {
  const names=new Set()
  let size=0,packed=0
  try {
    const entries=unzipSync(bytes,{filter(entry) {
      const { name,originalSize,compression }=entry
      if (names.size>=96 || (size+=originalSize)>16*1024*1024 || (packed+=entry.size)>bytes.length) reject('limit')
      if (names.has(name) || !/^[A-Za-z0-9_.[\]/-]{1,200}$/.test(name) || name.startsWith('/') ||
          name.includes('..') || !/(\.xml|\.rels|\/)$/.test(name) ||
          /externalLinks|macrosheets|vbaProject|embeddings|activeX/i.test(name) ||
          ![0,8].includes(compression) || (!compression && entry.size!==originalSize)) reject('unsafe')
      names.add(name)
      return true
    }})
    const files=new Map(Object.entries(entries).map(([name,raw])=>[name,()=>raw]))
    const {rows}=readInvoice(files)
    for (const {title,unit,row} of rows) {
      if (!['paper','tools'].includes(describe(title,unit).product.categoryId)) reject('restrictedBook',row)
    }
  } catch (error) {
    const issue=opError(error instanceof InvoiceError ? error.reason : 'file')
    if (error instanceof InvoiceError && error.row) issue.details.row=error.row
    throw issue
  }
}

export const encodeFile=file=>encode(file,inspect)
