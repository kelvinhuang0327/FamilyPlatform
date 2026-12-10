import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import {
  getRepositoryRoot as getRehearsalRepositoryRoot,
  runMigrationRehearsal,
} from '../src/migration-rehearsal/rehearsal.js';
import {
  formatHumanRehearsalOutput,
  formatJsonRehearsalOutput,
} from '../src/migration-rehearsal/rehearsal-cli.js';

const injectedRepositoryIdentity = {
  gitHead: 'test-head',
  gitTree: 'test-tree',
};

describe('Migration Rehearsal Core Module', () => {
  it('permits sandbox creation when readiness decision is READY', async () => {
    const tmpDir = fs.mkdtempSync(path.join(tmpdir(), 'fp2-b027-test-ready-'));
    const outputRoot = path.join(tmpDir, '.runtime/migration-rehearsal');

    try {
      const res = await runMigrationRehearsal({
        ...injectedRepositoryIdentity,
        filesystemRoot: tmpDir,
        outputRoot: '.runtime/migration-rehearsal',
        runId: 'test_run_ready',
        evaluateReadiness: async () => ({
          decision: 'READY',
          blockerCount: 0,
          warningCount: 0,
          findings: [],
        }),
      });

      assert.equal(res.status, 'success');
      assert.equal(res.exitCode, 0);
      assert.equal(res.readiness.decision, 'READY');
      assert.equal(res.accounting.migrationPassed, true);
      assert.equal(res.accounting.restartPassed, true);
      assert.equal(res.accounting.replayPassed, true);
      assert.equal(res.accounting.rollbackPassed, true);
      assert.equal(res.accounting.integrityCheckPassed, true);
      assert.equal(res.accounting.foreignKeyCheckPassed, true);

      assert.equal(res.gallery.previewPassed, true);
      assert.equal(res.gallery.migrationPassed, true);
      assert.equal(res.gallery.restartPassed, true);
      assert.equal(res.gallery.replayPassed, true);
      assert.equal(res.gallery.rollbackPassed, true);
      assert.equal(res.gallery.contentHashPassed, true);
      assert.equal(res.gallery.privacyBoundaryPassed, true);

      assert.equal(res.housekeeping.migrationPassed, true);
      assert.equal(res.housekeeping.previewPassed, true);
      assert.equal(res.housekeeping.commitReadbackPassed, true);
      assert.equal(res.housekeeping.restartPassed, true);
      assert.equal(res.housekeeping.replayPassed, true);
      assert.equal(res.housekeeping.sessionImageExcluded, true);
      assert.equal(res.housekeeping.passedCheckCount, 5);
      assert.equal(res.housekeeping.totalCheckCount, 5);

      assert.equal(res.sourceInvariantPassed, true);
      assert.equal(res.cleanupPassed, true);
      assert.equal(res.stages.find(stage => stage.name === 'source_invariance')?.status, 'passed');
      assert.equal(res.stages.find(stage => stage.name === 'sandbox_cleanup')?.status, 'passed');
      assert.equal(res.stages.find(stage => stage.name === 'report_publication')?.status, 'passed');

      // Verify work dir deleted
      const workDir = path.join(outputRoot, 'work', 'test_run_ready');
      assert.equal(fs.existsSync(workDir), false);

      // Verify latest.json exists and is parseable
      const latestPath = path.join(outputRoot, 'latest.json');
      assert.equal(fs.existsSync(latestPath), true);
      const parsed = JSON.parse(fs.readFileSync(latestPath, 'utf8'));
      assert.equal(parsed.status, 'success');
      assert.equal(parsed.runId, 'test_run_ready');
      assert.deepEqual(parsed, res);
      assert.deepEqual(JSON.parse(formatJsonRehearsalOutput(res)), parsed);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails safely when one or all housekeeping checks fail', async () => {
    const failingChecks = [
      { preview: true, commitReadback: true, restart: true, replay: true, sessionImageExcluded: false },
      { preview: false, commitReadback: false, restart: false, replay: false, sessionImageExcluded: false },
    ];

    for (const checks of failingChecks) {
      const tmpDir = fs.mkdtempSync(path.join(tmpdir(), 'fp2-b027-test-housekeeping-failure-'));
      const outputRoot = '.runtime/migration-rehearsal';
      const runId = `housekeeping_failure_${Math.random().toString(36).slice(2, 8)}`;

      try {
        const res = await runMigrationRehearsal({
          ...injectedRepositoryIdentity,
          filesystemRoot: tmpDir,
          outputRoot,
          runId,
          evaluateReadiness: async () => ({
            decision: 'READY',
            blockerCount: 0,
            warningCount: 0,
            findings: [],
          }),
          runHousekeepingMigration: () => checks,
        });

        assert.equal(res.status, 'failure');
        assert.equal(res.exitCode, 9);
        assert.equal(res.housekeeping.migrationPassed, false);
        assert.equal(res.housekeeping.passedCheckCount, Object.values(checks).filter(Boolean).length);
        assert.equal(res.housekeeping.totalCheckCount, 5);
        assert.equal(res.stages.find(stage => stage.name === 'housekeeping_rehearsal')?.status, 'failed');
        assert.equal(res.cleanupPassed, true);
        assert.equal(res.sourceInvariantPassed, false);
        assert.equal(res.stages.find(stage => stage.name === 'source_invariance')?.status, 'skipped');
        assert.equal(res.stages.find(stage => stage.name === 'sandbox_cleanup')?.status, 'passed');
        assert.equal(fs.existsSync(path.join(tmpDir, outputRoot, 'work', runId)), false);

        const output = JSON.stringify(res);
        assert.equal(output.includes('blob:http://localhost/fp2-housekeeping-session-image'), false);
        assert.equal(output.includes(tmpDir), false);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  });

  it('reports the current repository identity when no identity is injected', async () => {
    const repositoryRoot = getRehearsalRepositoryRoot();
    const tmpDir = fs.mkdtempSync(path.join(tmpdir(), 'fp2-b028-lite-rehearsal-'));
    const outputRoot = '.runtime/fp2-b028-lite-rehearsal';

    try {
      fs.symlinkSync(path.join(repositoryRoot, '.git'), path.join(tmpDir, '.git'));
      const expectedHead = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: repositoryRoot,
        encoding: 'utf8',
      }).trim();
      const expectedTree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], {
        cwd: repositoryRoot,
        encoding: 'utf8',
      }).trim();
      const res = await runMigrationRehearsal({
        filesystemRoot: tmpDir,
        outputRoot,
        runId: 'test_run_current_identity',
        evaluateReadiness: async () => ({
          decision: 'READY',
          blockerCount: 0,
          warningCount: 0,
          findings: [],
        }),
      });

      assert.equal(res.status, 'success');
      assert.equal(res.repository.head, expectedHead);
      assert.equal(res.repository.tree, expectedTree);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails closed with explicit unresolved identity outside a repository', async () => {
    const tmpDir = fs.mkdtempSync(path.join(tmpdir(), 'fp2-b028-test-unresolved-'));

    try {
      const res = await runMigrationRehearsal({
        filesystemRoot: tmpDir,
        outputRoot: '.runtime/migration-rehearsal',
        runId: 'test_run_unresolved_identity',
      });

      assert.equal(res.status, 'failure');
      assert.equal(res.exitCode, 3);
      assert.equal(res.repository.head, 'unresolved');
      assert.equal(res.repository.tree, 'unresolved');
      assert.match(res.error ?? '', /Repository identity could not be resolved/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('aborts without writing when readiness decision is NOT READY', async () => {
    const tmpDir = fs.mkdtempSync(path.join(tmpdir(), 'fp2-b027-test-notready-'));
    const outputRoot = path.join(tmpDir, '.runtime/migration-rehearsal');

    try {
      const res = await runMigrationRehearsal({
        ...injectedRepositoryIdentity,
        filesystemRoot: tmpDir,
        outputRoot: '.runtime/migration-rehearsal',
        runId: 'test_run_notready',
        evaluateReadiness: async () => ({
          decision: 'REVIEW_REQUIRED',
          blockerCount: 0,
          warningCount: 1,
          findings: [],
        }),
      });

      assert.equal(res.status, 'failure');
      assert.equal(res.exitCode, 2);
      assert.match(res.error ?? '', /Readiness decision is REVIEW_REQUIRED/);

      // Verify no work dir was created
      const workDir = path.join(outputRoot, 'work', 'test_run_notready');
      assert.equal(fs.existsSync(workDir), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects output path traversal outside .runtime', async () => {
    const tmpDir = fs.mkdtempSync(path.join(tmpdir(), 'fp2-b027-test-traversal-'));

    try {
      const res = await runMigrationRehearsal({
        ...injectedRepositoryIdentity,
        filesystemRoot: tmpDir,
        outputRoot: '../outside-runtime',
        runId: 'test_traversal',
      });

      assert.equal(res.status, 'failure');
      assert.equal(res.exitCode, 3);
      assert.match(res.error ?? '', /Output path traversal or absolute path rejected/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('retains sandbox directory on failure when keepOnFailure is true', async () => {
    const tmpDir = fs.mkdtempSync(path.join(tmpdir(), 'fp2-b027-test-keep-'));
    const outputRoot = path.join(tmpDir, '.runtime/migration-rehearsal');

    try {
      const res = await runMigrationRehearsal({
        ...injectedRepositoryIdentity,
        filesystemRoot: tmpDir,
        outputRoot: '.runtime/migration-rehearsal',
        runId: 'test_run_keep',
        keepOnFailure: true,
        evaluateReadiness: async () => {
          throw new Error('Simulated readiness evaluation error');
        },
      });

      assert.equal(res.status, 'failure');
      assert.equal(res.exitCode, 2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('produces deterministic output without absolute paths in summary JSON', async () => {
    const tmpDir = fs.mkdtempSync(path.join(tmpdir(), 'fp2-b027-test-json-'));
    const outputRoot = path.join(tmpDir, '.runtime/migration-rehearsal');

    try {
      const res = await runMigrationRehearsal({
        ...injectedRepositoryIdentity,
        filesystemRoot: tmpDir,
        outputRoot: '.runtime/migration-rehearsal',
        runId: 'test_run_json',
        evaluateReadiness: async () => ({
          decision: 'READY',
          blockerCount: 0,
          warningCount: 0,
          findings: [],
        }),
      });

      const latestPath = path.join(outputRoot, 'latest.json');
      const rawText = fs.readFileSync(latestPath, 'utf8');
      assert.equal(rawText.includes(tmpDir), false);
      assert.equal(rawText.includes('/private/tmp'), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns exit 8 and identifies cleanup failure in JSON and human output', async () => {
    const tmpDir = fs.mkdtempSync(path.join(tmpdir(), 'fp2-b027-test-cleanup-failure-'));
    const outputRoot = '.runtime/migration-rehearsal';

    try {
      const res = await runMigrationRehearsal({
        ...injectedRepositoryIdentity,
        filesystemRoot: tmpDir,
        outputRoot,
        runId: 'test_run_cleanup_failure',
        evaluateReadiness: async () => ({
          decision: 'READY',
          blockerCount: 0,
          warningCount: 0,
          findings: [],
        }),
        sandboxCleanup: () => {
          throw new Error(`simulated cleanup failure in ${tmpDir}`);
        },
      });

      assert.equal(res.status, 'failure');
      assert.equal(res.exitCode, 8);
      assert.equal(res.sourceInvariantPassed, true);
      assert.equal(res.cleanupPassed, false);
      assert.equal(res.stages.find(stage => stage.name === 'source_invariance')?.status, 'passed');
      assert.equal(res.stages.find(stage => stage.name === 'sandbox_cleanup')?.status, 'failed');
      assert.equal(res.stages.find(stage => stage.name === 'report_publication')?.status, 'passed');
      assert.equal(res.error, 'Sandbox cleanup failed.');
      assert.equal(res.error?.includes(tmpDir), false);
      assert.equal(fs.existsSync(path.join(tmpDir, outputRoot, 'work', 'test_run_cleanup_failure')), true);

      const jsonOutput = JSON.parse(formatJsonRehearsalOutput(res));
      assert.equal(jsonOutput.exitCode, 8);
      assert.equal(jsonOutput.stages.find((stage: { name: string }) => stage.name === 'sandbox_cleanup').status, 'failed');
      const humanOutput = formatHumanRehearsalOutput(res);
      assert.match(humanOutput, /Exit Code:\s+8/);
      assert.match(humanOutput, /Sandbox Work Directory Cleanup: FAIL/);
      assert.equal(humanOutput.includes(tmpDir), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns exit 8 on report rename failure and preserves the previous report', async () => {
    const tmpDir = fs.mkdtempSync(path.join(tmpdir(), 'fp2-b027-test-report-failure-'));
    const outputRoot = '.runtime/migration-rehearsal';
    const reportDir = path.join(tmpDir, outputRoot);
    const latestPath = path.join(reportDir, 'latest.json');
    const previousReport = JSON.stringify({ status: 'success', runId: 'previous_valid_report' });

    try {
      fs.mkdirSync(reportDir, { recursive: true });
      fs.writeFileSync(latestPath, previousReport, 'utf8');
      const res = await runMigrationRehearsal({
        ...injectedRepositoryIdentity,
        filesystemRoot: tmpDir,
        outputRoot,
        runId: 'test_run_report_failure',
        evaluateReadiness: async () => ({
          decision: 'READY',
          blockerCount: 0,
          warningCount: 0,
          findings: [],
        }),
        reportFileOperations: {
          renameSync: () => {
            throw new Error(`simulated report rename failure in ${reportDir}`);
          },
        },
      });

      assert.equal(res.status, 'failure');
      assert.equal(res.exitCode, 8);
      assert.equal(res.sourceInvariantPassed, true);
      assert.equal(res.cleanupPassed, true);
      assert.equal(res.stages.find(stage => stage.name === 'sandbox_cleanup')?.status, 'passed');
      assert.equal(res.stages.find(stage => stage.name === 'report_publication')?.status, 'failed');
      assert.match(res.error ?? '', /Latest report publication failed/);
      assert.equal(res.error?.includes(reportDir), false);
      assert.equal(fs.readFileSync(latestPath, 'utf8'), previousReport);
      assert.deepEqual(fs.readdirSync(reportDir).filter(name => name.startsWith('latest.json.tmp.')), []);

      const jsonOutput = JSON.parse(formatJsonRehearsalOutput(res));
      assert.equal(jsonOutput.exitCode, 8);
      assert.equal(jsonOutput.stages.find((stage: { name: string }) => stage.name === 'report_publication').status, 'failed');
      assert.equal(JSON.stringify(jsonOutput).includes(reportDir), false);
      const humanOutput = formatHumanRehearsalOutput(res);
      assert.match(humanOutput, /Latest Report Publication: FAIL/);
      assert.match(humanOutput, /Exit Code:\s+8/);
      assert.equal(humanOutput.includes(reportDir), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps the housekeeping exit code when cleanup also fails', async () => {
    const tmpDir = fs.mkdtempSync(path.join(tmpdir(), 'fp2-b027-test-housekeeping-cleanup-'));
    const checks = { preview: true, commitReadback: true, restart: true, replay: true, sessionImageExcluded: false };

    try {
      const res = await runMigrationRehearsal({
        ...injectedRepositoryIdentity,
        filesystemRoot: tmpDir,
        outputRoot: '.runtime/migration-rehearsal',
        runId: 'test_housekeeping_and_cleanup_failure',
        evaluateReadiness: async () => ({
          decision: 'READY',
          blockerCount: 0,
          warningCount: 0,
          findings: [],
        }),
        runHousekeepingMigration: () => checks,
        sandboxCleanup: () => {
          throw new Error('simulated cleanup failure');
        },
      });

      assert.equal(res.exitCode, 9);
      assert.equal(res.housekeeping.passedCheckCount, 4);
      assert.equal(res.sourceInvariantPassed, false);
      assert.equal(res.cleanupPassed, false);
      assert.equal(res.stages.find(stage => stage.name === 'source_invariance')?.status, 'skipped');
      assert.equal(res.stages.find(stage => stage.name === 'sandbox_cleanup')?.status, 'failed');
      assert.equal(res.stages.find(stage => stage.name === 'housekeeping_rehearsal')?.status, 'failed');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
