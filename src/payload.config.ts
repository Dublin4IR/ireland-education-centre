import { postgresAdapter } from '@payloadcms/db-postgres'
import path from 'path'
import { buildConfig, type Access, type CheckboxField } from 'payload'
import { payloadTotp } from 'payload-totp'
import { fileURLToPath } from 'url'
import { denyAll, isStaff } from './access'
import { Accounts } from './collections/Accounts'
import { ApplicationEvents, Applications, applicationChecks } from './collections/Applications'
import { Companies, CompanyMembers, companyIndexes } from './collections/Companies'
import { ConsultationSlots, slotIndexes } from './collections/ConsultationSlots'
import * as facts from './collections/facts'
import { Media } from './collections/Media'
import { messageChecks, Messages } from './collections/Messages'
import { QuoteRequests, quoteIndexes } from './collections/QuoteRequests'
import { SavedItems, savedItemChecks } from './collections/SavedItems'
import { Signups, signupIndexes } from './collections/Signups'
import { answerBrowsers, documentChecks, guardUploadLink, keepCreatesOffStorage, StudentDocuments } from './collections/StudentDocuments'
import { Users } from './collections/Users'
import { addFormRate } from './db/formRate'
import { guardStaleWrites } from './db/staleWrites'
import { staffTables } from './db/tables'
import { orphanFiles, scanCheck } from './documents/jobs'
import { sendEmailTask } from './email/mail'
import { noService, resend } from './email/resend'
import { documentStorage, MAX_BYTES } from './documents/storage'
import { factChecks } from './facts/checks'
import { nameVersions } from './facts/changedBy'
import { dateBoxes, plainChoices } from './facts/dates'
import { keepVersions, takeOff } from './facts/refuseDelete'
import { shallowQueries } from './facts/shallowQueries'
import { RetentionSettings } from './globals/RetentionSettings'
import { SiteSettings } from './globals/SiteSettings'
import { clearOldLogs, unconfirmedAccounts } from './jobs/cleanUp'
import { isCron, startJob } from './jobs/cron'
import { overdueFactsEmail } from './jobs/overdueFacts'
import { cappedCleanUps, confirmStoppedRun, stoppedRunsTable } from './jobs/stopped'
import { countsEndpoint, privacyEndpoint } from './leads/endpoints'
import { personPrivacyEndpoint } from './leads/person'
import { logger } from './logger'
import { imageStorage } from './media/storage'
import { endedLogin } from './saves/endedLogin'
import { judgeSaves } from './saves/openedVersion'
import { siteUrl } from './siteUrl'
import { goEndpoint } from './site/go'
import { searchEndpoint } from './site/search'
import { publicTables } from './site/tables'
import { nameHolder, ownLock, whoHasIt } from './staff/editLocks'
import { guardTotpCodes } from './staff/totpCodes'
import { bindTotpToSession } from './staff/totpSession'

const dirname = path.dirname(fileURLToPath(import.meta.url))

