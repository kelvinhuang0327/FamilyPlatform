import { validAccountingBackupV2 } from './valid-accounting-backup-v2.js';

export const invalidAccountingBackupV2 = {
  ...structuredClone(validAccountingBackupV2),
  domains: {
    ...structuredClone(validAccountingBackupV2.domains),
    accounting: {
      transactions: 'not-an-array',
      accountBalances: { also: 'not-an-array' },
    },
  },
};
