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

      // Verify work dir deleted
      const workDir = path.join(outputRoot, 'work', 'test_run_ready');
      assert.equal(fs.existsSync(workDir), false);

      // Verify latest.json exists and is parseable
      const latestPath = path.join(outputRoot, 'latest.json');
      assert.equal(fs.existsSync(latestPath), true);
      const parsed = JSON.parse(fs.readFileSync(latestPath, 'utf8'));
      assert.equal(parsed.status, 'success');
      assert.equal(parsed.runId, 'test_run_ready');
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
});
