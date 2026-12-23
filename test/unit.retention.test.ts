import { afterEach, expect, it, vi } from 'vitest'
import { emails } from '../src/accounts/emails'
import { text } from '../src/app/(frontend)/account/_lib/text'
import { found, holdToCap, inWords, TooManyToDelete } from '../src/jobs/due'
import { leadEmails } from '../src/leads/emails'
import schedules from '../vercel.json'

afterEach(() => vi.unstubAllEnvs())

it('the cap is the larger of 50 and a tenth of the table', () => {
  const passes = (n: number, rows: number) => {
    try {
      holdToCap({ papers: found('papers', n, rows) })
      return true
    } catch (error) {
      expect(error).toBeInstanceOf(TooManyToDelete)
      return false
    }
  }
  expect([passes(50, 50), passes(51, 51), passes(50, 500), passes(51, 509), passes(51, 510), passes(100, 1000), passes(101, 1000), passes(0, 0)]).toEqual([true, false, true, false, true, true, false, true])
})

it('an allowed run is held to the numbers that were shown, also below the cap, and a kind that was not shown gets none', () => {
  const allowed = { papers: { found: 70, limit: 50, rows: 70 } }
  expect(() => holdToCap({ papers: found('papers', 70, 70, allowed) })).not.toThrow()
  expect(() => holdToCap({ papers: found('papers', 71, 5000, allowed) })).toThrow(TooManyToDelete)
  expect(() => holdToCap({ cases: found('cases', 1, 5000, allowed) })).toThrow(TooManyToDelete)
  expect(() => holdToCap({ cases: found('cases', 0, 5000, allowed) })).not.toThrow()
})

it('one kind over its cap stops them all, and the words carry numbers only', () => {
  const counts = { warnings: found('warnings', 60, 100), unusedAccounts: found('unusedAccounts', 1, 100) }
  expect(() => holdToCap(counts)).toThrow('unused accounts to warn by email: 60 due, out of 100 (the limit is 50); unused accounts to delete: 1 due')
  expect(inWords({ papers: { found: 102, limit: 101.2, rows: 1012 } })[0]).toContain('(the limit is 101)')
  const { subject, html } = leadEmails.cleanUpPaused('Unused accounts clean-up', counts)
  expect(subject).toBe('Unused accounts clean-up paused: nothing was deleted')
  expect(html).not.toContain('@')
})

it('the warning email says the Irish day, and a hostile name stays text', () => {
  // 23:30 UTC on 30 June is already 1 July in Dublin.
  const { html } = emails.unusedAccount('<img src=x onerror=alert(1)>', new Date('2027-06-30T23:30:00.000Z'))
  expect(html).toContain('before 1 July 2027')
  expect(html).not.toContain('<img')
  expect(html).toContain('/sign-in')
})

it('no two nightly deletions start in the same minute', () => {
  const nightly = Object.entries((schedules as unknown as { schedules: Record<string, { schedule: string }> }).schedules ?? schedules)
  const mine = nightly.filter(([name]) => ['delete-old-papers', 'delete-old-cases', 'unused-accounts', 'empty-companies'].includes(name))
  expect(mine).toHaveLength(4)
  for (const [name, { schedule }] of mine) expect(nightly.filter(([, s]) => s.schedule === schedule).map(([n]) => n), name).toEqual([name])
})

// D-254: proof of enrolment outlives the account, whoever uploaded it, so every text that says what is kept names it.
it('every text about what is kept after a delete names the proof of enrolment', () => {
  for (const words of [text.profile.removeKept, text.documents.rules, emails.accountDeleted('A').html, emails.unusedAccount('A', new Date()).html]) expect(words).toContain('proof of enrolment')
})
