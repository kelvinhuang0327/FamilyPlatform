import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCliArgs,
  formatHumanOutput,
  formatJsonOutput,
  main,
} from '../src/unified-control-center/readiness-cli.js';
import type { ReadinessSessionRunResult } from '../src/unified-control-center/readiness-session.js';

test('parseCliArgs parses all flags correctly', () => {
  const args = [
    '--check',
    '--json',
    '--strict',
    '--host',
    '127.0.0.1',
    '--port',
    '8080',
    '--duration',
    '30',
    '--output-root',
    '.runtime/custom',
  ];

  const parsed = parseCliArgs(args);
  assert.equal(parsed.check, true);
  assert.equal(parsed.json, true);
  assert.equal(parsed.strict, true);
  assert.equal(parsed.host, '127.0.0.1');
  assert.equal(parsed.port, 8080);
  assert.equal(parsed.duration, 30);
  assert.equal(parsed.outputRoot, '.runtime/custom');
});

test('parseCliArgs parses key=value syntax', () => {
  const args = [
    '--host=127.0.0.1',
    '--port=9090',
    '--duration=60',
    '--output-root=.runtime/test',
  ];

  const parsed = parseCliArgs(args);
  assert.equal(parsed.host, '127.0.0.1');
  assert.equal(parsed.port, 9090);
  assert.equal(parsed.duration, 60);
  assert.equal(parsed.outputRoot, '.runtime/test');
});

test('formatHumanOutput renders clean human-readable text', () => {
  const mockResult: ReadinessSessionRunResult = {
    exitCode: 0,
    runtime: {
      detected: 'v24.18.0',
      compatible: true,
      databaseSync: true,
    },
    server: {
      baseUrl: 'http://127.0.0.1:12345',
      htmlUrl: 'http://127.0.0.1:12345/demo',
      jsonUrl: 'http://127.0.0.1:12345/demo/status.json',
    },
    readiness: {
      decision: 'REVIEW_REQUIRED',
      blockerCount: 0,
      warningCount: 1,
      infoCount: 0,
      findings: [
        {
          id: 'test_finding',
          source: 'gallery-migration',
          severity: 'WARNING',
          title: 'Review Required Test',
          reason: 'Test reason string',
          nextAction: 'Test action string',
          detailHtmlPath: '/demo/gallery-migration',
        },
      ],
    },
    snapshotPath: '.runtime/migration-readiness/latest.json',
  };

  const formatted = formatHumanOutput(mockResult);
  assert.match(formatted, /Readiness Session/);
  assert.match(formatted, /http:\/\/127.0.0.1:12345\/demo/);
  assert.match(formatted, /Readiness Decision: REVIEW_REQUIRED/);
  assert.match(formatted, /\[WARNING\] \(gallery-migration\) Review Required Test/);
  assert.match(formatted, /Readiness Snapshot: \.runtime\/migration-readiness\/latest\.json/);
});

test('formatJsonOutput renders valid JSON without decorative text', () => {
  const mockResult: ReadinessSessionRunResult = {
    exitCode: 0,
    runtime: {
      detected: 'v24.18.0',
      compatible: true,
      databaseSync: true,
    },
    server: {
      baseUrl: 'http://127.0.0.1:12345',
      htmlUrl: 'http://127.0.0.1:12345/demo',
      jsonUrl: 'http://127.0.0.1:12345/demo/status.json',
    },
    readiness: {
      decision: 'READY',
      blockerCount: 0,
      warningCount: 0,
      infoCount: 0,
      findings: [],
    },
    snapshotPath: '.runtime/migration-readiness/latest.json',
  };

  const formatted = formatJsonOutput(mockResult);
  const parsed = JSON.parse(formatted);
  assert.equal(parsed.runtime.detected, 'v24.18.0');
  assert.equal(parsed.server.baseUrl, 'http://127.0.0.1:12345');
  assert.equal(parsed.readiness.decision, 'READY');
  assert.equal(parsed.snapshotPath, '.runtime/migration-readiness/latest.json');
});

test('main CLI --help returns 0 exit code', async () => {
  const code = await main(['--help']);
  assert.equal(code, 0);
});
