import { run } from '../lib/jobs.js'

export default async function (input, ctx) {
  const task = ctx?.task
  if (task?.name !== 'shop' || task.schedule?.name !== 'shop-minute' || input?.v !== 1) return
  await run(task.schedule.time, 0)
}
