import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { nextFor } from '../src/app/(frontend)/account/_lib/next'
import { companyText } from '../src/app/(frontend)/account/company/text'
import { hashToken } from '../src/companies/data'
import { INVITE_DAYS, inviteEmail } from '../src/companies/emails'
import { lockCompany } from '../src/companies/endpoints'
import { siteUrl } from '../src/siteUrl'

it('the invite email holds the link to the button page and nothing anyone typed', () => {
  const { subject, html } = inviteEmail('ab12')
  expect(subject).toBe('You are invited to a company account')
  expect(html).toContain(`href="${siteUrl}/account/company/accept?token=ab12"`)
  expect(html).toContain(`within ${INVITE_DAYS} days`)
  expect(INVITE_DAYS).toBe(7)
  expect(inviteEmail('"><script>').html).toContain('token=%22%3E%3Cscript%3E') // a token is ours, but encoded all the same
})

it('only the SHA-256 of an invite link is stored', () => {
  expect(hashToken('abc')).toBe(createHash('sha256').update('abc').digest('hex'))
  expect(hashToken('abc')).not.toBe(hashToken('abd'))
})

it('every Sales status has words for the company', () => {
  expect(Object.keys(companyText.statuses).sort()).toEqual(['contacted', 'lost', 'new', 'won'])
  expect(companyText.accept.intro('<b>X</b>')).toBe('You are invited to the company account of <b>X</b>.') // React escapes it on the page
})

it('after signing in, company people go to their pages and students never to those', () => {
  expect(nextFor('company', '/account')).toBe('/account/company')
  expect(nextFor('company', '/account/applications')).toBe('/account/company')
  expect(nextFor('company', '/account/company/members?company=x')).toBe('/account/company/members?company=x')
  expect(nextFor('student', '/account/company')).toBe('/account')
  expect(nextFor('student', '/account/company/members?company=x')).toBe('/account')
  expect(nextFor('student', '/account/companyish')).toBe('/account/companyish')
  expect(nextFor('student', '/account/saved')).toBe('/account/saved')
  expect(nextFor(undefined, '/account/saved')).toBe('/account/saved')
})

it('the company lock refuses to run outside a transaction, where it would end with its own statement', async () => {
  const plain = { execute: vi.fn() }
  await expect(lockCompany(plain as never, 'c1')).rejects.toThrow('inside a transaction')
  expect(plain.execute).not.toHaveBeenCalled()
  const tx = { execute: vi.fn(async () => ({ rows: [] })), rollback: () => {} }
  await lockCompany(tx as never, 'c1')
  expect(tx.execute).toHaveBeenCalledOnce()
})
