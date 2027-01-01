import { expect, it } from 'vitest'
import { Campuses, Courses, GuidePages, Offerings, Pages, Partners, ShortLinks } from '../src/collections/facts'
import { badLinks } from '../src/facts/editor'
import { link, rich } from './facts.helpers'

const custom = (url: unknown, type = 'link') => link({ linkType: 'custom', url }, type)

it('good links pass', () => {
  expect(badLinks(rich(custom('https://a.test'), custom('mailto:a@b.test'), custom('/x'), custom('#y')))).toBeNull()
  for (const empty of [null, undefined, {}, { root: null }, { root: { children: null } }, rich()]) expect(badLinks(empty)).toBeNull()
})

it('names every bad link, at most five, wherever it sits, by its whole text', () => {
  const deep = { type: 'list', children: [{ type: 'listitem', children: [{ ...custom('http://deep.test', 'autolink'), children: [{ type: 'text', text: 'two ' }, { type: 'text', text: 'parts' }] }] }] }
  expect(badLinks(rich(deep, custom('http://b.test')))).toMatch(/"two parts" \(http:\/\/deep\.test\).*"link" \(http:\/\/b\.test\)/)
  const many = badLinks(rich(...Array.from({ length: 7 }, (_, i) => custom(`http://n${i}.test`))))!
  expect(many.match(/http:\/\/n\d/g)).toHaveLength(5)
  expect(many).toContain('and 2 more')
})

it('a link with no address, no words or no page chosen is named too', () => {
  expect(badLinks(rich(custom('')))).toContain('"link" (no address)')
  expect(badLinks(rich({ ...custom('http://a.test'), children: [] }))).toContain('"" (http://a.test)')
  expect(badLinks(rich(link({ linkType: 'internal' })))).toContain('"link" (no page chosen)')
})

it('the help texts say what the site does', () => {
  const field = (c: { fields: unknown[] }, name: string) => JSON.stringify((c.fields as { name?: string }[]).find((f) => f.name === name))
  for (const c of [Courses, Campuses, Offerings]) expect(c.admin?.description).toMatch(/on the site only while .*college.*published.*archived/i)
  expect(Campuses.admin?.description).toMatch(/unpublish.*intakes/i)
  for (const name of ['logo', 'logoPermissionOn']) expect(field(Partners, name)).toMatch(/no logo on the site without/i)
  for (const c of [Partners, Courses, GuidePages, ShortLinks]) expect(field(c, 'slug')).toMatch(/lowercase letters, numbers.*hyphens/i)
  for (const c of [GuidePages, Pages, ShortLinks]) expect(field(c, 'slug')).toMatch(/breaks old links and search results/i)
  for (const c of [Partners, Courses]) expect(field(c, 'slug')).toMatch(/the old address leads to the new one\. Better not take an address that another one had/)
  expect(field(Partners, 'slug')).toMatch(/course pages/i)
})
