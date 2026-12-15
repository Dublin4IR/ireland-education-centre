import { sql } from '@payloadcms/db-postgres'
import { APIError, commitTransaction, Forbidden, initTransaction, killTransaction, type Endpoint } from 'payload'
import { totpAccess } from 'payload-totp'
import { adminOnly } from '../access'
import { requireTx } from '../db/tables'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

// POST /api/users/:id/reset-2fa, for a lost phone (D-135). Clears the 2-step secret and every session,
// so the person signs in again and forceSetup makes them enrol a new phone.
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
    await initTransaction(req)
    try {
      await req.payload.update({ collection: 'users', id, data: { totpSecret: null, sessions: [] }, overrideAccess: true, req })
      // Same transaction: no log row, no reset.
      await (await requireTx(req)).execute(sql`INSERT INTO totp_reset_log (user_id, reset_by) VALUES (${id}, ${req.user.id})`)
      await commitTransaction(req)
    } catch (error) {
      await killTransaction(req)
      throw error
    }
    return Response.json({ message: '2-step login reset.' })
  },
}
