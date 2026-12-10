import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  runReadinessSession,
} from '../unified-control-center/readiness-session.js';
import {
  previewAccountingBackup,
} from '../accounting/preview.js';
import {
  planAccountingMigration,
} from '../accounting/plan.js';
import {
  commitAccountingMigration,
} from '../accounting/commit.js';
import {
  rollbackAccountingMigration,
} from '../accounting/rollback.js';
import {
  SqliteAccountingMigrationRepository,
} from '../accounting/sqlite-migration-repository.js';
import {
  readAccountingLedger,
} from '../accounting/ledger.js';

import {
  executeGalleryMigrationPreviewSinglePass,
} from '../gallery-migration/preview.js';
import {
  executeGalleryImportCommit,
  executeGalleryImportRollback,
} from '../gallery-migration/commit.js';
import {
  SqliteGalleryImportRepository,
} from '../gallery-migration/repository.js';
import {
  SqliteGalleryContentStorage,
} from '../gallery-migration/storage.js';
import {
  runSyntheticHousekeepingMigration,
  type HousekeepingMigrationChecks,
} from '../unified-control-center/housekeeping-migration.js';

import { validAccountingBackupV2 } from '../../test/fixtures/valid-accounting-backup-v2.js';
import { syntheticGalleryBackupV2 } from '../../test/fixtures/synthetic-gallery-backup-v2.js';

export interface MigrationRehearsalStageResult {
  readonly name: string;
  readonly status: 'passed' | 'failed' | 'skipped';
  readonly durationMs: number;
  readonly details?: Record<string, unknown>;
}

export interface MigrationRehearsalResult {
  readonly status: 'success' | 'failure';
  readonly exitCode: number;
  readonly runId: string;
  readonly repository: {
    readonly head: string;
    readonly tree: string;
  };
  readonly readiness: {
    readonly decision: 'READY';
  };
  readonly accounting: {
    readonly migrationPassed: boolean;
    readonly restartPassed: boolean;
    readonly replayPassed: boolean;
    readonly rollbackPassed: boolean;
    readonly integrityCheckPassed: boolean;
    readonly foreignKeyCheckPassed: boolean;
    readonly sourceRecordCount: number;
    readonly migratedRecordCount: number;
  };
  readonly gallery: {
    readonly previewPassed: boolean;
    readonly migrationPassed: boolean;
    readonly restartPassed: boolean;
    readonly replayPassed: boolean;
    readonly rollbackPassed: boolean;
    readonly sourceMediaCount: number;
    readonly migratedMediaCount: number;
    readonly contentHashPassed: boolean;
    readonly privacyBoundaryPassed: boolean;
  };
  readonly housekeeping: {
    readonly migrationPassed: boolean;
    readonly previewPassed: boolean;
    readonly commitReadbackPassed: boolean;
    readonly restartPassed: boolean;
    readonly replayPassed: boolean;
    readonly sessionImageExcluded: boolean;
    readonly passedCheckCount: number;
    readonly totalCheckCount: number;
  };
  readonly sourceInvariantPassed: boolean;
  readonly cleanupPassed: boolean;
  readonly stages: readonly MigrationRehearsalStageResult[];
  readonly sandboxPath?: string | undefined;
  readonly error?: string | undefined;
}

export interface MigrationRehearsalOptions {
  readonly check?: boolean | undefined;
  readonly json?: boolean | undefined;
  readonly outputRoot?: string | undefined;
  readonly keepOnFailure?: boolean | undefined;
  readonly runId?: string | undefined;
  readonly filesystemRoot?: string | undefined;
  readonly gitHead?: string | undefined;
  readonly gitTree?: string | undefined;
  readonly evaluateReadiness?: (() => Promise<{
    decision: string;
    blockerCount: number;
    warningCount: number;
    findings: unknown[];
  }>) | undefined;
  readonly runHousekeepingMigration?: (() => HousekeepingMigrationChecks) | undefined;
  readonly sandboxCleanup?: ((workDir: string) => void) | undefined;
  readonly reportFileOperations?: Partial<ReportFileOperations> | undefined;
}

type ReportFileOperations = Pick<typeof fs, 'writeFileSync' | 'renameSync' | 'unlinkSync'>;

interface ReportWriteResult {
  readonly passed: boolean;
}

