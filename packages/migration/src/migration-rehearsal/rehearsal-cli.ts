import {
  runMigrationRehearsal,
  type MigrationRehearsalOptions,
  type MigrationRehearsalResult,
} from './rehearsal.js';

export interface RehearsalCliArgs {
  readonly check: boolean;
  readonly json: boolean;
  readonly keepOnFailure: boolean;
  readonly outputRoot?: string | undefined;
  readonly help: boolean;
}

export function parseRehearsalCliArgs(args: readonly string[]): RehearsalCliArgs {
  let check = false;
  let json = false;
  let keepOnFailure = false;
  let help = false;
  let outputRoot: string | undefined = undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg) continue;

    if (arg === '--check') {
      check = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--keep-on-failure') {
      keepOnFailure = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--output-root') {
      const next = args[++i];
      if (next) outputRoot = next;
    } else if (arg.startsWith('--output-root=')) {
      const parts = arg.split('=');
      if (parts[1]) outputRoot = parts[1];
    }
  }

  return { check, json, keepOnFailure, outputRoot, help };
}

export function printRehearsalHelp(): void {
  console.log(`
Family Migration Control Center - Isolated End-to-End Migration Rehearsal

Usage:
  npm run migration:rehearse [-- [options]]

Options:
  --check               Execute end-to-end sandbox rehearsal and report results.
  --json                Output machine-readable JSON to stdout only (no decorative logs).
  --keep-on-failure     Retain current run sandbox directory on failure for diagnosis.
  --output-root <dir>   Relative directory path under .runtime for rehearsal output (default: .runtime/migration-rehearsal).
  --help, -h            Show this help text.

Exit Codes:
  0 = Rehearsal complete (all checks passed)
  2 = Runtime or readiness preflight failure (e.g. readiness decision is not READY)
  3 = Sandbox boundary or setup failure (path traversal or symlink escape)
  4 = Accounting rehearsal failure
  5 = Gallery rehearsal failure
  6 = Replay / idempotency failure
  7 = Rollback / restart persistence failure
  8 = Cleanup / report / internal failure
  9 = Housekeeping rehearsal failure
`);
}

export function formatHumanRehearsalOutput(result: MigrationRehearsalResult): string {
  const lines: string[] = [];
  lines.push('============================================================');
  lines.push('  Family Migration Control Center - Migration Rehearsal');
  lines.push('============================================================');
  lines.push(`Run ID:      ${result.runId}`);
  lines.push(`Status:      ${result.status.toUpperCase()}`);
  lines.push(`Exit Code:   ${result.exitCode}`);
  lines.push(`Repository:  HEAD=${result.repository.head.substring(0, 12)} TREE=${result.repository.tree.substring(0, 12)}`);
  lines.push(`Readiness:   ${result.readiness.decision}`);
  lines.push('');
  lines.push('Accounting Subsystem Rehearsal:');
  lines.push(`  Migration Commit:      ${result.accounting.migrationPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Restart Persistence:   ${result.accounting.restartPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Replay Idempotency:    ${result.accounting.replayPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Rollback & Audit:      ${result.accounting.rollbackPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Integrity Check:       ${result.accounting.integrityCheckPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Foreign Key Check:     ${result.accounting.foreignKeyCheckPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Source Records:        ${result.accounting.sourceRecordCount}`);
  lines.push(`  Migrated Records:      ${result.accounting.migratedRecordCount}`);
  lines.push('');
  lines.push('Gallery Subsystem Rehearsal:');
  lines.push(`  Preview Check:         ${result.gallery.previewPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Migration Commit:      ${result.gallery.migrationPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Restart Persistence:   ${result.gallery.restartPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Replay Idempotency:    ${result.gallery.replayPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Rollback & Audit:      ${result.gallery.rollbackPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Content Hash Integrity:${result.gallery.contentHashPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Privacy Boundary:      ${result.gallery.privacyBoundaryPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Source Media Count:    ${result.gallery.sourceMediaCount}`);
  lines.push(`  Migrated Media Count:  ${result.gallery.migratedMediaCount}`);
  lines.push('');
  lines.push('Housekeeping Subsystem Rehearsal:');
  lines.push(`  Preview:               ${result.housekeeping.previewPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Commit & Readback:     ${result.housekeeping.commitReadbackPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Restart Persistence:   ${result.housekeeping.restartPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Replay Idempotency:    ${result.housekeeping.replayPassed ? 'PASS' : 'FAIL'}`);
  lines.push(`  Session Image Excluded:${result.housekeeping.sessionImageExcluded ? 'PASS' : 'FAIL'}`);
  lines.push(`  Checks Passed:         ${result.housekeeping.passedCheckCount}/${result.housekeeping.totalCheckCount}`);
  lines.push('');
  lines.push('System Invariance & Cleanup:');
  lines.push(`  Source Fixture Invariance: ${formatStageStatus(
    result.stages.find(stage => stage.name === 'source_invariance')?.status
      ?? (result.sourceInvariantPassed ? 'passed' : 'skipped'),
  )}`);
  lines.push(`  Sandbox Work Directory Cleanup: ${formatStageStatus(
    result.stages.find(stage => stage.name === 'sandbox_cleanup')?.status
      ?? (result.cleanupPassed ? 'passed' : 'failed'),
  )}`);
  lines.push(`  Latest Report Publication: ${formatStageStatus(
    result.stages.find(stage => stage.name === 'report_publication')?.status ?? 'skipped',
  )}`);

  if (result.sandboxPath) {
    lines.push(`  Retained Sandbox Path: ${result.sandboxPath}`);
  }

  if (result.error) {
    lines.push('');
    lines.push('Error:');
    lines.push(`  ${result.error}`);
  }

  lines.push('============================================================');
  return lines.join('\n');
}

