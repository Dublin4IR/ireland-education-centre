import config from '@payload-config'
import '@payloadcms/next/css'
import './admin.css'
import { handleServerFunctions, RootLayout } from '@payloadcms/next/layouts'
import { headers } from 'next/headers'
import type { ServerFunctionClient } from 'payload'
import type React from 'react'
import { keepAccountsOutOfAdmin } from '../../accounts/keepOutOfAdmin'
import { onlyChosen, withoutFalseAlarm } from '../../staff/formState'
import { importMap } from './admin/importMap.js'

const serverFunction: ServerFunctionClient = async function (args) {
  'use server'
  return onlyChosen(args, await handleServerFunctions({ ...withoutFalseAlarm(args), config, importMap }))
}

export default async function Layout({ children }: { children: React.ReactNode }) {
  await keepAccountsOutOfAdmin(await headers())
  return (
    <RootLayout config={config} importMap={importMap} serverFunction={serverFunction}>
      {children}
    </RootLayout>
  )
}
