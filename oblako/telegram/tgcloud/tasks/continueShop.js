import { run } from '../lib/jobs.js'

export default async function (input, ctx) {
  const task = ctx?.task
  if (task?.name !== 'continueShop' || task.schedule || input?.v !== 1 ||
      !Number.isSafeInteger(task.run_at) || task.run_at < input.time ||
      task.run_at > Math.floor(Date.now() / 1000) ||
      !Number.isSafeInteger(input.part) || input.part < 1 || input.part > 3) return
  await run(input.time, input.part)
}
