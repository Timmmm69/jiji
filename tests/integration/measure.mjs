// Optional, repeatable loopback measurement. Does not contact a running store.
import { performance } from 'node:perf_hooks'
import { strict as assert } from 'node:assert'
import { client } from './client.mjs'
import { demo } from './server.mjs'

const cleanups = []
const started = performance.now()
try {
  const { origin } = await demo({ after: fn => cleanups.push(fn) })
  const startup = Math.round(performance.now() - started)
  const buyers = Array.from({ length: 50 }, () => client(origin))
  await Promise.all(buyers.map(buyer => buyer.call('session.get')))
  const base = await buyers[0].call('catalog.search', {})
  assert.ok(base.total >= 48)
  const first = base.items[0].variant
  const report = []
  for (const [action, input] of [
    ['catalog.search', {}],
    ['catalog.search', { categoryId: first.categoryId, inStock: true }],
    ['catalog.item', { seriesId: first.seriesId, variantId: first.id }]
  ]) {
    const reference = await buyers[0].call(action, input)
    for (const n of [1, 50]) {
      const times = []
      for (let i = 0; i < (n === 1 ? 50 : 3); i++) {
        await Promise.all(buyers.slice(0, n).map(async buyer => {
          const t0 = performance.now()
          const result = await buyer.call(action, input)
          times.push(performance.now() - t0)
          assert.deepEqual(result, reference, 'Разные ответы на одинаковый запрос')
        }))
      }
      times.sort((a, b) => a - b)
      const percentile = p => Number(times[Math.ceil(times.length * p) - 1].toFixed(1))
      report.push({ action, filtered: !!input.categoryId, clients: n, requests: times.length,
        p50: percentile(.5), p95: percentile(.95), max: percentile(1) })
    }
  }
  console.log(JSON.stringify({ node: process.version, platform: process.platform,
    series: base.total, initAndLoginMs: startup, timingsMs: report }, null, 2))
} finally {
  for (const fn of cleanups.reverse()) await fn()
}
