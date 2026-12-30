'use client'

import { Button, ConfirmationModal, PopupList, toast, useAllFormFields, useConfig, useDocumentInfo, useForm, useModal, useTranslation } from '@payloadcms/ui'
import { useEffect, useState } from 'react'
import { KeepUnsaved } from './KeepUnsaved'

// Shows nothing. Keeps in the form which version of the row it holds, for src/saves/openedVersion.ts. The form's own
// `updatedAt` moves with its other values (a save, "Revert to published", a reload), so the two always belong together.
// It follows the whole form: Payload fills the form again right after the first render, and drops what it does not know.
export const OpenedVersion = () => {
  const { id, collectionSlug, data, globalSlug, setData } = useDocumentInfo()
  const [fields, dispatch] = useAllFormFields()
  const inForm = fields.updatedAt?.value as string | undefined
  // A staff row also changes at every sign-in, so there it is the four fields themselves (`judgeStaff`, src/staff/rules.ts), as
  // they were stored when the page was opened or last saved.
  const staff = () => JSON.stringify([data?.name, data?.email, data?.role, data?.deactivatedAt ? new Date(data.deactivatedAt).toISOString() : null])
  const now = !id && !globalSlug ? undefined : collectionSlug === 'users' ? staff() : (inForm ?? data?.updatedAt ?? 'none')
  // At the first render Payload fills the form after this, with the very same object, so nothing would run again until somebody
  // types: a second render puts the value back. Else "Unpublish" or "Publish" on an untouched page is sent without it.
  const [second, setSecond] = useState(false)
  useEffect(() => setSecond(true), [])
  useEffect(() => {
    if (now !== fields.openedVersion?.value) dispatch({ type: 'UPDATE', path: 'openedVersion', value: now })
  }, [dispatch, fields, now, second])
  useEffect(() => {
    // "Revert to published" tells only the form. Payload then warns the person about their own change.
    if (inForm && data?.updatedAt && inForm > data.updatedAt) setData({ ...data, updatedAt: inForm })
  }, [data, inForm, setData])
  return null
}

// For staff the two come with the fields (Users.ts): Payload draws nothing around the form of one's own page, /admin/account.
export const OnStaffPage = () => (
  <>
    <OpenedVersion />
    <KeepUnsaved />
  </>
)

// Payload's own button leaves the page with the `updatedAt` of before, so the person's next save would be refused.
export const Unpublish = () => {
  const { id, collectionSlug, hasPublishedDoc, hasPublishPermission, setData, setHasPublishedDoc, setMostRecentVersionIsAutosaved, setUnpublishedVersionCount } = useDocumentInfo()
  const { getField, reset } = useForm()
  const { config } = useConfig()
  const { i18n, t } = useTranslation()
  const { toggleModal } = useModal()
  const modal = `confirm-un-publish-${id}`
  if (!hasPublishPermission || !hasPublishedDoc) return null
  const unpublish = async () => {
    const res = await fetch(`${config.routes.api}/${collectionSlug}/${id}?depth=0`, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Accept-Language': i18n.language, 'Content-Type': 'application/json' },
      body: JSON.stringify({ _status: 'draft', openedVersion: getField('openedVersion')?.value }),
    }).catch(() => null)
    const body = await res?.json().catch(() => null)
    if (!res?.ok || !body?.doc) return void toast.error(body?.errors?.[0]?.message ?? t('error:unPublishingDocument'))
    setData(body.doc)
    await reset(body.doc)
    setUnpublishedVersionCount(1)
    setMostRecentVersionIsAutosaved(false)
    setHasPublishedDoc(false)
    toast.success(t('version:unpublishedSuccessfully'))
  }
  return (
    <>
      <PopupList.Button id="action-unpublish" onClick={() => toggleModal(modal)}>
        {t('version:unpublish')}
      </PopupList.Button>
      <ConfirmationModal body={t('version:aboutToUnpublish')} confirmingLabel={t('version:unpublishing')} heading={t('version:confirmUnpublish')} modalSlug={modal} onConfirm={unpublish} />
    </>
  )
}

// Payload's own line "Status: Changed" with "Revert to published" sends the published row back without the version the page was
// opened with, so a colleague's newer draft went without a word. The same line, and the save is judged like every other one.
export const Status = () => {
  const { id, collectionSlug, docPermissions, hasPublishedDoc, incrementVersionCount, setMostRecentVersionIsAutosaved, setUnpublishedVersionCount, unpublishedVersionCount } = useDocumentInfo()
  const { getField, reset } = useForm()
  const { config } = useConfig()
  const { i18n, t } = useTranslation()
  const { toggleModal } = useModal()
  const modal = `confirm-revert-${id}`
  const status = !hasPublishedDoc ? 'draft' : unpublishedVersionCount > 0 ? 'changed' : 'published'
  const revert = async () => {
    const url = `${config.routes.api}/${collectionSlug}/${id}?depth=0`
    const headers = { 'Accept-Language': i18n.language, 'Content-Type': 'application/json' }
    const openedVersion = getField('openedVersion')?.value
    const published = await fetch(url, { credentials: 'include', headers }).catch(() => null)
    const row = await published?.json().catch(() => null)
    const res = published?.ok && row ? await fetch(url, { method: 'PATCH', credentials: 'include', headers, body: JSON.stringify({ ...row, openedVersion }) }).catch(() => null) : published
    const body = res === published ? row : await res?.json().catch(() => null)
    if (!res?.ok || !body?.doc) return void toast.error(body?.errors?.[0]?.message ?? t('error:revertingDocument'))
    await reset(body.doc)
    incrementVersionCount()
    setMostRecentVersionIsAutosaved(false)
    setUnpublishedVersionCount(0)
    toast.success(body.message)
  }
  return (
    <div className="status" title={`${t('version:status')}: ${t(`version:${status}`)}`}>
      <div className="status__value-wrap">
        <span className="status__label">{t('version:status')}: </span>
        <span className="status__value">{t(`version:${status}`)}</span>
        {docPermissions?.update && status === 'changed' && (
          <>
            {' | '}
            <Button buttonStyle="none" className="status__action" id="action-revert-to-published" onClick={() => toggleModal(modal)}>
              {t('version:revertToPublished')}
            </Button>
            <ConfirmationModal body={t('version:aboutToRevertToPublished')} confirmingLabel={t('version:reverting')} heading={t('version:confirmRevertToSaved')} modalSlug={modal} onConfirm={revert} />
          </>
        )}
      </div>
    </div>
  )
}
