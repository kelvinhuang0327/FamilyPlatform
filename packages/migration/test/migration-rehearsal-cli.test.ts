import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRehearsalCliArgs,
  formatHumanRehearsalOutput,
  formatJsonRehearsalOutput,
} from '../src/migration-rehearsal/rehearsal-cli.js';
import type { MigrationRehearsalResult } from '../src/migration-rehearsal/rehearsal.js';

describe('Migration Rehearsal CLI Module', () => {
  it('parses CLI arguments correctly', () => {
    const parsed1 = parseRehearsalCliArgs(['--check', '--json', '-s']);
    assert.equal(parsed1.check, true);
    assert.equal(parsed1.json, true);
    assert.equal(parsed1.keepOnFailure, false);

    const parsed2 = parseRehearsalCliArgs(['--check', '--keep-on-failure', '--output-root=.runtime/custom']);
    assert.equal(parsed2.check, true);
    assert.equal(parsed2.json, false);
    assert.equal(parsed2.keepOnFailure, true);
    assert.equal(parsed2.outputRoot, '.runtime/custom');

    const parsedHelp = parseRehearsalCliArgs(['--help']);
    assert.equal(parsedHelp.help, true);
  });

  it('formats human and JSON output cleanly', () => {
    const mockResult: MigrationRehearsalResult = {
      status: 'success',
      exitCode: 0,
      runId: 'rehearsal_mock_123',
      repository: {
        head: 'mock-head',
        tree: 'mock-tree',
      },
      readiness: {
        decision: 'READY',
      },
      accounting: {
        migrationPassed: true,
        restartPassed: true,
        replayPassed: true,
        rollbackPassed: true,
        integrityCheckPassed: true,
        foreignKeyCheckPassed: true,
        sourceRecordCount: 3,
        migratedRecordCount: 3,
      },
      gallery: {
        previewPassed: true,
        migrationPassed: true,
        restartPassed: true,
        replayPassed: true,
        rollbackPassed: true,
        sourceMediaCount: 10,
        migratedMediaCount: 4,
        contentHashPassed: true,
        privacyBoundaryPassed: true,
      },
      housekeeping: {
        migrationPassed: true,
        previewPassed: true,
        commitReadbackPassed: true,
        restartPassed: true,
        replayPassed: true,
        sessionImageExcluded: true,
        passedCheckCount: 5,
        totalCheckCount: 5,
      },
      sourceInvariantPassed: true,
      cleanupPassed: true,
      stages: [
        { name: 'readiness_evaluation', status: 'passed', durationMs: 5 },
        { name: 'accounting_rehearsal', status: 'passed', durationMs: 12 },
        { name: 'gallery_rehearsal', status: 'passed', durationMs: 25 },
        { name: 'source_invariance', status: 'passed', durationMs: 0 },
        { name: 'sandbox_cleanup', status: 'passed', durationMs: 0 },
        { name: 'report_publication', status: 'passed', durationMs: 0 },
      ],
    };

    const humanOutput = formatHumanRehearsalOutput(mockResult);
    assert.match(humanOutput, /Run ID:\s+rehearsal_mock_123/);
    assert.match(humanOutput, /Status:\s+SUCCESS/);
    assert.match(humanOutput, /Readiness:\s+READY/);

    const jsonOutput = formatJsonRehearsalOutput(mockResult);
    const parsed = JSON.parse(jsonOutput);
    assert.equal(parsed.status, 'success');
    assert.equal(parsed.exitCode, 0);
    assert.equal(parsed.runId, 'rehearsal_mock_123');
    assert.equal(parsed.readiness.decision, 'READY');
    assert.equal(parsed.accounting.migrationPassed, true);
    assert.equal(parsed.gallery.migrationPassed, true);
    assert.equal(parsed.housekeeping.migrationPassed, true);
    assert.equal(parsed.housekeeping.passedCheckCount, 5);
    assert.equal(parsed.housekeeping.totalCheckCount, 5);
    assert.match(humanOutput, /Checks Passed:\s+5\/5/);
    assert.match(humanOutput, /Source Fixture Invariance: PASS/);
    assert.match(humanOutput, /Latest Report Publication: PASS/);
    assert.match(humanOutput, /Exit Code:\s+0/);
  });

  it('shows skipped invariant and separate cleanup/report failures', () => {
    const failureResult: MigrationRehearsalResult = {
      status: 'failure',
      exitCode: 8,
      runId: 'rehearsal_failure_456',
      repository: { head: 'mock-head', tree: 'mock-tree' },
      readiness: { decision: 'READY' },
      accounting: {
        migrationPassed: true,
        restartPassed: true,
        replayPassed: true,
        rollbackPassed: true,
        integrityCheckPassed: true,
        foreignKeyCheckPassed: true,
        sourceRecordCount: 3,
        migratedRecordCount: 3,
      },
      gallery: {
        previewPassed: true,
        migrationPassed: true,
        restartPassed: true,
        replayPassed: true,
        rollbackPassed: true,
        sourceMediaCount: 10,
        migratedMediaCount: 4,
        contentHashPassed: true,
        privacyBoundaryPassed: true,
      },
      housekeeping: {
        migrationPassed: false,
        previewPassed: true,
        commitReadbackPassed: true,
        restartPassed: true,
        replayPassed: true,
        sessionImageExcluded: false,
        passedCheckCount: 4,
        totalCheckCount: 5,
      },
      sourceInvariantPassed: false,
      cleanupPassed: false,
      stages: [
        { name: 'housekeeping_rehearsal', status: 'failed', durationMs: 0 },
        { name: 'source_invariance', status: 'skipped', durationMs: 0 },
        { name: 'sandbox_cleanup', status: 'failed', durationMs: 0 },
        { name: 'report_publication', status: 'failed', durationMs: 0 },
      ],
      error: 'Latest report publication failed.',
    };

    const humanOutput = formatHumanRehearsalOutput(failureResult);
    assert.match(humanOutput, /Exit Code:\s+8/);
    assert.match(humanOutput, /Source Fixture Invariance: NOT RUN/);
    assert.match(humanOutput, /Sandbox Work Directory Cleanup: FAIL/);
    assert.match(humanOutput, /Latest Report Publication: FAIL/);

    const jsonOutput = JSON.parse(formatJsonRehearsalOutput(failureResult));
    assert.equal(jsonOutput.exitCode, 8);
    assert.equal(jsonOutput.stages.find((stage: { name: string }) => stage.name === 'source_invariance').status, 'skipped');
    assert.equal(jsonOutput.stages.find((stage: { name: string }) => stage.name === 'sandbox_cleanup').status, 'failed');
    assert.equal(jsonOutput.stages.find((stage: { name: string }) => stage.name === 'report_publication').status, 'failed');
  });
});