const env = (name: string): string => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set (see .env.example)`)
  return value
}

const totp: Parameters<typeof payloadTotp>[0] = { collection: 'users', forceSetup: true, forceWhiteBackgroundOnQrCode: true, totp: { issuer: 'IEC' } }

const config = buildConfig({
  email: process.env.RESEND_API_KEY
    ? resend({ apiKey: process.env.RESEND_API_KEY, from: 'info@mail.irelandeducation.ie', replyTo: 'info@irelandeducation.ie', url: process.env.RESEND_URL || undefined })
    : noService,
  admin: {
    user: 'users',
    avatar: 'default', // the other choice sends a hash of each staff email to gravatar.com
    toast: { duration: 10_000 }, // a refusal says what to do next, and 4 seconds are too short to read that
    meta: { defaultOGImageType: 'off' }, // or /api/og draws a picture with any visitor's text
    importMap: { baseDir: dirname },
    components: {
      beforeLogin: ['/components/StudentDoor#StudentDoor'],
      logout: { Button: '/components/SignOut#LogOut' },
      providers: ['/components/BackAgain#BackAgain'],
      views: {
        // The add-on's own keys, so ours take the place of its two pages.
        VerifyTOTP: { Component: { path: '/components/TotpPages#VerifyTotp', serverProps: { pluginOptions: totp } }, path: '/verify-totp', exact: true },
        SetupTOTP: { Component: { path: '/components/TotpPages#SetupTotp', serverProps: { pluginOptions: totp } }, path: '/setup-totp', exact: true },
        counts: { Component: '/components/CountsView#CountsView', path: '/counts' },
        leadsPrivacy: { Component: '/components/LeadsPrivacyView#LeadsPrivacyView', path: '/leads-privacy' },
        documentLog: { Component: '/components/DocumentLogView#DocumentLogView', path: '/document-log' },
        signInLog: { Component: '/components/SignInLogView#SignInLogView', path: '/sign-in-log' },
        stoppedRuns: { Component: '/components/StoppedRunsView#StoppedRunsView', path: '/stopped-runs' },
      },
      afterNavLinks: ['/components/CountsView#CountsLink', '/components/LeadsPrivacyView#LeadsPrivacyLink', '/components/DocumentLogView#DocumentLogLink', '/components/SignInLogView#SignInLogLink', '/components/StoppedRunsView#StoppedRunsLink'],
    },
  },
  // Payload's page after the staff's "Forgot password": it shows this for an address nobody has, too.
  i18n: {
    translations: {
      en: {
        // Under a field whose value another row holds, also a staff email. Payload says "Value must be unique", but what was on the site cannot
        // be deleted to free it.
        error: { valueMustBeUnique: 'Already in use, maybe by an entry that is not on the site. Choose another, or change that entry instead of making a new one.' },
        version: {
          aboutToRestore: 'The {{label}} entry goes back to how it was on {{versionDate}}. This replaces what is in it now, also a newer draft of a colleague. That draft stays under Versions.',
          // Payload shows this for every refusal, without the reason.
          problemRestoringVersion: 'This version was not restored. Something in it may not be allowed any more, or the connection failed. Copy what you need from it into the entry and save there: a refusal there says why.',
        },
        authentication: {
          emailSent: 'Check your email',
          checkYourEmailForPasswordReset: 'If this address belongs to a staff member, an email is on its way. No email? Ask an Admin for a new password.',
        },
      },
    },
  },
  collections: [Users, Accounts, ...Object.values(facts), Media, SavedItems, Applications, ApplicationEvents, ConsultationSlots, Messages, QuoteRequests, Signups, Companies, CompanyMembers, StudentDocuments],
  globals: [SiteSettings, RetentionSettings],
  endpoints: [startJob, countsEndpoint, privacyEndpoint, personPrivacyEndpoint, goEndpoint, searchEndpoint, confirmStoppedRun],
  hooks: { afterError: [endedLogin, whoHasIt] },
  jobs: {
    tasks: [clearOldLogs, unconfirmedAccounts, overdueFactsEmail, ...cappedCleanUps, scanCheck, orphanFiles, sendEmailTask],
    access: { run: isCron, queue: () => false, cancel: () => false }, // the default lets any signed-in staff member
    processingOrder: '-createdAt', // ten in five minutes: a password link lives an hour, so of many waiting emails the newest are the ones still of use
  },
  upload: { limits: { fileSize: MAX_BYTES } }, // also makes S3 check the size of a browser upload (doc 07 4.5)
  secret: env('PAYLOAD_SECRET'),
  csrf: [new URL(siteUrl).origin], // the login cookie counts only on requests from our own pages
  telemetry: false,
  logger,
  typescript: { outputFile: path.resolve(dirname, 'payload-types.ts') },
  db: guardStaleWrites(
    postgresAdapter({
      idType: 'uuid', // D-143
      push: false, // schema changes only through migrations
      migrationDir: path.resolve(dirname, 'migrations'),
      afterSchemaInit: [factChecks, staffTables, addFormRate, savedItemChecks, applicationChecks, slotIndexes, messageChecks, quoteIndexes, signupIndexes, publicTables, companyIndexes, documentChecks, stoppedRunsTable],
      pool: { connectionString: env('DATABASE_URL'), connectionTimeoutMillis: 25_000 }, // an error, not an endless wait; not shorter: stalled image uploads hold every connection for about 20 seconds
    }),
  ),
  plugins: [
    documentStorage,
    imageStorage,
    payloadTotp(totp), // must stay last (G13)
  ],
})

// G14: Payload's own collections come with open rules (found by test/security.g14.test.ts), closed here.
export default config.then((c) => {
  const own = (slug: string) => {
    const found = c.collections.find((col) => col.slug === slug)
    if (!found) throw new Error(`${slug} collection not found`)
    return found
  }
  // Any signed-in user could write migrations, even before 2-step. Only `payload migrate` needs it, and that runs with access off.
  const migrations = own('payload-migrations')
  migrations.access = { ...migrations.access, create: denyAll, read: denyAll, update: denyAll, delete: denyAll, unlock: denyAll }
  // Jobs start only through isCron and are read only in the database.
  const jobs = own('payload-jobs')
  jobs.access = { ...jobs.access, create: denyAll, read: denyAll, update: denyAll, delete: denyAll, unlock: denyAll, readVersions: denyAll }
  // Students and company people never use the admin panel, so its preferences and edit locks are staff only.
  for (const slug of ['payload-preferences', 'payload-locked-documents']) {
    const { access } = own(slug) as { access: Record<string, Access> }
    for (const [op, rule] of Object.entries(access)) access[op] = (args) => isStaff(args.req.user) && rule(args)
  }
  // payload-totp wraps this rule at startup and opens it to any signed-in user when there is none to wrap.
  own('payload-locked-documents').access.readVersions = ({ req }) => isStaff(req.user)
  const locks = own('payload-locked-documents')
  locks.hooks.beforeValidate = [...(locks.hooks.beforeValidate ?? []), ownLock]
  locks.hooks.afterRead = [...(locks.hooks.afterRead ?? []), nameHolder]
  // Payload's preferences routes skip the access rules above, so they get the same check.
  const preferences = own('payload-preferences')
  if (preferences.endpoints) {
    preferences.endpoints = preferences.endpoints.map((e) => ({
      ...e,
      handler: (req) => (isStaff(req.user) ? e.handler(req) : Response.json({ message: 'Forbidden' }, { status: 403 })),
    }))
  }
  for (const { hooks } of c.collections) hooks.beforeOperation = [...(hooks.beforeOperation ?? []), shallowQueries, keepVersions]
  for (const { hooks } of c.globals) hooks.beforeOperation = [...(hooks.beforeOperation ?? []), keepVersions]
  judgeSaves(c)
  for (const { hooks } of c.collections) hooks.beforeOperation!.push(takeOff)
  dateBoxes(c)
  plainChoices(c)
  nameVersions(c)
  bindTotpToSession(own('users'))
  guardTotpCodes(c.endpoints)
  // payload-totp's own hook reads without `req`: a second connection, while a save holds the first. Enough saves at once
  // then wait for each other for good.
  const hasTotp = own('users').fields.find((f): f is CheckboxField => 'name' in f && f.name === 'hasTotp')
  if (!hasTotp) throw new Error('payload-totp field hasTotp not found')
  hasTotp.hooks = {
    afterRead: [
      async ({ data, req }) =>
        !!data?.id &&
        !!(await req.payload.db.findOne<{ id: string; totpSecret?: string | null }>({ collection: 'users', req, where: { id: { equals: data.id } }, select: { totpSecret: true } }))?.totpSecret,
    ],
  }
  // Payload marks its 15 seconds between reset emails on a second connection too: `mayReset` does it instead.
  // Not in the collection files: 0 there removes the column.
  for (const { auth } of [own('users'), own('accounts')]) auth.forgotPassword = { ...auth.forgotPassword, minRequestInterval: 0 }
  guardUploadLink(c.endpoints as never)
  keepCreatesOffStorage(own('student-documents') as never)
  answerBrowsers(own('student-documents') as never)
  return c
})
