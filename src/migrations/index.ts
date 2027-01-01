import * as migration_20261214_084907_init from './20261214_084907_init';
import * as migration_20261215_065527_facts from './20261215_065527_facts';
import * as migration_20261215_071034_staff_settings from './20261215_071034_staff_settings';
import * as migration_20261215_072016_accounts from './20261215_072016_accounts';
import * as migration_20261215_073401_confirm_token_index from './20261215_073401_confirm_token_index';
import * as migration_20261215_074324_jobs from './20261215_074324_jobs';
import * as migration_20261215_075455_saved_items from './20261215_075455_saved_items';
import * as migration_20261217_053741_applications from './20261217_053741_applications';
import * as migration_20261217_081647_consultations_messages from './20261217_081647_consultations_messages';
import * as migration_20261217_085317_leads from './20261217_085317_leads';
import * as migration_20261217_092024_public_pages from './20261217_092024_public_pages';
import * as migration_20261218_062229_companies from './20261218_062229_companies';
import * as migration_20261218_083710_documents from './20261218_083710_documents';
import * as migration_20261221_061100_retention from './20261221_061100_retention';
import * as migration_20261221_084336_privacy_log from './20261221_084336_privacy_log';
import * as migration_20261223_061425_image_storage from './20261223_061425_image_storage';
import * as migration_20261228_050235_staff_changes from './20261228_050235_staff_changes';
import * as migration_20261228_093547_staff_screens from './20261228_093547_staff_screens';
import * as migration_20261230_125023_send_email from './20261230_125023_send_email';
import * as migration_20270101_044809_database_rules from './20270101_044809_database_rules';
import * as migration_20270101_091314_who_changed_it from './20270101_091314_who_changed_it';

export const migrations = [
  {
    up: migration_20261214_084907_init.up,
    down: migration_20261214_084907_init.down,
    name: '20261214_084907_init',
  },
  {
    up: migration_20261215_065527_facts.up,
    down: migration_20261215_065527_facts.down,
    name: '20261215_065527_facts',
  },
  {
    up: migration_20261215_071034_staff_settings.up,
    down: migration_20261215_071034_staff_settings.down,
    name: '20261215_071034_staff_settings',
  },
  {
    up: migration_20261215_072016_accounts.up,
    down: migration_20261215_072016_accounts.down,
    name: '20261215_072016_accounts',
  },
  {
    up: migration_20261215_073401_confirm_token_index.up,
    down: migration_20261215_073401_confirm_token_index.down,
    name: '20261215_073401_confirm_token_index',
  },
  {
    up: migration_20261215_074324_jobs.up,
    down: migration_20261215_074324_jobs.down,
    name: '20261215_074324_jobs',
  },
  {
    up: migration_20261215_075455_saved_items.up,
    down: migration_20261215_075455_saved_items.down,
    name: '20261215_075455_saved_items',
  },
  {
    up: migration_20261217_053741_applications.up,
    down: migration_20261217_053741_applications.down,
    name: '20261217_053741_applications',
  },
  {
    up: migration_20261217_081647_consultations_messages.up,
    down: migration_20261217_081647_consultations_messages.down,
    name: '20261217_081647_consultations_messages',
  },
  {
    up: migration_20261217_085317_leads.up,
    down: migration_20261217_085317_leads.down,
    name: '20261217_085317_leads',
  },
  {
    up: migration_20261217_092024_public_pages.up,
    down: migration_20261217_092024_public_pages.down,
    name: '20261217_092024_public_pages',
  },
  {
    up: migration_20261218_062229_companies.up,
    down: migration_20261218_062229_companies.down,
    name: '20261218_062229_companies',
  },
  {
    up: migration_20261218_083710_documents.up,
    down: migration_20261218_083710_documents.down,
    name: '20261218_083710_documents',
  },
  {
    up: migration_20261221_061100_retention.up,
    down: migration_20261221_061100_retention.down,
    name: '20261221_061100_retention',
  },
  {
    up: migration_20261221_084336_privacy_log.up,
    down: migration_20261221_084336_privacy_log.down,
    name: '20261221_084336_privacy_log',
  },
  {
    up: migration_20261223_061425_image_storage.up,
    down: migration_20261223_061425_image_storage.down,
    name: '20261223_061425_image_storage',
  },
  {
    up: migration_20261228_050235_staff_changes.up,
    down: migration_20261228_050235_staff_changes.down,
    name: '20261228_050235_staff_changes',
  },
  {
    up: migration_20261228_093547_staff_screens.up,
    down: migration_20261228_093547_staff_screens.down,
    name: '20261228_093547_staff_screens',
  },
  {
    up: migration_20261230_125023_send_email.up,
    down: migration_20261230_125023_send_email.down,
    name: '20261230_125023_send_email',
  },
  {
    up: migration_20270101_044809_database_rules.up,
    down: migration_20270101_044809_database_rules.down,
    name: '20270101_044809_database_rules',
  },
  {
    up: migration_20270101_091314_who_changed_it.up,
    down: migration_20270101_091314_who_changed_it.down,
    name: '20270101_091314_who_changed_it'
  },
];
