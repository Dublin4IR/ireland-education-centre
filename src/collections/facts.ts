import type { CollectionConfig, Field, SelectFieldSingleValidation, TextFieldSingleValidation, Where } from 'payload'
import { PUBLISHED, contentAccess, contentStaffAccess, contentStaffField, livePartner } from '../facts/access'
import { richBody } from '../facts/editor'
import { archivedAt, cents, factFields, https, slug, wholeNumber } from '../facts/fields'
import { dropSaves } from './SavedItems'
import { neverDelete, refuseIfLinked } from '../facts/refuseDelete'

// Public content (doc 07 4.2). "Required" means required to publish: drafts may be incomplete.
const drafts = { drafts: true }
const text = (name: string, required = false): Field => ({ name, type: 'text', required })
const partner = (required: boolean): Field => ({ name: 'partner', type: 'relationship', relationTo: 'partners', required })

export const Partners: CollectionConfig = {
  slug: 'partners',
  admin: { useAsTitle: 'name' },
  ...contentAccess({ and: livePartner() }),
  versions: drafts,
  hooks: { beforeDelete: [refuseIfLinked('partner', 'courses', 'short-links', 'campuses', 'scholarships')] },
  fields: [
    text('name', true),
    slug(),
    { name: 'logo', type: 'upload', relationTo: 'media' },
    https('website', true),
    {
      name: 'agreementNote',
      type: 'textarea',
      access: { read: contentStaffField },
      admin: { description: 'Internal. Never write rates here.' },
    },
    { name: 'logoPermissionOn', type: 'date', access: { read: contentStaffField } },
    archivedAt,
    ...factFields(),
  ],
}

export const Campuses: CollectionConfig = {
  slug: 'campuses',
  admin: { useAsTitle: 'name' },
  ...contentAccess({ and: [PUBLISHED, ...livePartner('partner.')] }),
  versions: drafts,
  hooks: { beforeDelete: [refuseIfLinked('campus', 'offerings')] },
  indexes: [{ fields: ['partner', 'name'], unique: true }],
  fields: [partner(true), text('name', true), text('city'), text('county'), text('address'), ...factFields()],
}

export const Courses: CollectionConfig = {
  slug: 'courses',
  admin: { useAsTitle: 'title' },
  ...contentAccess({ and: [PUBLISHED, { archivedAt: { exists: false } }, ...livePartner('partner.')] }),
  versions: drafts,
  hooks: { beforeDelete: [neverDelete] },
  indexes: [{ fields: ['partner', 'slug'], unique: true }, { fields: ['partner', 'level'] }],
  fields: [
    partner(true),
    text('title', true),
    slug(false), // unique per partner, see indexes
    { name: 'level', type: 'select', options: ['bachelor', 'master', 'diploma', 'short'], required: true },
    { name: 'subject', type: 'text', index: true },
    text('duration'),
    { name: 'mode', type: 'select', options: ['full_time', 'part_time', 'online'] },
    https('officialUrl', true),
    { name: 'visaStatus', type: 'select', options: ['on_list', 'not_on_list', 'adviser_checks'] },
    text('visaListName'),
    { ...archivedAt, index: false } as Field, // doc 07 indexes it on partners only
    ...factFields(),
  ],
}

export const Offerings: CollectionConfig = {
  slug: 'offerings',
  ...contentAccess({
    and: [PUBLISHED, ...livePartner('course.'), ...livePartner('course.partner.')], // a course is hidden by the same two fields
  }),
  versions: drafts,
  hooks: { beforeDelete: [neverDelete] },
  indexes: [{ fields: ['course', 'campus'] }, { fields: ['course', 'campus', 'intakeYear', 'intakeMonth'], unique: true }],
  fields: [
    { name: 'course', type: 'relationship', relationTo: 'courses', required: true },
    { name: 'campus', type: 'relationship', relationTo: 'campuses', required: true },
    { name: 'intakeMonth', type: 'number', required: true, min: 1, max: 12, validate: wholeNumber(1, 12) }, // CHECK in facts/checks.ts
    { name: 'intakeYear', type: 'number', required: true, min: 2026, max: 2100, validate: wholeNumber(2026, 2100) }, // CHECK too
    cents('feeNonEuCents', true),
    cents('feeEuCents'),
    { name: 'currency', type: 'select', options: ['EUR'], defaultValue: 'EUR', required: true },
    { name: 'applicationDeadline', type: 'date' },
    ...factFields(),
  ],
}

