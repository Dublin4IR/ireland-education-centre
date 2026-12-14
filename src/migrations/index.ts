import * as migration_20261214_084907_init from './20261214_084907_init';

export const migrations = [
  {
    up: migration_20261214_084907_init.up,
    down: migration_20261214_084907_init.down,
    name: '20261214_084907_init'
  },
];
