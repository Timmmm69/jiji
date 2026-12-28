import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'

export const validFulfillmentKey = hex => typeof hex==='string' && /^[a-f\d]{64}$/i.test(hex)
export const privateRows = `SELECT orderId AS id,private FROM trade_fulfillment
  UNION ALL SELECT 'profile:'||userId,private FROM trade_profiles WHERE private IS NOT NULL`

export function configuredKey(env) {
  const value=env.SHOP_FULFILLMENT_KEY
  if (value && [env.SHOP_TG_SECRET,env.SHOP_TASK_SECRET,env.SHOP_MAINTENANCE_SECRET,env.SHOP_OWNER_PASSWORD].includes(value))
    throw Error('Для SHOP_FULFILLMENT_KEY нужен отдельный секрет.')
  return value
}

function key(hex) {
  if (!validFulfillmentKey(hex)) throw Error('Нужен SHOP_FULFILLMENT_KEY из 64 шестнадцатеричных символов.')
  return Buffer.from(hex,'hex')
}

// Bind a record to both the installation and its order or profile. Backups
// and transfers verify that same binding before making a copy available.
export function sealPrivate(hex,installId,id,value) {
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key(hex),iv)
  cipher.setAAD(Buffer.from(installId+':'+id))
  const body=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()])
  return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64')
}

export function openPrivate(hex,installId,id,text) {
  const bytes=key(hex)
  try {
    const data=Buffer.from(text,'base64')
    if (data.length<=28 || data.toString('base64')!==text) throw Error()
    const cipher=createDecipheriv('aes-256-gcm',bytes,data.subarray(0,12))
    cipher.setAAD(Buffer.from(installId+':'+id))
    cipher.setAuthTag(data.subarray(12,28))
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString('utf8'))
  } catch {
    throw Error('Не удалось проверить защищённые данные. Проверьте ключ и целостность копии.')
  }
}

// Do not let a replacement secret create a mix of unreadable records. The
// backup verifier authenticates every row, the live shop checks one on demand.
export function shopKey(db,installId,source) {
  let verified
  return () => {
    const sample=db && !verified ? db.prepare(privateRows+' LIMIT 1').get() : null
    const hex=typeof source==='function'?source(!sample&&!verified):source
    if (!validFulfillmentKey(hex)) return
    if (verified) return hex===verified ? hex : undefined
    if (sample) {
      try { openPrivate(hex,installId,sample.id,sample.private) }
      catch { return }
      verified=hex
    }
    return hex
  }
}
