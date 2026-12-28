import { parentPort, workerData } from 'node:worker_threads'
import { call, openShop } from './fixture.mjs'

const { file, start, at, barriers, jobs } = workerData
let now = start
const shop = openShop(file, () => now)
const replies = []
try {
  now = at
  for (const [round, { parties, request }] of jobs.entries()) {
    // У каждой волны свой счётчик. Последний участник выпускает остальных.
    if (Atomics.add(barriers, round, 1) + 1 === parties) {
      Atomics.notify(barriers, round)
    } else {
      let count
      while ((count = Atomics.load(barriers, round)) < parties) {
        if (Atomics.wait(barriers, round, count, 30_000) === 'timed-out') {
          throw new Error('Участники гонки не достигли барьера')
        }
      }
    }
    replies.push(call(shop, ...request))
  }
} finally {
  shop.close()
}
parentPort.postMessage(replies)
