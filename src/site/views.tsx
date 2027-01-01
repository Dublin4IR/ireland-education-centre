import type { ReactNode } from 'react'
import { CompanyLine } from './CompanyLine'
import { CostCalculator } from './CostCalculator'
import type { CampusRow, CostRow, CourseDoc, EssentialRow, GuideRow, Listing, Meta, PageDoc, PartnerCard, Pillar, ScholarshipRow, Settings, VisaStepRow } from './data'
import { Fact } from './Fact'
import { PORTAL } from './portal'
import { RichText } from './richText'
import { day, LEVELS, money, safeHref, type CourseFilter } from './rules'
import { text } from './text'

// Plain pages: correct structure, labels, keyboard use, readable on a phone. No design (D-165). Every word comes from
// text.ts or from stored content; every value is drawn by React, which escapes it.

export const pillarPath = (pillar: string) => `/pillars/${pillar}`

export const PillarItems = ({ pillars }: { pillars: Pillar[] }) =>
  pillars.map((p) => (
    <li key={p.pillar}>
      <a href={pillarPath(p.pillar)}>{p.brandName}</a>
      {p.pillar === '2' || p.pillar === '3' ? <> ({text.comingSoon})</> : null}
    </li>
  ))

// `person`: the menu's entries for somebody who is signed in, in place of "Sign in".
export function Shell({ settings, footerPages, person, children }: { settings: Settings; footerPages: { title: string; slug: string }[]; person?: ReactNode; children: ReactNode }) {
  return (
    <>
      <a href="#main">{text.skip}</a>
      <header>
        <p>
          <a href="/">{text.siteName}</a>
        </p>
        <nav aria-label={text.menuLabel}>
          <ul>
            <PillarItems pillars={settings.pillars} />
            <li>
              <a href="/search">{text.nav.search}</a>
            </li>
            {PORTAL.open ? (
              <>
                <li>
                  <a href={PORTAL.book}>{text.bookConsultation}</a>
                </li>
                {person ?? (
                  <li>
                    <a href={PORTAL.signIn}>{text.signIn}</a>
                  </li>
                )}
              </>
            ) : null}
          </ul>
        </nav>
      </header>
      <main id="main">{children}</main>
      <Footer settings={settings} pages={footerPages} />
    </>
  )
}

export const Footer = ({ settings, pages }: { settings: Settings; pages: { title: string; slug: string }[] }) => (
  <footer>
    <nav aria-label={text.footerLabel}>
      <ul>
        {pages.map((p) => (
          <li key={p.slug}>
            <a href={`/pages/${p.slug}`}>{p.title}</a>
          </li>
        ))}
      </ul>
    </nav>
    <CompanyLine {...settings} />
  </footer>
)

// Behind one switch (portal.ts). `course`: its id, so that Save and Apply open with that course.
const Buttons = ({ course, apply, children }: { course?: string; apply?: boolean; children?: ReactNode }) =>
  PORTAL.open ? (
    <p>
      {children}
      {course ? (
        <>
          <a href={PORTAL.save('course', course)}>{text.save}</a> {apply ? <a href={PORTAL.apply(course)}>{text.apply}</a> : null}{' '}
        </>
      ) : null}
      <a href={PORTAL.book}>{text.book}</a>
    </p>
  ) : null

export function HomeView({ settings, counts }: { settings: Settings; counts: { partners: number; campuses: number } }) {
  return (
    <>
      <h1>{text.siteName}</h1>
      <p>{text.home.line}</p>
      <ul>
        {settings.pillars.map((p) => (
          <li key={p.pillar}>
            <h2>
              <a href={pillarPath(p.pillar)}>{p.brandName}</a>
            </h2>
            <p>{text.pillar[p.pillar]}</p>
            {p.pillar === '2' || p.pillar === '3' ? <p>{text.comingSoon}</p> : null}
          </li>
        ))}
      </ul>
      <h2>{text.home.numbers}</h2>
      <ul>
        <li>
          {counts.partners} {text.home.partners}
        </li>
        <li>
          {counts.campuses} {text.home.campuses}
        </li>
      </ul>
      <h2>{text.home.quick}</h2>
      <QuickLinks />
      <Buttons />
    </>
  )
}

