'use client'

import { ConfirmationModal, PopupList, toast, useAllFormFields, useConfig, useDocumentInfo, useForm, useModal, useTranslation } from '@payloadcms/ui'
import { useEffect } from 'react'

// Shows nothing. Keeps in the form which version of the row it holds, for src/saves/openedVersion.ts. The form's own
// `updatedAt` moves with its other values (a save, "Revert to published", a reload), so the two always belong together.
// It follows the whole form: Payload fills the form again right after the first render, and drops what it does not know.
export const OpenedVersion = () => {
  const { id, data, globalSlug, setData } = useDocumentInfo()
  const [fields, dispatch] = useAllFormFields()
  const inForm = fields.updatedAt?.value as string | undefined
  const now = id || globalSlug ? (inForm ?? data?.updatedAt ?? 'none') : undefined
  useEffect(() => {
    if (now !== fields.openedVersion?.value) dispatch({ type: 'UPDATE', path: 'openedVersion', value: now })
  }, [dispatch, fields, now])
  useEffect(() => {
    // "Revert to published" tells only the form. Payload then warns the person about their own change.
    if (inForm && data?.updatedAt && inForm > data.updatedAt) setData({ ...data, updatedAt: inForm })
  }, [data, inForm, setData])
  return null
}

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
