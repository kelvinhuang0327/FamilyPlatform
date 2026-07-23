import type {
  AccountingAuthorizationPort,
  Clock,
} from '@family-platform/domain';
import type { AccountingMigrationRepository } from './repository.js';
import {
  createAccountingMigrationService,
  type AccountingMigrationService,
} from './service.js';

export interface AccountingMigrationApplicationDependencies {
  readonly authorization: AccountingAuthorizationPort;
  readonly repository: AccountingMigrationRepository;
  readonly clock: Clock;
}

export type AccountingMigrationApplication = AccountingMigrationService;

const requireDependency = <T>(
  value: T | undefined,
  name: string,
): T => {
  if (value === undefined || value === null) {
    throw new TypeError(`Accounting migration ${name} dependency is required.`);
  }
  return value;
};

export function createAccountingMigrationApplication(
  dependencies: AccountingMigrationApplicationDependencies,
): AccountingMigrationApplication {
  const authorization = requireDependency(dependencies?.authorization, 'authorization');
  const repository = requireDependency(dependencies?.repository, 'repository');
  const clock = requireDependency(dependencies?.clock, 'clock');

  return createAccountingMigrationService({
    authorization,
    repository,
    clock,
  });
}
