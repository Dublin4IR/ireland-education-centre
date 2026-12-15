import { createHash, timingSafeEqual } from 'node:crypto'
import type { Endpoint, PayloadRequest } from 'payload'

const digest = (text: string) => createHash('sha256').update(text).digest()

// Only Vercel Schedules may start jobs: it sends `Authorization: Bearer <CRON_SECRET>`. Never a signed-in person,
// not even an Admin, so `req.user` is not looked at. Without a proper secret nothing runs.
export const isCron = ({ req }: { req: PayloadRequest }): boolean => {
  const secret = process.env.CRON_SECRET ?? ''
  return secret.length >= 16 && timingSafeEqual(digest(req.headers.get('authorization') ?? ''), digest(`Bearer ${secret}`))
}

// vercel.json calls this once per job, at its Irish time. The job goes through Payload's queue, so one that fails is
// tried again by the five-minute run of /api/payload-jobs/run.
// ponytail: Vercel may, rarely, deliver a run twice. The clean-ups do not mind; the weekly email would go out twice.
export const startJob: Endpoint = {
  path: '/jobs/:task',
  method: 'post',
  handler: async (req) => {
    if (!isCron({ req })) return Response.json({ errors: [{ message: 'Unauthorized.' }] }, { status: 401 })
    const { payload } = req
    const task = payload.config.jobs.tasks?.find(({ slug }) => slug === req.routeParams?.task)
    if (!task) return Response.json({ errors: [{ message: 'Not found.' }] }, { status: 404 })
    const job = await payload.jobs.queue({ task: task.slug as 'clear-old-logs', input: {} })
    const { jobStatus } = await payload.jobs.run()
    const status = jobStatus?.[job.id]?.status ?? 'queued'
    return Response.json({ status }, { status: status === 'success' ? 200 : 500 }) // a 500 shows as failed in Vercel
  },
}