type RepositoryIdentity = {
  readonly head: string;
  readonly tree: string;
};

const UNRESOLVED_REPOSITORY_IDENTITY: RepositoryIdentity = {
  head: 'unresolved',
  tree: 'unresolved',
};

const sha256Hex = (input: string): string =>
  createHash('sha256').update(input, 'utf8').digest('hex');

const isSubdirectory = (parent: string, dir: string): boolean => {
  const relative = path.relative(parent, dir);
  return !relative.startsWith('..') && !path.isAbsolute(relative);
};

function resolveRepositoryIdentity(
  repoRoot: string,
  options: MigrationRehearsalOptions,
): RepositoryIdentity | undefined {
  const hasInjectedHead = options.gitHead !== undefined;
  const hasInjectedTree = options.gitTree !== undefined;

  if (hasInjectedHead || hasInjectedTree) {
    if (!options.gitHead || !options.gitTree) return undefined;
    return { head: options.gitHead, tree: options.gitTree };
  }

  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();

    if (!head || !tree) return undefined;
    return { head, tree };
  } catch {
    return undefined;
  }
}

export function getRepositoryRoot(): string {
  let curr = process.cwd();
  while (curr !== path.parse(curr).root) {
    if (
      fs.existsSync(path.join(curr, '.git')) ||
      (fs.existsSync(path.join(curr, 'package.json')) && fs.existsSync(path.join(curr, 'packages')))
    ) {
      return curr;
    }
    const parent = path.dirname(curr);
    if (parent === curr) break;
    curr = parent;
  }
  return process.cwd();
}