// A scholarship needs no partner, but one that names a partner leaves the site with it.
const noPartnerOrLive: Where = { or: [{ partner: { exists: false } }, { and: livePartner('partner.') }] }

export const Scholarships: CollectionConfig = {
  slug: 'scholarships',
  admin: { useAsTitle: 'title' },
  ...contentAccess({ and: [PUBLISHED, noPartnerOrLive] }),
  versions: drafts,
  hooks: { beforeDelete: [dropSaves] },
  fields: [
    text('title', true),
    { name: 'giver', type: 'select', options: ['government', 'partner'], required: true },
    partner(false),
    text('amountText'),
    { name: 'whoCanApply', type: 'textarea' },
    { name: 'deadline', type: 'date', index: true },
    ...factFields(),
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
  admin: { useAsTitle: 'area' },
  ...contentAccess(PUBLISHED),
  versions: drafts,
  fields: [
    { name: 'area', type: 'text', required: true, validate: area },
    { name: 'category', type: 'select', options: ['rent', 'food', 'transport', 'utilities', 'phone', 'insurance', 'other'], required: true },
    { name: 'accommodationType', type: 'select', options: ['shared_room', 'own_room', 'student_residence'], validate: rentOnly },
    cents('amountCents', true),
    { name: 'period', type: 'select', options: ['week', 'month', 'year'], required: true },
    ...factFields(3), // D-112
  ],
}

export const Essentials: CollectionConfig = {
  slug: 'essentials',
  admin: { useAsTitle: 'provider' },
  ...contentAccess(PUBLISHED),
  versions: drafts,
  fields: [
    {
      name: 'category',
      type: 'select',
      options: ['accommodation', 'insurance', 'bank', 'sim', 'loans', 'money_transfer'],
      required: true,
    },
    text('provider', true),
    { name: 'shortLink', type: 'relationship', relationTo: 'short-links' },
    { name: 'disclosureText', type: 'textarea' },
    ...factFields(),
  ],
}

export const GuidePages: CollectionConfig = {
  slug: 'guide-pages',
  admin: { useAsTitle: 'title' },
  ...contentAccess(PUBLISHED),
  versions: drafts,
  fields: [text('title', true), slug(), richBody('body'), ...factFields()],
}

export const VisaSteps: CollectionConfig = {
  slug: 'visa-steps',
  admin: { useAsTitle: 'title' },
  ...contentAccess(PUBLISHED),
  versions: drafts,
  fields: [
    { name: 'stepOrder', type: 'number', required: true, unique: true, validate: wholeNumber(1, 1000) },
    text('title', true),
    richBody('text'),
    https('officialUrl'),
    ...factFields(),
  ],
}

// Legal and plain pages. Not a fact, but with drafts so an unfinished legal text never goes live on save.
export const Pages: CollectionConfig = {
  slug: 'pages',
  admin: { useAsTitle: 'title' },
  ...contentAccess(PUBLISHED),
  versions: drafts,
  fields: [text('title', true), slug(), richBody('body'), { name: 'lastUpdated', type: 'date', required: true }],
}

// No drafts: slug and target are NOT NULL (doc 07). Staff only: the /go/ redirect reads them in server code.
export const ShortLinks: CollectionConfig = {
  slug: 'short-links',
  admin: { useAsTitle: 'slug' },
  access: contentStaffAccess,
  versions: true,
  fields: [
    slug(),
    https('targetUrl', true),
    { name: 'kind', type: 'select', options: ['partner_course', 'essentials', 'other', 'fineanswer'] }, // fineanswer unused (D-119)
    text('urlTag'),
    { name: 'pillar', type: 'select', options: ['1', '2', '3', '4', '5'] },
    { name: 'course', type: 'relationship', relationTo: 'courses' },
    partner(false),
  ],
}