export const QuickLinks = () => (
  <ul>
    {[
      ['/courses', text.nav.courses],
      ['/universities', text.nav.universities],
      ['/scholarships', text.nav.scholarships],
      ['/essentials', text.nav.essentials],
      ['/visa', text.nav.visa],
      ['/guide', text.nav.guide],
      ['/calculator', text.nav.calculator],
    ].map(([href, label]) => (
      <li key={href}>
        <a href={href}>{label}</a>
      </li>
    ))}
  </ul>
)

export function PillarView({ pillar, topics = [] }: { pillar: Pillar; topics?: string[] }) {
  const soon = pillar.pillar === '2' || pillar.pillar === '3'
  return (
    <>
      <h1>{pillar.brandName}</h1>
      <p>{text.pillar[pillar.pillar]}</p>
      {soon ? <p>{text.comingSoon}</p> : null}
      {pillar.pillar === '1' ? <QuickLinks /> : null}
      {pillar.pillar === '4' && topics.length ? (
        <>
          <h2>{text.pillarTopics}</h2>
          <ul>
            {topics.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </>
      ) : null}
      {pillar.pillar === '4' ? (
        <p>
          <a href="/corporate/quote">{text.pillarQuote}</a>
        </p>
      ) : null}
      {pillar.pillar === '5' ? <p>{text.pillarNoLinks}</p> : null}
      {pillar.pillar !== '1' && pillar.pillar !== '4' ? (
        <p>
          <a href={`/notify/${pillar.pillar}`}>{text.pillarNotify}</a>
        </p>
      ) : null}
    </>
  )
}

export function PartnersView({ partners }: { partners: PartnerCard[] }) {
  return (
    <>
      <h1>{text.universities.title}</h1>
      {partners.length ? (
        <ul>
          {partners.map((p) => (
            <li key={p.id}>
              <a href={`/universities/${p.slug}`}>
                {p.logo ? <img src={p.logo.url} alt={p.logo.alt || p.name} style={LOGO(80)} /> : null} {p.name}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p>{text.universities.none}</p>
      )}
    </>
  )
}

// A logo keeps its own shape: it is only kept inside a box (a fixed width and height would stretch it).
const LOGO = (size: number) => ({ maxWidth: size, maxHeight: size, width: 'auto', height: 'auto' }) as const
// Selects and tables must not make a phone screen scroll sideways: selects shrink to the screen, tables scroll inside their own box.
const FIT = { maxWidth: '100%' } as const
const campusLabel = (c: { name: string; city?: string | null }) => [c.name, c.city].filter(Boolean).join(', ')

export function CourseFilterForm({ action, filter, partners, campuses }: { action: string; filter: CourseFilter; partners?: PartnerCard[]; campuses: CampusRow[] }) {
  return (
    <form method="get" action={action} aria-label={text.courses.filter}>
      {partners ? (
        <p>
          <label>
            {text.courses.partner}{' '}
            <select style={FIT} name="partner" defaultValue={filter.partner ?? ''}>
              <option value="">{text.courses.any}</option>
              {partners.map((p) => (
                <option key={p.id} value={p.slug}>{p.name}</option>
              ))}
            </select>
          </label>
        </p>
      ) : null}
      {campuses.length ? (
        <p>
          <label>
            {text.courses.campus}{' '}
            <select style={FIT} name="campus" defaultValue={filter.campus ?? ''}>
              <option value="">{text.courses.any}</option>
              {campuses.map((c) => (
                <option key={c.id} value={c.id}>{campusLabel(c)}</option>
              ))}
            </select>
          </label>
        </p>
      ) : null}
      <p>
        <label>
          {text.courses.level}{' '}
          <select style={FIT} name="level" defaultValue={filter.level ?? ''}>
            <option value="">{text.courses.any}</option>
            {LEVELS.map((l) => (
              <option key={l} value={l}>{text.courses.levels[l]}</option>
            ))}
          </select>
        </label>
      </p>
      <p>
        <button type="submit">{text.courses.apply}</button>
      </p>
    </form>
  )
}

const query = (filter: CourseFilter, page: number) => {
  const q = new URLSearchParams()
  if (filter.partner) q.set('partner', filter.partner)
  if (filter.campus) q.set('campus', filter.campus)
  if (filter.level) q.set('level', filter.level)
  if (page > 1) q.set('page', String(page))
  const s = q.toString()
  return s ? `?${s}` : ''
}

export function CourseList({ action, filter, listing, soon, H = 'h2' }: { action: string; filter: CourseFilter; listing: Listing; soon?: boolean; H?: 'h2' | 'h3' }) {
  const { courses, pages, page } = listing
  if (!courses.length) return <p>{soon && !filter.level && !filter.campus && !filter.bad ? text.courses.soon : text.courses.none}</p>
  return (
    <>
      <ul>
        {courses.map((c) => {
          const official = safeHref(c.officialUrl)
          return (
            <li key={c.id}>
              <H>
                <a href={`/courses/${c.partner.slug}/${c.slug}`}>{c.title}</a>
              </H>
              <p>
                {c.partner.name}. {text.courses.levels[c.level]}
                {c.duration ? `. ${c.duration}` : ''}
              </p>
              {c.campuses.length ? (
                <p>
                  {text.universities.campuses}: {c.campuses.map(campusLabel).join('; ')}
                </p>
              ) : (
                <p>{text.courses.noIntake}</p>
              )}
              <p>{text.courses.visa[c.visaStatus ?? ''] ?? text.courses.visaUnknown}</p>
              {official ? (
                <p>
                  <a href={c.go ? `/go/${c.go}?from=${action}` : official} rel="noopener noreferrer">
                    {text.officialPage}
                  </a>{' '}
                  {c.go ? `(${text.external})` : null}
                </p>
              ) : null}
              <p>
                <Fact meta={c} />
              </p>
            </li>
          )
        })}
      </ul>
      <nav aria-label={text.courses.title}>
        {page > 1 ? <a href={`${action}${query(filter, page - 1)}`}>{text.courses.previous}</a> : null}{' '}
        {page < pages ? <a href={`${action}${query(filter, page + 1)}`}>{text.courses.next}</a> : null}
      </nav>
    </>
  )
}

export function CoursesView(props: { filter: CourseFilter; listing: Listing; partners: PartnerCard[]; campuses: CampusRow[] }) {
  return (
    <>
      <h1>{text.courses.title}</h1>
      <CourseFilterForm action="/courses" filter={props.filter} partners={props.partners} campuses={props.campuses} />
      <CourseList action="/courses" filter={props.filter} listing={props.listing} />
    </>
  )
}

export function PartnerView({ partner, campuses, filter, listing, now }: { partner: PartnerCard & Meta; campuses: CampusRow[]; filter: CourseFilter; listing: Listing; now?: Date }) {
  const action = `/universities/${partner.slug}`
  const site = safeHref(partner.website)
  return (
    <>
      <h1>{partner.name}</h1>
      {partner.logo ? <img src={partner.logo.url} alt={partner.logo.alt || partner.name} style={LOGO(120)} /> : null}
      <h2>{text.universities.atAGlance}</h2>
      <p>
        <Fact meta={partner} now={now} />
      </p>
      <ul>
        <li>
          {text.universities.campuses}: {campuses.length}
        </li>
        {site ? (
          <li>
            <a href={site} rel="noopener noreferrer">{text.universities.website}</a>
          </li>
        ) : null}
      </ul>
      {campuses.length ? (
        <>
          <h2>{text.universities.campuses}</h2>
          <ul>
            {campuses.map((c) => (
              <li key={c.id}>
                {[c.name, c.city, c.county].filter(Boolean).join(', ')} <Fact meta={c} now={now} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <h2>{text.courses.title}</h2>
      <CourseFilterForm action={action} filter={filter} campuses={campuses} />
      <CourseList action={action} filter={filter} listing={listing} soon H="h3" />
    </>
  )
}

// Source: research/00-verification-log.md, V-21, read again on 1 Jan 2027. Checked again after two months and not six: the first of the two lists is due to close.
const VISA_LISTS: Meta = { sourceUrl: 'https://www.qqi.ie/check-eligible-courses-for-study-visas', checkedOn: '2027-01-01', reviewDue: '2027-03-01' }
// `apply`: an intake takes applications today. The page decides it, because the course comes from the cache.
export function CourseView({ course, apply, now }: { course: CourseDoc; apply: boolean; now?: Date }) {
  const official = safeHref(course.officialUrl)
  return (
    <>
      <h1>{course.title}</h1>
      <p>
        <a href={`/universities/${course.partner.slug}`}>{course.partner.name}</a>. {text.courses.levels[course.level]}
        {course.mode ? `. ${text.courses.modes[course.mode] ?? ''}` : ''}
        {course.duration ? `. ${text.courses.duration}: ${course.duration}` : ''}
      </p>
      <p>
        {course.partner.name}: <Fact meta={course.partner} now={now} />
      </p>
      <p>{text.courses.visa[course.visaStatus ?? ''] ?? text.courses.visaUnknown}</p>
      {course.visaListName ? <p>{`${text.courses.visaListName}: ${course.visaListName}`}</p> : null}
      <p>
        {text.courses.visaLists} <Fact meta={VISA_LISTS} now={now} />
      </p>
      <p>
        <a href="/visa">{text.guide.visaLink}</a>
      </p>
      {official ? (
        <p>
          <a href={course.go ? `/go/${course.go}?from=/courses/${course.partner.slug}/${course.slug}` : official} rel="noopener noreferrer">
            {text.officialPage}
          </a>{' '}
          {course.go ? `(${text.external})` : null}
        </p>
      ) : null}
      <p>
        {text.courses.aboutCourse}: <Fact meta={course} now={now} />
      </p>
      {course.offerings.length ? (
        <>
          <h2>{text.courses.campuses}</h2>
          <div role="region" aria-label={text.courses.campuses} tabIndex={0} style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th scope="col">{text.courses.campus}</th>
                <th scope="col">{text.courses.intake}</th>
                <th scope="col">{text.courses.fee}</th>
                <th scope="col">{text.courses.feeEu}</th>
                <th scope="col">{text.courses.deadline}</th>
                <th scope="col">{text.courses.feeSource}</th>
              </tr>
            </thead>
            <tbody>
              {course.offerings.map((o) => (
                <tr key={o.id}>
                  <th scope="row">
                    {campusLabel(o.campus)} <Fact meta={o.campus} now={now} />
                  </th>
                  <td>
                    {text.courses.months[o.intakeMonth - 1]} {o.intakeYear}
                  </td>
                  <td>{money(o.feeNonEuCents)}</td>
                  <td>{o.feeEuCents != null ? money(o.feeEuCents) : ''}</td>
                  <td>{o.applicationDeadline ? day(o.applicationDeadline) : ''}</td>
                  <td>
                    <Fact meta={o} now={now} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </>
      ) : (
        <p>{text.courses.noIntake}</p>
      )}
      <Buttons course={course.id} apply={apply} />
    </>
  )
}

export function ScholarshipsView({ rows, now }: { rows: ScholarshipRow[]; now?: Date }) {
  return (
    <>
      <h1>{text.scholarships.title}</h1>
      {rows.length ? (
        <ul>
          {rows.map((s) => (
            <li key={s.id} id={s.id}>
              <h2>{s.title}</h2>
              {s.amountText ? <p>{text.scholarships.amount}: {s.amountText}</p> : null}
              {s.whoCanApply ? <p>{text.scholarships.who}: {s.whoCanApply}</p> : null}
              {s.deadline ? <p>{text.scholarships.deadline}: {day(s.deadline)}</p> : null}
              <p>
                <Fact meta={s} now={now} />
              </p>
              {PORTAL.open ? (
                <p>
                  <a href={PORTAL.save('scholarship', s.id)} aria-label={`${text.save}: ${s.title}`}>
                    {text.save}
                  </a>
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p>{text.scholarships.none}</p>
      )}
    </>
  )
}

export function EssentialsView({ rows, now }: { rows: EssentialRow[]; now?: Date }) {
  const order = Object.keys(text.essentials.categories)
  return (
    <>
      <h1>{text.essentials.title}</h1>
      <p>{text.essentials.intro}</p>
      <p>
        <a href="/calculator">{text.nav.calculator}</a>
      </p>
      {order.map((category) => {
        const items = rows.filter((r) => r.category === category)
        return (
          <section key={category} aria-labelledby={`e-${category}`}>
            <h2 id={`e-${category}`}>{text.essentials.categories[category]}</h2>
            {items.length ? (
              <ul>
                {items.map((r) => (
                  <li key={r.id}>
                    {r.go ? <a href={`/go/${r.go}?from=/essentials`} rel="noopener noreferrer">{r.provider}</a> : r.provider}
                    {r.go ? <> ({text.external})</> : null}
                    {r.disclosureText ? <p>{r.disclosureText}</p> : null}
                    <p>
                      <Fact meta={r} now={now} />
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{text.essentials.none}</p>
            )}
          </section>
        )
      })}
    </>
  )
}

export function VisaView({ steps, now }: { steps: VisaStepRow[]; now?: Date }) {
  return (
    <>
      <h1>{text.visa.title}</h1>
      <p>{text.visa.line}</p>
      {steps.length ? (
        <ol>
          {steps.map((s) => {
            const href = safeHref(s.officialUrl)
            return (
              <li key={s.id}>
                <h2>{s.title}</h2>
                <RichText body={s.text} />
                {href ? (
                  <p>
                    <a href={href} rel="noopener noreferrer">
                      {text.visa.officialStep}
                    </a>
                  </p>
                ) : null}
                <p>
                  <Fact meta={s} now={now} />
                </p>
              </li>
            )
          })}
        </ol>
      ) : (
        <p>{text.visa.none}</p>
      )}
      <p>{text.visa.ask}</p>
    </>
  )
}

export function GuideView({ sections, now }: { sections: GuideRow[]; now?: Date }) {
  return (
    <>
      <h1>{text.guide.title}</h1>
      {sections.length ? (
        sections.map((s) => (
          <section key={s.id} id={s.slug}>
            <h2>{s.title}</h2>
            <RichText body={s.body} />
            <p>
              <Fact meta={s} now={now} />
            </p>
          </section>
        ))
      ) : (
        <p>{text.guide.none}</p>
      )}
      <p>
        <a href="/visa">{text.guide.visaLink}</a>
      </p>
      {/* An application is for one course, so from here it starts at the list of them. */}
      <Buttons>
        <a href="/courses">{text.applyFromGuide}</a>{' '}
      </Buttons>
    </>
  )
}

export function CalculatorView({ figures }: { figures: CostRow[] }) {
  return (
    <>
      <h1>{text.calculator.title}</h1>
      <p>{text.calculator.intro}</p>
      {figures.length ? (
        <>
          <noscript>
            <p>{text.calculator.noScript}</p>
          </noscript>
          <CostCalculator figures={figures} />
        </>
      ) : (
        <p>{text.calculator.none}</p>
      )}
      <noscript>
        <p>{text.calculator.estimate}</p>
      </noscript>
    </>
  )
}

export function LegalView({ page }: { page: PageDoc }) {
  return (
    <>
      <h1>{page.title}</h1>
      <p>
        {text.lastUpdated}: <time dateTime={day(page.lastUpdated)}>{day(page.lastUpdated)}</time>
      </p>
      <RichText body={page.body} />
    </>
  )
}

export type Hit = { kind: string; title: string; href: string; category?: string } // the category of a Student Essentials provider
// `closest`: nothing has all the words, and these have the most of them. `more`: there are more than these.
export type Found = { hits: Hit[]; closest: boolean; more: boolean }
export function SearchView({ q, hits, closest, more, message }: { q: string; hits: Hit[]; closest?: boolean; more?: boolean; message?: string }) {
  return (
    <>
      <h1>{text.search.title}</h1>
      <form method="get" action="/search" role="search">
        <label>
          {text.search.label} <input type="search" name="q" defaultValue={q} maxLength={100} />
        </label>{' '}
        <button type="submit">{text.search.go}</button>
      </form>
      {message ? <p>{message}</p> : null}
      {closest ? <p>{text.search.closest}</p> : null}
      {more ? <p>{text.search.more}</p> : null}
      {q && !message ? (
        hits.length ? (
          <ul>
            {hits.map((h, i) => (
              <li key={i} /* two hits can lead to one place */>
                <a href={h.href}>{h.title}</a> ({text.search.kinds[h.kind]}
                {h.category ? `: ${text.essentials.categories[h.category]}` : null})
              </li>
            ))}
          </ul>
        ) : (
          <p>
            {text.noResults} <a href="/courses">{text.allCourses}</a>
            {PORTAL.open ? (
              <>
                {' '}
                <a href={PORTAL.book}>{text.book}</a>
              </>
            ) : null}
          </p>
        )
      ) : null}
    </>
  )
}

export const NotFoundView = () => (
  <>
    <h1>{text.notFound.title}</h1>
    <p>{text.notFound.body}</p>
    <p>
      <a href="/">{text.back}</a>
    </p>
  </>
)
