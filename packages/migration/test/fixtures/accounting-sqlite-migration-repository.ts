import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { after } from 'node:test';
import { SqliteAccountingMigrationRepository } from '../../src/index.js';

export const SQLITE_ACCOUNTING_TEST_ROOT = mkdtempSync(join(tmpdir(), 'fp2-b014-sqlite-db-'));

after(async () => {
  await rm(SQLITE_ACCOUNTING_TEST_ROOT, { force: true, recursive: true });
});

export interface SqliteAccountingRepositoryFixture {
  readonly databasePath: string;
  openRepository(): SqliteAccountingMigrationRepository;
}

export async function createSqliteAccountingRepositoryFixture(
  testContext: TestContext,
): Promise<SqliteAccountingRepositoryFixture> {
  await mkdir(SQLITE_ACCOUNTING_TEST_ROOT, { recursive: true });
  const directory = await mkdtemp(join(SQLITE_ACCOUNTING_TEST_ROOT, 'case-'));
  const repositories = new Set<SqliteAccountingMigrationRepository>();

  testContext.after(async () => {
    for (const repository of repositories) repository.close();
    await rm(directory, { force: true, recursive: true });
  });

  return {
    databasePath: join(directory, 'accounting.sqlite'),
    openRepository() {
      const repository = new SqliteAccountingMigrationRepository(
        join(directory, 'accounting.sqlite'),
      );
      repositories.add(repository);
      return repository;
    },
  };
}
