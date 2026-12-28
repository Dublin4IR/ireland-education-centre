import { CurrentPassword as CurrentPassword_c6933c79b78c12b93f61e9e9edd5f3be } from '../../../components/CurrentPassword'
import { ForgetPassword as ForgetPassword_6dd544ebc44094d213b3ceca618c226e } from '../../../components/ForgetPassword'
import { ResetTotpButton as ResetTotpButton_7dd8227b32b66c7f94c077a4aa0efa97 } from '../../../components/ResetTotpButton'
import { TOTPField as TOTPField_4eaf6cb33cfb75be01716613e3c9a512 } from 'payload-totp/rsc'
import { RscEntryLexicalCell as RscEntryLexicalCell_44fe37237e0ebf4470c9990d8cb7b07e } from '@payloadcms/richtext-lexical/rsc'
import { RscEntryLexicalField as RscEntryLexicalField_44fe37237e0ebf4470c9990d8cb7b07e } from '@payloadcms/richtext-lexical/rsc'
import { LexicalDiffComponent as LexicalDiffComponent_44fe37237e0ebf4470c9990d8cb7b07e } from '@payloadcms/richtext-lexical/rsc'
import { FixedToolbarFeatureClient as FixedToolbarFeatureClient_e70f5e05f09f93e00b997edb1ef0c864 } from '@payloadcms/richtext-lexical/client'
import { LinkFeatureClient as LinkFeatureClient_e70f5e05f09f93e00b997edb1ef0c864 } from '@payloadcms/richtext-lexical/client'
import { OrderedListFeatureClient as OrderedListFeatureClient_e70f5e05f09f93e00b997edb1ef0c864 } from '@payloadcms/richtext-lexical/client'
import { UnorderedListFeatureClient as UnorderedListFeatureClient_e70f5e05f09f93e00b997edb1ef0c864 } from '@payloadcms/richtext-lexical/client'
import { BoldFeatureClient as BoldFeatureClient_e70f5e05f09f93e00b997edb1ef0c864 } from '@payloadcms/richtext-lexical/client'
import { ItalicFeatureClient as ItalicFeatureClient_e70f5e05f09f93e00b997edb1ef0c864 } from '@payloadcms/richtext-lexical/client'
import { HeadingFeatureClient as HeadingFeatureClient_e70f5e05f09f93e00b997edb1ef0c864 } from '@payloadcms/richtext-lexical/client'
import { ParagraphFeatureClient as ParagraphFeatureClient_e70f5e05f09f93e00b997edb1ef0c864 } from '@payloadcms/richtext-lexical/client'
import { StatusField as StatusField_6a1b0ff87453147e9d6df3aa6aead8e7 } from '../../../components/Applications'
import { AnswersField as AnswersField_6a1b0ff87453147e9d6df3aa6aead8e7 } from '../../../components/Applications'
import { StatusFilter as StatusFilter_6a1b0ff87453147e9d6df3aa6aead8e7 } from '../../../components/Applications'
import { ConsultationsView as ConsultationsView_0087bfe10040dba05e916566946f64ad } from '../../../components/ConsultationsView'
import { MessagesView as MessagesView_32e738745c2f8654cd8cc4e4de332924 } from '../../../components/MessagesView'
import { InviteCompany as InviteCompany_fa48ea6df9c7395fb02256dbba5053b1 } from '../../../components/InviteCompany'
import { WithdrawInvite as WithdrawInvite_fa48ea6df9c7395fb02256dbba5053b1 } from '../../../components/InviteCompany'
import { CountsLink as CountsLink_4cf402bf2070d57b62510814d90073ab } from '../../../components/CountsView'
import { LeadsPrivacyLink as LeadsPrivacyLink_819a829a73ed7ec84e8e9f914e8a30a8 } from '../../../components/LeadsPrivacyView'
import { DocumentLogLink as DocumentLogLink_4996a6c8b0c604e2cb1758a7da6dcb74 } from '../../../components/DocumentLogView'
import { StoppedRunsLink as StoppedRunsLink_5f4d32128ea9aad3f707abea45196d12 } from '../../../components/StoppedRunsView'
import { TOTPProvider as TOTPProvider_4eaf6cb33cfb75be01716613e3c9a512 } from 'payload-totp/rsc'
import { TOTPSetup as TOTPSetup_4eaf6cb33cfb75be01716613e3c9a512 } from 'payload-totp/rsc'
import { TOTPVerify as TOTPVerify_4eaf6cb33cfb75be01716613e3c9a512 } from 'payload-totp/rsc'
import { CountsView as CountsView_4cf402bf2070d57b62510814d90073ab } from '../../../components/CountsView'
import { LeadsPrivacyView as LeadsPrivacyView_819a829a73ed7ec84e8e9f914e8a30a8 } from '../../../components/LeadsPrivacyView'
import { DocumentLogView as DocumentLogView_4996a6c8b0c604e2cb1758a7da6dcb74 } from '../../../components/DocumentLogView'
import { StoppedRunsView as StoppedRunsView_5f4d32128ea9aad3f707abea45196d12 } from '../../../components/StoppedRunsView'
import { CollectionCards as CollectionCards_f9c02e79a4aed9a3924487c0cd4cafb1 } from '@payloadcms/next/rsc'
import { S3ClientUploadHandler as S3ClientUploadHandler_f97aa6c64367fa259c5bc0567239ef24 } from '@payloadcms/storage-s3/client'

