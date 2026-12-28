import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { client } from './client.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))

// Each run uses the production entry points and a brand new disposable installation.
export async function demo(t, mode = 'demo', cwd = root) {
  const dir = await mkdtemp(join(tmpdir(), 'shop-acceptance-'))
  const password = randomUUID() + 'Aa9!'
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    SHOP_OWNER_PASSWORD: password, SHOP_DATA_DIR: dir, PORT: '0'
  }
  let child
  t.after(async () => {
    if (child && child.exitCode === null && !child.signalCode) {
      const done = once(child, 'exit')
      child.kill()
      await done
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  await promisify(execFile)(process.execPath, ['scripts/manage.mjs', mode], {
    env, cwd, timeout: 15000, windowsHide: true
  })
  delete env.SHOP_OWNER_PASSWORD
  child = spawn(process.execPath, ['server/index.mjs'], {
    env, cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
  })
  let err = ''
  child.stderr.on('data', chunk => { err = (err + chunk).slice(-512) })
  // Let the OS assign a port on the real listening socket. A separate probe
  // would leave a race with other processes running the test suite.
  const output = createInterface({ input: child.stdout, signal: AbortSignal.timeout(15_000) })
  for await (const line of output) {
    const origin = line.match(/http:\/\/127\.0\.0\.1:\d+(?=\/admin)/)?.[0]
    if (!origin) continue
    const desk = client(origin, true)
    await desk.login(password)
    return { origin, desk, password }
  }
  throw new Error('Локальная установка не запустилась. ' + err)
}
