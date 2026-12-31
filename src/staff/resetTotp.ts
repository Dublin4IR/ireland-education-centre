import { sql } from '@payloadcms/db-postgres'
import { randomBytes } from 'node:crypto'
import { APIError, commitTransaction, Forbidden, initTransaction, killTransaction, type Endpoint, type PayloadRequest } from 'payload'
import { totpAccess } from 'payload-totp'
import { adminOnly } from '../access'
import { requireTx } from '../db/tables'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export type Action = 'code' | 'password' | 'email' | 'created'
// In the transaction of the change itself: no log row, no change. Answers with the id of one of its rows.
export const logStaffChange = async (req: PayloadRequest, id: string, actions: Action[]) => {
  const rows = actions.map((action) => sql`(${id}, ${req.user!.id}, ${action})`)
  if (!rows.length) return
  return (await (await requireTx(req)).execute<{ id: string }>(sql`INSERT INTO totp_reset_log (user_id, reset_by, action) VALUES ${sql.join(rows, sql`, `)} RETURNING id`)).rows[0].id
}

// POST /api/users/:id/reset-2fa, for a lost phone (D-135). Clears the 2-step secret and every session, so the person signs
// in again and forceSetup makes them enrol a new phone. Whoever has the lost phone may know the password too, and could then
// enrol first: so the password is replaced as well, and this answer is the only place that ever holds the new one.
export const resetTotp: Endpoint = {
  path: '/:id/reset-2fa',
  method: 'post',
  handler: async (req) => {
    // Custom endpoints skip the access rules, so this one asks the same question itself.
    if (!req.user || !(await totpAccess(adminOnly)({ req }))) throw new Forbidden(req.t)
    const id = String(req.routeParams?.id)
    if (!UUID.test(id)) throw new APIError('Not a valid staff id.', 400)
    // Someone at an Admin's unlocked computer must not be able to move that Admin's 2-step to their own phone.
    if (id.toLowerCase() === req.user.id) throw new APIError('Ask another Admin to reset your 2-step login.', 403)
    const password = randomBytes(12).toString('base64url') // 16 characters, 96 bits
    await initTransaction(req)
    try {
      await req.payload.update({ collection: 'users', id, data: { totpSecret: null, sessions: [], password }, overrideAccess: true, req, context: { resetsTotp: true } }) // guardStaffChange logs both
      await commitTransaction(req)
    } catch (error) {
      await killTransaction(req)
      throw error
    }
    return Response.json({ message: '2-step login reset.', password }, { headers: { 'Cache-Control': 'no-store' } })
  },
}
