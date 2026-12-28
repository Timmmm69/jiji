import { hashPassword } from '../server/core/db.mjs'

// Consume a transient environment variable, never a password argument. Capture
// the result directly in a private variable or supply it to a secret manager.
const p=process.env.SHOP_OWNER_PASSWORD
delete process.env.SHOP_OWNER_PASSWORD
if (process.argv.length!==2 || process.stdout.isTTY || !p || p.trim().length<12 || p.length>256) {
  console.error('Нужен пароль длиной 12–256 знаков из окружения и закрытый канал вывода.')
  process.exitCode=1
} else process.stdout.write(hashPassword(p))