/** @type import('payload').ImportMap */
export const importMap = {
  "/components/CurrentPassword#CurrentPassword": CurrentPassword_c6933c79b78c12b93f61e9e9edd5f3be,
  "/components/ForgetPassword#ForgetPassword": ForgetPassword_6dd544ebc44094d213b3ceca618c226e,
  "/components/ResetTotpButton#ResetTotpButton": ResetTotpButton_7dd8227b32b66c7f94c077a4aa0efa97,
  "payload-totp/rsc#TOTPField": TOTPField_4eaf6cb33cfb75be01716613e3c9a512,
  "@payloadcms/richtext-lexical/rsc#RscEntryLexicalCell": RscEntryLexicalCell_44fe37237e0ebf4470c9990d8cb7b07e,
  "@payloadcms/richtext-lexical/rsc#RscEntryLexicalField": RscEntryLexicalField_44fe37237e0ebf4470c9990d8cb7b07e,
  "@payloadcms/richtext-lexical/rsc#LexicalDiffComponent": LexicalDiffComponent_44fe37237e0ebf4470c9990d8cb7b07e,
  "@payloadcms/richtext-lexical/client#FixedToolbarFeatureClient": FixedToolbarFeatureClient_e70f5e05f09f93e00b997edb1ef0c864,
  "@payloadcms/richtext-lexical/client#LinkFeatureClient": LinkFeatureClient_e70f5e05f09f93e00b997edb1ef0c864,
  "@payloadcms/richtext-lexical/client#OrderedListFeatureClient": OrderedListFeatureClient_e70f5e05f09f93e00b997edb1ef0c864,
  "@payloadcms/richtext-lexical/client#UnorderedListFeatureClient": UnorderedListFeatureClient_e70f5e05f09f93e00b997edb1ef0c864,
  "@payloadcms/richtext-lexical/client#BoldFeatureClient": BoldFeatureClient_e70f5e05f09f93e00b997edb1ef0c864,
  "@payloadcms/richtext-lexical/client#ItalicFeatureClient": ItalicFeatureClient_e70f5e05f09f93e00b997edb1ef0c864,
  "@payloadcms/richtext-lexical/client#HeadingFeatureClient": HeadingFeatureClient_e70f5e05f09f93e00b997edb1ef0c864,
  "@payloadcms/richtext-lexical/client#ParagraphFeatureClient": ParagraphFeatureClient_e70f5e05f09f93e00b997edb1ef0c864,
  "/components/Applications#StatusField": StatusField_6a1b0ff87453147e9d6df3aa6aead8e7,
  "/components/Applications#AnswersField": AnswersField_6a1b0ff87453147e9d6df3aa6aead8e7,
  "/components/Applications#StatusFilter": StatusFilter_6a1b0ff87453147e9d6df3aa6aead8e7,
  "/components/ConsultationsView#ConsultationsView": ConsultationsView_0087bfe10040dba05e916566946f64ad,
  "/components/MessagesView#MessagesView": MessagesView_32e738745c2f8654cd8cc4e4de332924,
  "/components/InviteCompany#InviteCompany": InviteCompany_fa48ea6df9c7395fb02256dbba5053b1,
  "/components/InviteCompany#WithdrawInvite": WithdrawInvite_fa48ea6df9c7395fb02256dbba5053b1,
  "/components/CountsView#CountsLink": CountsLink_4cf402bf2070d57b62510814d90073ab,
  "/components/LeadsPrivacyView#LeadsPrivacyLink": LeadsPrivacyLink_819a829a73ed7ec84e8e9f914e8a30a8,
  "/components/DocumentLogView#DocumentLogLink": DocumentLogLink_4996a6c8b0c604e2cb1758a7da6dcb74,
  "/components/StoppedRunsView#StoppedRunsLink": StoppedRunsLink_5f4d32128ea9aad3f707abea45196d12,
  "payload-totp/rsc#TOTPProvider": TOTPProvider_4eaf6cb33cfb75be01716613e3c9a512,
  "payload-totp/rsc#TOTPSetup": TOTPSetup_4eaf6cb33cfb75be01716613e3c9a512,
  "payload-totp/rsc#TOTPVerify": TOTPVerify_4eaf6cb33cfb75be01716613e3c9a512,
  "/components/CountsView#CountsView": CountsView_4cf402bf2070d57b62510814d90073ab,
  "/components/LeadsPrivacyView#LeadsPrivacyView": LeadsPrivacyView_819a829a73ed7ec84e8e9f914e8a30a8,
  "/components/DocumentLogView#DocumentLogView": DocumentLogView_4996a6c8b0c604e2cb1758a7da6dcb74,
  "/components/StoppedRunsView#StoppedRunsView": StoppedRunsView_5f4d32128ea9aad3f707abea45196d12,
  "@payloadcms/next/rsc#CollectionCards": CollectionCards_f9c02e79a4aed9a3924487c0cd4cafb1,
  "@payloadcms/storage-s3/client#S3ClientUploadHandler": S3ClientUploadHandler_f97aa6c64367fa259c5bc0567239ef24
}
