import type { CollectionConfig, Field, RelationshipFieldSingleValidation, SelectFieldSingleValidation, TextFieldSingleValidation, Where } from 'payload'
import { relationship } from 'payload/shared'
import { PUBLISHED, contentAccess, contentStaffAccess, contentStaffField, livePartner } from '../facts/access'
import { changedBy } from '../facts/changedBy'
import { addCollege, askCollege, askIntake, campusesOfCourse, campusId, checkIntake, keepCampusCollege, keepCourseCollege, labelOf, nameIntake, onceAtCollege } from '../facts/college'
import { richBody } from '../facts/editor'
import { archivedAt, cents, factFields, https, noteDraft, slug, SLUG_FORWARDS, wholeNumber } from '../facts/fields'
import { dropSaves } from './SavedItems'
import { keepHistory, keepUsedLink, neverDelete, refuseIfLinked } from '../facts/refuseDelete'
import { countedLink } from '../site/courseLink'

// Public content (doc 07 4.2). "Required" means required to publish: drafts may be incomplete.
const drafts = { drafts: true, maxPerDoc: 0 } // 0: every version stays (D-110). Payload keeps 100 by itself
const text = (name: string, required = false): Field => ({ name, type: 'text', required })
const partner = (required: boolean): Field => ({ name: 'partner', type: 'relationship', relationTo: 'partners', required })

// What every fact has. `changedBy` is not in fields.ts: it needs the 2-step add-on, which the loader and the unit tests do without.
const fact = (...options: Parameters<typeof factFields>) => [...factFields(...options), changedBy]

// ONCE: two courses, campuses, intakes, visa steps or short links cannot be the same, so a copy would always be refused.

const NO_LOGO = 'No logo on the site without the date in "Logo Permission On".'

export const Partners: CollectionConfig = {
  slug: 'partners',
  admin: { useAsTitle: 'name', defaultColumns: ['name', 'slug', '_status', 'updatedAt'] },
  ...contentAccess({ and: livePartner() }),
  versions: drafts,
  hooks: { beforeOperation: [noteDraft], beforeDelete: [refuseIfLinked('partner', 'courses', 'short-links', 'campuses', 'scholarships'), keepHistory] },
  fields: [
    text('name', true),
    slug(true, `${SLUG_FORWARDS} The addresses of all its course pages change with it.`),
    { name: 'logo', type: 'upload', relationTo: 'media', admin: { description: NO_LOGO } },
    https('website', true),
    {
      name: 'agreementNote',
      type: 'textarea',
      access: { read: contentStaffField },
      admin: { description: 'Internal. Never write rates here.' },
    },
    { name: 'logoPermissionOn', type: 'date', access: { read: contentStaffField }, admin: { description: NO_LOGO } },
    archivedAt,
    ...fact(),
  ],
}

export const Campuses: CollectionConfig = {
  slug: 'campuses',
  disableDuplicate: true, // see ONCE
  admin: {
    useAsTitle: 'label',
    enableListViewSelectAPI: true, // see `labelOf`
    listSearchableFields: ['name'],
    defaultColumns: ['label', 'city', '_status', 'updatedAt'],
    description: 'A campus is on the site only while it and its college are published and the college is not archived. Unpublishing a campus takes its intakes off the site too.',
  },
  ...contentAccess({ and: [PUBLISHED, ...livePartner('partner.')] }),
  versions: drafts,
  hooks: {
    beforeOperation: [askCollege],
    beforeChange: [keepCampusCollege, onceAtCollege('campuses', 'name')],
    afterRead: [addCollege],
    beforeDelete: [refuseIfLinked('campus', 'offerings'), keepHistory],
  },
  indexes: [{ fields: ['partner', 'name'], unique: true }],
  fields: [labelOf('name', 'Campus'), partner(true), text('name', true), text('city'), text('county'), text('address'), ...fact()],
}

const nameOfList: TextFieldSingleValidation = (value, { siblingData }) =>
  (siblingData as { visaStatus?: string }).visaStatus !== 'on_list' || !!value?.trim() || 'Write the name of the official list, or choose another Visa Status.'