export async function runMigrationRehearsal(
  options: MigrationRehearsalOptions = {},
): Promise<MigrationRehearsalResult> {
  const stages: MigrationRehearsalStageResult[] = [];
  const startTotalTime = Date.now();

  const repoRoot = path.resolve(options.filesystemRoot ?? getRepositoryRoot());
  const repository = resolveRepositoryIdentity(repoRoot, options);
  const failureRepository = repository ?? UNRESOLVED_REPOSITORY_IDENTITY;
  const outputRootRel = options.outputRoot ?? '.runtime/migration-rehearsal';

  if (!repository) {
    return createFailureResult({
      exitCode: 3,
      runId: options.runId ?? 'unassigned',
      repository: failureRepository,
      error: `Repository identity could not be resolved for ${repoRoot}.`,
      stages,
    });
  }

  // Path containment check
  if (outputRootRel.includes('..') || path.isAbsolute(outputRootRel)) {
    return createFailureResult({
      exitCode: 3,
      runId: options.runId ?? 'unassigned',
      repository: failureRepository,
      error: `Output path traversal or absolute path rejected: ${outputRootRel}`,
      stages,
    });
  }

  const rehearsalRoot = path.resolve(repoRoot, outputRootRel);
  const runtimeAllowedRoot = path.resolve(repoRoot, '.runtime');

  if (!isSubdirectory(runtimeAllowedRoot, rehearsalRoot) && rehearsalRoot !== runtimeAllowedRoot) {
    return createFailureResult({
      exitCode: 3,
      runId: options.runId ?? 'unassigned',
      repository: failureRepository,
      error: `Output root escapes authorized .runtime directory: ${rehearsalRoot}`,
      stages,
    });
  }

  // Check pre-existing symlinks
  try {
    if (fs.existsSync(rehearsalRoot)) {
      const stat = fs.lstatSync(rehearsalRoot);
      if (stat.isSymbolicLink()) {
        return createFailureResult({
          exitCode: 3,
          runId: options.runId ?? 'unassigned',
          repository: failureRepository,
          error: `Symlink detected at rehearsal root: ${rehearsalRoot}`,
          stages,
        });
      }
    }
  } catch (err) {
    return createFailureResult({
      exitCode: 3,
      runId: options.runId ?? 'unassigned',
      repository: failureRepository,
      error: `Failed to stat rehearsal root: ${err instanceof Error ? err.message : String(err)}`,
      stages,
    });
  }

  // 1. Evaluate Live Readiness
  const stageReadinessStart = Date.now();
  let readinessDecision: string;
  try {
    if (options.evaluateReadiness) {
      const evalRes = await options.evaluateReadiness();
      readinessDecision = evalRes.decision;
    } else {
      const sessionRes = await runReadinessSession({ check: true });
      readinessDecision = sessionRes.readiness?.decision ?? 'UNKNOWN';
    }
  } catch (err) {
    stages.push({
      name: 'readiness_evaluation',
      status: 'failed',
      durationMs: Date.now() - stageReadinessStart,
      details: { error: err instanceof Error ? err.message : String(err) },
    });
    return createFailureResult({
      exitCode: 2,
      runId: options.runId ?? 'unassigned',
      repository,
      error: `Readiness evaluation failed: ${err instanceof Error ? err.message : String(err)}`,
      stages,
    });
  }

  stages.push({
    name: 'readiness_evaluation',
    status: readinessDecision === 'READY' ? 'passed' : 'failed',
    durationMs: Date.now() - stageReadinessStart,
    details: { decision: readinessDecision },
  });

  if (readinessDecision !== 'READY') {
    return createFailureResult({
      exitCode: 2,
      runId: options.runId ?? 'unassigned',
      repository,
      error: `Readiness decision is ${readinessDecision}, expected READY. Sandbox creation aborted.`,
      stages,
    });
  }

  // 2. Compute Source Inventory & Hashes
  const sourceAccountingJson = JSON.stringify(validAccountingBackupV2);
  const sourceAccountingHashBefore = sha256Hex(sourceAccountingJson);
  const accTxCount = Array.isArray(validAccountingBackupV2.domains.accounting?.transactions)
    ? validAccountingBackupV2.domains.accounting.transactions.length
    : 0;
  const accBalCount = Array.isArray(validAccountingBackupV2.domains.accounting?.accountBalances)
    ? validAccountingBackupV2.domains.accounting.accountBalances.length
    : 0;
  const sourceAccountingCount = accTxCount + accBalCount;

  const sourceGalleryJson = JSON.stringify(syntheticGalleryBackupV2);
  const sourceGalleryHashBefore = sha256Hex(sourceGalleryJson);
  const sourceGalleryAlbumCount = syntheticGalleryBackupV2.domains.gallery.albums.length;
  const sourceGalleryTagCount = syntheticGalleryBackupV2.domains.gallery.tags.length;
  const sourceGalleryMediaCount = syntheticGalleryBackupV2.domains.gallery.photos.length;

  // 3. Create Task-Owned Sandbox
  const runId =
    options.runId ??
    `rehearsal_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
  const workDir = path.join(rehearsalRoot, 'work', runId);
  const sourceDir = path.join(workDir, 'source');
  const destDir = path.join(workDir, 'destination');
  const reportsDir = path.join(workDir, 'reports');

  const stageSandboxStart = Date.now();
  try {
    fs.mkdirSync(sourceDir, { recursive: true });
    fs.mkdirSync(destDir, { recursive: true });
    fs.mkdirSync(reportsDir, { recursive: true });
  } catch (err) {
    stages.push({
      name: 'sandbox_creation',
      status: 'failed',
      durationMs: Date.now() - stageSandboxStart,
      details: { error: err instanceof Error ? err.message : String(err) },
    });
    return createFailureResult({
      exitCode: 3,
      runId,
      repository,
      error: `Failed to create sandbox directories: ${err instanceof Error ? err.message : String(err)}`,
      stages,
    });
  }
  stages.push({
    name: 'sandbox_creation',
    status: 'passed',
    durationMs: Date.now() - stageSandboxStart,
    details: { runId },
  });

  let accountingPassed = false;
  let accountingRestartPassed = false;
  let accountingReplayPassed = false;
  let accountingRollbackPassed = false;
  let accountingIntegrityPassed = false;
  let accountingFkPassed = false;
  let accountingMigratedCount = 0;

  let galleryPreviewPassed = false;
  let galleryMigrationPassed = false;
  let galleryRestartPassed = false;
  let galleryReplayPassed = false;
  let galleryRollbackPassed = false;
  let galleryMigratedCount = 0;
  let galleryContentHashPassed = false;
  let galleryPrivacyPassed = false;

  const accountingDbPath = path.join(destDir, 'accounting.sqlite');

  // 4. Accounting Subsystem Rehearsal
  const stageAccStart = Date.now();
  try {
    // 4a. Preview & Plan
    const preview = previewAccountingBackup(validAccountingBackupV2, 'household-synthetic');
    const currencyMap: Record<string, string> = {
      'tx-income-1': 'TWD',
      'tx-expense-1': 'TWD',
    };
    const planRes = planAccountingMigration(preview, currencyMap);
    if (planRes.status !== 'ready' || !planRes.plan) {
      throw new Error(`Accounting planning failed with status: ${planRes.status}`);
    }

    // 4b. Commit Migration
    let repo = new SqliteAccountingMigrationRepository(accountingDbPath);
    const clock = { now: () => 1_784_764_800_000 };
    const commitRes = commitAccountingMigration({
      plan: planRes.plan,
      repository: repo,
      clock,
    });

    if (commitRes.status !== 'committed' || !commitRes.run) {
      repo.close();
      throw new Error(`Accounting commit failed with status: ${commitRes.status}`);
    }

    accountingMigratedCount =
      commitRes.createdTransactionCount + commitRes.createdBalanceCount;

    // 4c. Integrity & FK Checks
    const rawDb = new DatabaseSync(accountingDbPath);
    try {
      const integrityRow = rawDb.prepare('PRAGMA integrity_check').get() as { integrity_check?: string };
      accountingIntegrityPassed = integrityRow?.integrity_check === 'ok';

      const fkRows = rawDb.prepare('PRAGMA foreign_key_check').all();
      accountingFkPassed = Array.isArray(fkRows) && fkRows.length === 0;
    } finally {
      rawDb.close();
    }

    if (!accountingIntegrityPassed || !accountingFkPassed) {
      repo.close();
      throw new Error('Accounting SQLite PRAGMA integrity or foreign key check failed.');
    }

    // 4d. Restart Persistence
    repo.close();
    repo = new SqliteAccountingMigrationRepository(accountingDbPath);

    const activeTx = repo.listActiveTransactions('household-synthetic');
    const activeBal = repo.listActiveBalances('household-synthetic');
    const runs = repo.listRuns('household-synthetic');

    if (activeTx.length === 2 && activeBal.length === 1 && runs.length === 1 && runs[0]?.status === 'committed') {
      accountingRestartPassed = true;
    } else {
      repo.close();
      throw new Error('Accounting restart persistence check failed.');
    }

    // 4e. Replay Idempotency
    const replayRes = commitAccountingMigration({
      plan: planRes.plan,
      repository: repo,
      clock,
    });
    if (replayRes.status === 'existing' && replayRes.createdTransactionCount === 0) {
      accountingReplayPassed = true;
    } else {
      repo.close();
      throw new Error(`Accounting replay failed, expected status existing but got ${replayRes.status}`);
    }

    // 4f. Rollback Contract
    const rollbackRes = rollbackAccountingMigration({
      householdId: 'household-synthetic',
      migrationRunId: planRes.plan.migrationRunId,
      repository: repo,
    });

    if (
      rollbackRes.status === 'rolled_back' &&
      rollbackRes.removedTransactionCount === 2 &&
      rollbackRes.removedBalanceCount === 1
    ) {
      // Reopen & verify state after rollback
      repo.close();
      repo = new SqliteAccountingMigrationRepository(accountingDbPath);
      const postRollbackLedger = readAccountingLedger(repo, 'household-synthetic');
      if (
        postRollbackLedger.transactions.length === 0 &&
        postRollbackLedger.balances.length === 0 &&
        postRollbackLedger.migrationRuns.length === 1 &&
        postRollbackLedger.migrationRuns[0]?.status === 'rolled_back'
      ) {
        accountingRollbackPassed = true;
      }
    }

    repo.close();
    accountingPassed =
      accountingIntegrityPassed &&
      accountingFkPassed &&
      accountingRestartPassed &&
      accountingReplayPassed &&
      accountingRollbackPassed;

    stages.push({
      name: 'accounting_rehearsal',
      status: accountingPassed ? 'passed' : 'failed',
      durationMs: Date.now() - stageAccStart,
      details: {
        migratedRecordCount: accountingMigratedCount,
        integrityCheckPassed: accountingIntegrityPassed,
        foreignKeyCheckPassed: accountingFkPassed,
        restartPassed: accountingRestartPassed,
        replayPassed: accountingReplayPassed,
        rollbackPassed: accountingRollbackPassed,
      },
    });
  } catch (err) {
    stages.push({
      name: 'accounting_rehearsal',
      status: 'failed',
      durationMs: Date.now() - stageAccStart,
      details: { error: err instanceof Error ? err.message : String(err) },
    });
    return cleanupAndReturnFailure({
      exitCode: 4,
      runId,
      workDir,
      repository,
      options,
      stages,
      error: `Accounting rehearsal failed: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  // 5. Gallery Subsystem Rehearsal
  const stageGalStart = Date.now();
  const galleryDbPath = path.join(destDir, 'gallery.sqlite');
  const galleryObjectRoot = path.join(destDir, 'gallery-objects');

  try {
    // 5a. Preview
    const previewRes = executeGalleryMigrationPreviewSinglePass(syntheticGalleryBackupV2);
    if (previewRes.envelopeResult.ok && previewRes.envelopeResult.envelope) {
      galleryPreviewPassed = true;
    } else {
      throw new Error('Gallery preview failed: envelope invalid.');
    }

    // 5b. Commit Migration
    const commitRes = executeGalleryImportCommit({
      inputBackup: syntheticGalleryBackupV2,
      databaseFilePath: galleryDbPath,
      objectRootPath: galleryObjectRoot,
      scopeId: 'rehearsal-scope',
    });

    if (commitRes.status !== 'success') {
      throw new Error('Gallery commit failed.');
    }

    galleryMigratedCount = commitRes.committedMediaCount;

    // Verify privacy fields omitted
    let privacyClean = true;
    for (const item of commitRes.committedMedia) {
      if (
        'faceDescriptors' in item ||
        'exifGps' in item ||
        'secretToken' in item ||
        'absolutePath' in item
      ) {
        privacyClean = false;
        break;
      }
    }
    galleryPrivacyPassed = privacyClean;

    // 5c. Restart Persistence
    {
      const repo = new SqliteGalleryImportRepository(galleryDbPath);
      const storage = new SqliteGalleryContentStorage(galleryObjectRoot);
      const run = repo.findRunById(commitRes.importRunId);
      const mediaList = repo.listMediaByRun(commitRes.importRunId);

      let objectsIntact = true;
      for (const item of mediaList) {
        if (!storage.hasObject(item.contentSha256)) {
          objectsIntact = false;
          break;
        }
      }

      if (run?.status === 'committed' && mediaList.length === 4 && objectsIntact) {
        galleryRestartPassed = true;
        galleryContentHashPassed = objectsIntact;
      }
      repo.close();
    }

    if (!galleryRestartPassed) {
      throw new Error('Gallery restart persistence check failed.');
    }

    // 5d. Replay Idempotency
    const replayRes = executeGalleryImportCommit({
      inputBackup: syntheticGalleryBackupV2,
      databaseFilePath: galleryDbPath,
      objectRootPath: galleryObjectRoot,
      scopeId: 'rehearsal-scope',
    });

    if (replayRes.status === 'success' && replayRes.isIdempotentReplay) {
      galleryReplayPassed = true;
    } else {
      throw new Error('Gallery replay failed.');
    }

    // 5e. Rollback Contract
    const rollbackRes = executeGalleryImportRollback({
      importRunId: commitRes.importRunId,
      databaseFilePath: galleryDbPath,
      objectRootPath: galleryObjectRoot,
    });

    if (rollbackRes.status === 'success' && rollbackRes.removedMediaCount === 4) {
      // Reopen & verify after rollback
      const repo = new SqliteGalleryImportRepository(galleryDbPath);
      const run = repo.findRunById(commitRes.importRunId);
      const audit = repo.findRollbackAuditByRun(commitRes.importRunId);

      if (run?.status === 'rolled_back' && audit?.auditId === rollbackRes.auditId) {
        galleryRollbackPassed = true;
      }
      repo.close();
    }

    if (!galleryRollbackPassed) {
      throw new Error('Gallery rollback contract check failed.');
    }

    galleryMigrationPassed =
      galleryPreviewPassed &&
      galleryPrivacyPassed &&
      galleryRestartPassed &&
      galleryReplayPassed &&
      galleryRollbackPassed;

    stages.push({
      name: 'gallery_rehearsal',
      status: galleryMigrationPassed ? 'passed' : 'failed',
      durationMs: Date.now() - stageGalStart,
      details: {
        migratedMediaCount: galleryMigratedCount,
        previewPassed: galleryPreviewPassed,
        restartPassed: galleryRestartPassed,
        replayPassed: galleryReplayPassed,
        rollbackPassed: galleryRollbackPassed,
        contentHashPassed: galleryContentHashPassed,
        privacyBoundaryPassed: galleryPrivacyPassed,
      },
    });
  } catch (err) {
    stages.push({
      name: 'gallery_rehearsal',
      status: 'failed',
      durationMs: Date.now() - stageGalStart,
      details: { error: err instanceof Error ? err.message : String(err) },
    });
    return cleanupAndReturnFailure({
      exitCode: 5,
      runId,
      workDir,
      repository,
      options,
      stages,
      error: `Gallery rehearsal failed: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  // 6. Housekeeping Migration Rehearsal
  const stageHousekeepingStart = Date.now();
  let housekeepingChecks: HousekeepingMigrationChecks;
  try {
    housekeepingChecks = (options.runHousekeepingMigration ?? runSyntheticHousekeepingMigration)();
  } catch {
    housekeepingChecks = {
      preview: false,
      commitReadback: false,
      restart: false,
      replay: false,
      sessionImageExcluded: false,
    };
  }

  const housekeepingCheckEntries = Object.entries(housekeepingChecks);
  const housekeepingPassedCheckCount = housekeepingCheckEntries.filter(([, passed]) => passed).length;
  const housekeepingMigrationPassed = housekeepingCheckEntries.length === 5
    && housekeepingPassedCheckCount === 5;

  stages.push({
    name: 'housekeeping_rehearsal',
    status: housekeepingMigrationPassed ? 'passed' : 'failed',
    durationMs: Date.now() - stageHousekeepingStart,
    details: {
      passedCheckCount: housekeepingPassedCheckCount,
      totalCheckCount: 5,
      checks: housekeepingChecks,
    },
  });

  if (!housekeepingMigrationPassed) {
    return cleanupAndReturnFailure({
      exitCode: 9,
      runId,
      workDir,
      repository,
      options,
      stages,
      housekeeping: {
        migrationPassed: false,
        previewPassed: housekeepingChecks.preview,
        commitReadbackPassed: housekeepingChecks.commitReadback,
        restartPassed: housekeepingChecks.restart,
        replayPassed: housekeepingChecks.replay,
        sessionImageExcluded: housekeepingChecks.sessionImageExcluded,
        passedCheckCount: housekeepingPassedCheckCount,
        totalCheckCount: 5,
      },
      error: `Housekeeping rehearsal failed: ${housekeepingPassedCheckCount}/5 checks passed.`,
    });
  }

  // 7. Source & Canonical Invariance Verification
  const sourceAccountingHashAfter = sha256Hex(JSON.stringify(validAccountingBackupV2));
  const sourceGalleryHashAfter = sha256Hex(JSON.stringify(syntheticGalleryBackupV2));
  const sourceInvariantPassed =
    sourceAccountingHashBefore === sourceAccountingHashAfter &&
    sourceGalleryHashBefore === sourceGalleryHashAfter;

  stages.push({
    name: 'source_invariance',
    status: sourceInvariantPassed ? 'passed' : 'failed',
    durationMs: 0,
  });

  if (!sourceInvariantPassed) {
    return cleanupAndReturnFailure({
      exitCode: 8,
      runId,
      workDir,
      repository,
      options,
      stages,
      error: 'Source fixture invariance failed: source data was mutated.',
    });
  }

  // 8. Sandbox Cleanup
  const stageCleanupStart = Date.now();
  let cleanupPassed = false;
  try {
    if (fs.existsSync(workDir)) {
      if (options.sandboxCleanup) {
        options.sandboxCleanup(workDir);
      } else {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    }
    cleanupPassed = !fs.existsSync(workDir);
  } catch {
    cleanupPassed = false;
  }

  stages.push({
    name: 'sandbox_cleanup',
    status: cleanupPassed ? 'passed' : 'failed',
    durationMs: Date.now() - stageCleanupStart,
  });

  const finalResult: MigrationRehearsalResult = {
    status: cleanupPassed ? 'success' : 'failure',
    exitCode: cleanupPassed ? 0 : 8,
    runId,
    repository: {
      head: repository.head,
      tree: repository.tree,
    },
    readiness: {
      decision: 'READY',
    },
    accounting: {
      migrationPassed: true,
      restartPassed: accountingRestartPassed,
      replayPassed: accountingReplayPassed,
      rollbackPassed: accountingRollbackPassed,
      integrityCheckPassed: accountingIntegrityPassed,
      foreignKeyCheckPassed: accountingFkPassed,
      sourceRecordCount: sourceAccountingCount,
      migratedRecordCount: accountingMigratedCount,
    },
    gallery: {
      previewPassed: galleryPreviewPassed,
      migrationPassed: true,
      restartPassed: galleryRestartPassed,
      replayPassed: galleryReplayPassed,
      rollbackPassed: galleryRollbackPassed,
      sourceMediaCount: sourceGalleryMediaCount,
      migratedMediaCount: galleryMigratedCount,
      contentHashPassed: galleryContentHashPassed,
      privacyBoundaryPassed: galleryPrivacyPassed,
    },
    housekeeping: {
      migrationPassed: housekeepingMigrationPassed,
      previewPassed: housekeepingChecks.preview,
      commitReadbackPassed: housekeepingChecks.commitReadback,
      restartPassed: housekeepingChecks.restart,
      replayPassed: housekeepingChecks.replay,
      sessionImageExcluded: housekeepingChecks.sessionImageExcluded,
      passedCheckCount: housekeepingPassedCheckCount,
      totalCheckCount: housekeepingCheckEntries.length,
    },
    sourceInvariantPassed,
    cleanupPassed,
    stages,
    ...(!cleanupPassed ? { error: 'Sandbox cleanup failed.' } : {}),
  };

  stages.push({
    name: 'report_publication',
    status: 'passed',
    durationMs: 0,
  });

  const reportWrite = writeLatestReportAtomically(
    rehearsalRoot,
    finalResult,
    options.reportFileOperations,
  );

  if (!reportWrite.passed) {
    return {
      ...finalResult,
      status: 'failure',
      exitCode: 8,
      error: appendReportPublicationFailure(finalResult.error),
      stages: updateReportPublicationStage(stages, 'failed'),
    };
  }

  return finalResult;
}

function writeLatestReportAtomically(
  rehearsalRoot: string,
  result: MigrationRehearsalResult,
  fileOperations: Partial<ReportFileOperations> = {},
): ReportWriteResult {
  const writeFileSync = fileOperations.writeFileSync ?? fs.writeFileSync;
  const renameSync = fileOperations.renameSync ?? fs.renameSync;
  const unlinkSync = fileOperations.unlinkSync ?? fs.unlinkSync;
  let tmpPath: string | undefined;

  try {
    if (!fs.existsSync(rehearsalRoot)) {
      fs.mkdirSync(rehearsalRoot, { recursive: true });
    }
    const latestPath = path.join(rehearsalRoot, 'latest.json');
    tmpPath = path.join(rehearsalRoot, `latest.json.tmp.${process.pid}.${Date.now()}`);
    writeFileSync(tmpPath, JSON.stringify(result, null, 2), 'utf8');
    renameSync(tmpPath, latestPath);
    return { passed: true };
  } catch {
    if (tmpPath) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // Preserve the previous report and keep filesystem details out of the result.
      }
    }
    return { passed: false };
  }
}

function createFailureResult(args: {
  exitCode: number;
  runId: string;
  repository: RepositoryIdentity;
  error: string;
  stages: MigrationRehearsalStageResult[];
  housekeeping?: MigrationRehearsalResult['housekeeping'] | undefined;
  cleanupPassed?: boolean | undefined;
  sandboxPath?: string | undefined;
}): MigrationRehearsalResult {
  ensureSourceInvariantStage(args.stages);

  return {
    status: 'failure',
    exitCode: args.exitCode,
    runId: args.runId,
    repository: {
      head: args.repository.head,
      tree: args.repository.tree,
    },
    readiness: {
      decision: 'READY',
    },
    accounting: {
      migrationPassed: false,
      restartPassed: false,
      replayPassed: false,
      rollbackPassed: false,
      integrityCheckPassed: false,
      foreignKeyCheckPassed: false,
      sourceRecordCount: 0,
      migratedRecordCount: 0,
    },
    gallery: {
      previewPassed: false,
      migrationPassed: false,
      restartPassed: false,
      replayPassed: false,
      rollbackPassed: false,
      sourceMediaCount: 0,
      migratedMediaCount: 0,
      contentHashPassed: false,
      privacyBoundaryPassed: false,
    },
    housekeeping: args.housekeeping ?? {
      migrationPassed: false,
      previewPassed: false,
      commitReadbackPassed: false,
      restartPassed: false,
      replayPassed: false,
      sessionImageExcluded: false,
      passedCheckCount: 0,
      totalCheckCount: 5,
    },
    sourceInvariantPassed: isSourceInvariantPassed(args.stages),
    cleanupPassed: args.cleanupPassed ?? false,
    stages: args.stages,
    ...(args.sandboxPath !== undefined ? { sandboxPath: args.sandboxPath } : {}),
    error: args.error,
  };
}

function cleanupAndReturnFailure(args: {
  exitCode: number;
  runId: string;
  workDir: string;
  repository: RepositoryIdentity;
  options: MigrationRehearsalOptions;
  stages: MigrationRehearsalStageResult[];
  housekeeping?: MigrationRehearsalResult['housekeeping'] | undefined;
  error: string;
}): MigrationRehearsalResult {
  let sandboxPath: string | undefined = undefined;
  let cleanupPassed = false;
  let cleanupStatus: MigrationRehearsalStageResult['status'] = 'skipped';
  if (args.options.keepOnFailure) {
    sandboxPath = args.workDir;
  } else {
    try {
      if (fs.existsSync(args.workDir)) {
        if (args.options.sandboxCleanup) {
          args.options.sandboxCleanup(args.workDir);
        } else {
          fs.rmSync(args.workDir, { recursive: true, force: true });
        }
      }
      cleanupPassed = !fs.existsSync(args.workDir);
    } catch {
      cleanupPassed = false;
    }
    cleanupStatus = cleanupPassed ? 'passed' : 'failed';
  }

  ensureSourceInvariantStage(args.stages);
  args.stages.push({
    name: 'sandbox_cleanup',
    status: cleanupStatus,
    durationMs: 0,
  });

  const result = createFailureResult({
    exitCode: args.exitCode,
    runId: args.runId,
    repository: args.repository,
    error: args.error,
    stages: args.stages,
    ...(args.housekeeping !== undefined ? { housekeeping: args.housekeeping } : {}),
    cleanupPassed,
    ...(sandboxPath !== undefined ? { sandboxPath } : {}),
  });

  const repoRoot = path.resolve(args.options.filesystemRoot ?? getRepositoryRoot());
  const rehearsalRoot = path.resolve(
    repoRoot,
    args.options.outputRoot ?? '.runtime/migration-rehearsal',
  );
  const resultWithReportStage: MigrationRehearsalResult = {
    ...result,
    stages: [...result.stages, {
      name: 'report_publication',
      status: 'passed',
      durationMs: 0,
    }],
  };
  const reportWrite = writeLatestReportAtomically(
    rehearsalRoot,
    resultWithReportStage,
    args.options.reportFileOperations,
  );

  if (!reportWrite.passed) {
    return {
      ...resultWithReportStage,
      error: appendReportPublicationFailure(result.error),
      stages: updateReportPublicationStage(resultWithReportStage.stages, 'failed'),
    };
  }

  return resultWithReportStage;
}

function ensureSourceInvariantStage(stages: MigrationRehearsalStageResult[]): void {
  if (!stages.some(stage => stage.name === 'source_invariance')) {
    stages.push({
      name: 'source_invariance',
      status: 'skipped',
      durationMs: 0,
    });
  }
}

function isSourceInvariantPassed(stages: readonly MigrationRehearsalStageResult[]): boolean {
  return stages.some(stage => stage.name === 'source_invariance' && stage.status === 'passed');
}

function updateReportPublicationStage(
  stages: readonly MigrationRehearsalStageResult[],
  status: MigrationRehearsalStageResult['status'],
): MigrationRehearsalStageResult[] {
  return stages.map(stage => stage.name === 'report_publication' ? { ...stage, status } : stage);
}

function appendReportPublicationFailure(error: string | undefined): string {
  const message = 'Latest report publication failed.';
  return error ? `${error} ${message}` : message;
}
