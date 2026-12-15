import { describe, expect, it } from 'vitest'
import { mergeWrite, type Row } from '../src/db/staleWrites'

const s = (id: string, expiresAt = '2030-01-01T00:00:00.000Z') => ({ id, expiresAt })
const row = (more: Row = {}): Row => ({ id: '1', name: 'A', phone: null, hash: 'h1', email: 'a@test.invalid', resetPasswordToken: null, sessions: [s('x'), s('y')], ...more })
const ids = (r: ReturnType<typeof mergeWrite>) => r.sessions?.map((x) => x.id)

describe('mergeWrite', () => {
  it('writes nothing when the request changed nothing, whatever is in the row now', () => {
    const now = row({ name: 'B', hash: 'h2', email: 'b@test.invalid', sessions: [s('z')] })
    expect(mergeWrite(row(), row(), now)).toEqual({ columns: {}, sessions: undefined, lateSignIn: false, lateEdit: false })
  })

  it('writes only the columns the request changed; null and missing are the same', () => {
    const { columns } = mergeWrite(row(), row({ phone: undefined, name: 'C', updatedAt: 'now' }), row({ phone: '1' }))
    expect(columns).toEqual({ name: 'C' })
  })

  it('adds, extends and ends sessions without touching the ones opened since', () => {
    const now = row({ sessions: [s('x'), s('y'), s('z')] })
    expect(ids(mergeWrite(row(), row({ sessions: [s('x'), s('y'), s('new')] }), now))).toEqual(['x', 'y', 'z', 'new'])
    expect(ids(mergeWrite(row(), row({ sessions: [s('y')] }), now))).toEqual(['y', 'z'])
    expect(mergeWrite(row(), row({ sessions: [s('x', '2031'), s('y')] }), now).sessions).toEqual([s('x', '2031'), s('y'), s('z')])
  })

  it('never brings back an ended session, and says so to a refresh', () => {
    const now = row({ sessions: [s('y')] })
    expect(mergeWrite(row(), row({ sessions: [s('x', '2031'), s('y')] }), now)).toMatchObject({ sessions: undefined, lateSignIn: true })
    expect(ids(mergeWrite(row(), row({ sessions: [s('x'), s('y'), s('new')] }), now))).toEqual(['y', 'new'])
  })

  it('an empty list or a new password ends the sessions opened since too', () => {
    const now = row({ resetPasswordToken: 't', sessions: [s('x'), s('z')] })
    expect(ids(mergeWrite(row(), row({ sessions: [] }), now))).toEqual([])
    expect(ids(mergeWrite(row({ sessions: [] }), row({ sessions: [] }), now))).toEqual([])
    const password = mergeWrite(row(), row({ hash: 'h2', sessions: [s('x')] }), now)
    expect(ids(password)).toEqual(['x'])
    expect(password.columns).toEqual({ hash: 'h2', resetPasswordToken: null })
  })

  it.each(['hash', 'salt', 'email', '_verified', 'role', 'deactivatedAt', 'totpSecret'])('a change of %s stops sign-ins and edits, not refresh or logout', (key) => {
    const now = row({ [key]: 'changed' })
    expect(mergeWrite(row(), row({ sessions: [s('x'), s('y'), s('new')] }), now).lateSignIn).toBe(true)
    expect(mergeWrite(row(), row({ name: 'C' }), now).lateEdit).toBe(true)
    for (const sessions of [[s('x', '2031'), s('y')], [s('y')], []]) {
      expect(mergeWrite(row(), row({ sessions }), now)).toMatchObject({ lateSignIn: false, lateEdit: false })
    }
  })
})