function formatStageStatus(status: 'passed' | 'failed' | 'skipped'): string {
  if (status === 'passed') return 'PASS';
  if (status === 'failed') return 'FAIL';
  return 'NOT RUN';
}

export function formatJsonRehearsalOutput(result: MigrationRehearsalResult): string {
  const output: any = {
    status: result.status,
    exitCode: result.exitCode,
    runId: result.runId,
    repository: {
      head: result.repository.head,
      tree: result.repository.tree,
    },
    readiness: {
      decision: result.readiness.decision,
    },
    accounting: {
      migrationPassed: result.accounting.migrationPassed,
      restartPassed: result.accounting.restartPassed,
      replayPassed: result.accounting.replayPassed,
      rollbackPassed: result.accounting.rollbackPassed,
      integrityCheckPassed: result.accounting.integrityCheckPassed,
      foreignKeyCheckPassed: result.accounting.foreignKeyCheckPassed,
      sourceRecordCount: result.accounting.sourceRecordCount,
      migratedRecordCount: result.accounting.migratedRecordCount,
    },
    gallery: {
      previewPassed: result.gallery.previewPassed,
      migrationPassed: result.gallery.migrationPassed,
      restartPassed: result.gallery.restartPassed,
      replayPassed: result.gallery.replayPassed,
      rollbackPassed: result.gallery.rollbackPassed,
      sourceMediaCount: result.gallery.sourceMediaCount,
      migratedMediaCount: result.gallery.migratedMediaCount,
      contentHashPassed: result.gallery.contentHashPassed,
      privacyBoundaryPassed: result.gallery.privacyBoundaryPassed,
    },
    housekeeping: {
      migrationPassed: result.housekeeping.migrationPassed,
      previewPassed: result.housekeeping.previewPassed,
      commitReadbackPassed: result.housekeeping.commitReadbackPassed,
      restartPassed: result.housekeeping.restartPassed,
      replayPassed: result.housekeeping.replayPassed,
      sessionImageExcluded: result.housekeeping.sessionImageExcluded,
      passedCheckCount: result.housekeeping.passedCheckCount,
      totalCheckCount: result.housekeeping.totalCheckCount,
    },
    sourceInvariantPassed: result.sourceInvariantPassed,
    cleanupPassed: result.cleanupPassed,
    stages: result.stages,
  };

  if (result.sandboxPath) {
    output.sandboxPath = result.sandboxPath;
  }

  if (result.error) {
    output.error = result.error;
  }

  return JSON.stringify(output, null, 2);
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const parsed = parseRehearsalCliArgs(argv);

  if (parsed.help) {
    printRehearsalHelp();
    return 0;
  }

  const options: MigrationRehearsalOptions = {
    check: parsed.check,
    json: parsed.json,
    keepOnFailure: parsed.keepOnFailure,
    ...(parsed.outputRoot !== undefined ? { outputRoot: parsed.outputRoot } : {}),
  };

  const result = await runMigrationRehearsal(options);

  if (parsed.json) {
    console.log(formatJsonRehearsalOutput(result));
  } else {
    console.log(formatHumanRehearsalOutput(result));
    if (result.error) {
      console.error(result.error);
    }
  }

  return result.exitCode;
}

if (
  process.argv[1] &&
  (process.argv[1].endsWith('rehearsal-cli.ts') ||
    process.argv[1].endsWith('rehearsal-cli.js') ||
    import.meta.url === `file://${process.argv[1]}`)
) {
  main().then(code => {
    process.exitCode = code;
  }).catch(err => {
    console.error('Unexpected CLI error:', err);
    process.exit(8);
  });
}