export const Courses: CollectionConfig = {
  slug: 'courses',
  disableDuplicate: true, // see ONCE
  admin: {
    useAsTitle: 'label',
    enableListViewSelectAPI: true, // see `labelOf`
    listSearchableFields: ['title'],
    defaultColumns: ['label', 'level', '_status', 'updatedAt'],
    description: 'A course is on the site only while it and its college are published and neither is archived.',
  },
  ...contentAccess({ and: [PUBLISHED, { archivedAt: { exists: false } }, ...livePartner('partner.')] }),
  versions: drafts,
  hooks: {
    beforeOperation: [askCollege, noteDraft],
    beforeChange: [keepCourseCollege, onceAtCollege('courses', 'slug')],
    afterChange: [countedLink],
    afterRead: [addCollege],
    beforeDelete: [neverDelete],
  },
  indexes: [{ fields: ['partner', 'slug'], unique: true }, { fields: ['partner', 'level'] }],
  fields: [
    labelOf('title', 'Course'),
    partner(true),
    text('title', true),
    slug(false, SLUG_FORWARDS), // unique per partner, see indexes
    { name: 'level', type: 'select', options: ['bachelor', 'master', 'diploma', 'short'], required: true },
    { name: 'subject', type: 'text', index: true },
    text('duration'),
    { name: 'mode', type: 'select', options: ['full_time', 'part_time', 'online'] },
    https('officialUrl', true),
    { name: 'visaStatus', type: 'select', options: ['on_list', 'not_on_list', 'adviser_checks'], required: true },
    { name: 'visaListName', type: 'text', validate: nameOfList },
    { ...archivedAt, index: false } as Field, // doc 07 indexes it on partners only
    ...fact(),
  ],
}

export const Offerings: CollectionConfig = {
  slug: 'offerings',
  disableDuplicate: true, // see ONCE
  labels: { singular: 'Intake', plural: 'Intakes' },
  admin: {
    useAsTitle: 'label',
    enableListViewSelectAPI: true, // see `labelOf`
    listSearchableFields: ['label'],
    defaultColumns: ['label', 'campus', 'feeNonEuCents', '_status', 'updatedAt'],
    description: 'An intake is on the site only while it, its course, its campus and their college are published and the course and the college are not archived.',
  },
  ...contentAccess({
    and: [PUBLISHED, ...livePartner('course.'), ...livePartner('course.partner.')], // a course is hidden by the same two fields
  }),
  versions: drafts,
  hooks: { beforeOperation: [askIntake], beforeChange: [checkIntake], afterRead: [nameIntake], beforeDelete: [neverDelete] },
  indexes: [{ fields: ['course', 'campus'] }, { fields: ['course', 'campus', 'intakeYear', 'intakeMonth'], unique: true }],
  fields: [
    labelOf('course.title', 'Intake'),
    { name: 'course', type: 'relationship', relationTo: 'courses', required: true },
    { name: 'campus', type: 'relationship', relationTo: 'campuses', required: true, filterOptions: campusesOfCourse, validate: campusId, admin: { components: { afterInput: ['/components/CampusRefused#CampusRefused'] } } },
    { name: 'intakeMonth', type: 'number', required: true, min: 1, max: 12, validate: wholeNumber(1, 12) }, // CHECK in facts/checks.ts
    { name: 'intakeYear', type: 'number', required: true, min: 2026, max: 2100, validate: wholeNumber(2026, 2100) }, // CHECK too
    cents('feeNonEuCents', true),
    cents('feeEuCents'),
    { name: 'currency', type: 'select', options: ['EUR'], defaultValue: 'EUR', required: true },
    { name: 'applicationDeadline', type: 'date' },
    ...fact(),
  ],
}

// A scholarship needs no partner, but one that names a partner leaves the site with it.
const noPartnerOrLive: Where = { or: [{ partner: { exists: false } }, { and: livePartner('partner.') }] }

export const Scholarships: CollectionConfig = {
  slug: 'scholarships',
  admin: { useAsTitle: 'title', defaultColumns: ['title', 'giver', 'deadline', '_status', 'updatedAt'] },
  ...contentAccess({ and: [PUBLISHED, noPartnerOrLive] }),
  versions: drafts,
  hooks: { beforeDelete: [keepHistory, dropSaves] },
  fields: [
    text('title', true),
    { name: 'giver', type: 'select', options: ['government', 'partner'], required: true },
    partner(false),
    text('amountText'),
    { name: 'whoCanApply', type: 'textarea' },
    { name: 'deadline', type: 'date', index: true },
    ...fact(),
  ],
}

// Doc 07: area is text with an app check (D-199); the accommodation type is for rent only.
const AREAS = ['dublin', 'rest_of_ireland']
const area: TextFieldSingleValidation = (value) => AREAS.includes(value ?? '') || 'Use dublin or rest_of_ireland.'
const rentOnly: SelectFieldSingleValidation = (value, { siblingData }) => {
  if ((siblingData as { category?: string }).category === 'rent') return value ? true : 'Rent needs an accommodation type.'
  return value ? 'Only rent has an accommodation type.' : true
}

export const CostFigures: CollectionConfig = {
  slug: 'cost-figures',
  admin: { useAsTitle: 'area', defaultColumns: ['area', 'category', 'accommodationType', 'amountCents', '_status'] },
  ...contentAccess(PUBLISHED),
  versions: drafts,
  hooks: { beforeDelete: [keepHistory] },
  fields: [
    { name: 'area', type: 'text', required: true, validate: area },
    { name: 'category', type: 'select', options: ['rent', 'food', 'transport', 'utilities', 'phone', 'insurance', 'other'], required: true },
    { name: 'accommodationType', type: 'select', options: ['shared_room', 'own_room', 'student_residence'], validate: rentOnly },
    cents('amountCents', true),
    { name: 'period', type: 'select', options: ['week', 'month', 'year'], required: true },
    ...fact(3), // D-112
  ],
}

// Loans are words only, without a link to a lender (D-251).
const linkOfEntry: RelationshipFieldSingleValidation = (value, options) =>
  value || (options.siblingData as { category?: string }).category === 'loans' ? relationship(value, options as never) as true : 'Choose the link that visitors follow. Only an entry about loans goes without one.'

export const Essentials: CollectionConfig = {
  slug: 'essentials',
  admin: { useAsTitle: 'provider', defaultColumns: ['provider', 'category', '_status', 'updatedAt'] },
  ...contentAccess(PUBLISHED),
  versions: drafts,
  hooks: { beforeDelete: [keepHistory] },
  fields: [
    {
      name: 'category',
      type: 'select',
      options: ['accommodation', 'insurance', 'bank', 'sim', 'loans', 'money_transfer'],
      required: true,
    },
    text('provider', true),
    { name: 'shortLink', type: 'relationship', relationTo: 'short-links', validate: linkOfEntry },
    { name: 'disclosureText', type: 'textarea' },
    ...fact(),
  ],
}

const ONE_SOURCE = 'One source for this section. A fact from another website? Put its link in the text, right beside it.' // D-323
export const GuidePages: CollectionConfig = {
  slug: 'guide-pages',
  admin: { useAsTitle: 'title', defaultColumns: ['title', 'slug', '_status', 'updatedAt'] },
  ...contentAccess(PUBLISHED),
  versions: drafts,
  hooks: { beforeDelete: [keepHistory] },
  fields: [text('title', true), slug(), richBody('body'), ...fact(6, ONE_SOURCE)],
}

export const VisaSteps: CollectionConfig = {
  slug: 'visa-steps',
  disableDuplicate: true, // see ONCE
  admin: { useAsTitle: 'title', defaultColumns: ['title', 'stepOrder', '_status', 'updatedAt'] },
  ...contentAccess(PUBLISHED),
  versions: drafts,
  hooks: { beforeDelete: [keepHistory] },
  fields: [
    { name: 'stepOrder', type: 'number', required: true, unique: true, validate: wholeNumber(1, 1000) },
    text('title', true),
    richBody('text'),
    https('officialUrl'),
    ...fact(),
  ],
}

// Legal and plain pages. Not a fact, but with drafts so an unfinished legal text never goes live on save.
export const Pages: CollectionConfig = {
  slug: 'pages',
  admin: { useAsTitle: 'title', defaultColumns: ['title', 'slug', '_status', 'updatedAt'] },
  ...contentAccess(PUBLISHED),
  versions: drafts,
  hooks: { beforeDelete: [keepHistory] },
  fields: [text('title', true), slug(), richBody('body'), { name: 'lastUpdated', type: 'date', required: true }],
}

// No drafts: slug and target are NOT NULL (doc 07). Staff only: the /go/ redirect reads them in server code.
export const ShortLinks: CollectionConfig = {
  slug: 'short-links',
  disableDuplicate: true, // see ONCE
  admin: { useAsTitle: 'slug' },
  access: contentStaffAccess,
  versions: { maxPerDoc: 0 }, // as for the facts
  hooks: { beforeDelete: [keepUsedLink, refuseIfLinked('shortLink', 'essentials')] },
  fields: [
    slug(),
    { ...https('targetUrl', true), admin: { description: 'For a course link (kind partner_course with a course) this is not used: the link goes to the official address on the course.' } } as Field,
    { name: 'kind', type: 'select', options: ['partner_course', 'essentials', 'other', 'fineanswer'] }, // fineanswer unused (D-119)
    text('urlTag'),
    { name: 'pillar', type: 'select', options: ['1', '2', '3', '4', '5'] },
    { name: 'course', type: 'relationship', relationTo: 'courses', admin: { description: 'Publishing a course makes its link by itself, if it has none.' } },
    partner(false),
  ],
}
