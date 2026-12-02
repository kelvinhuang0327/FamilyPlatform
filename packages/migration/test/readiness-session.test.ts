import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  runReadinessSession,
  isNodeVersionCompatible,
  verifyEightRoutes,
  writeReadinessSnapshotAtomic,
  getRepositoryRoot,
  EIGHT_ROUTES,
  type ReadinessSessionSnapshot,
} from '../src/unified-control-center/readiness-session.js';
import { startAccountingOutcomeLabDemoLauncher } from '../src/accounting-outcome-lab/demo-launcher.js';

const createTestOutputRoot = (prefix: string): string => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), prefix));
  if (process.env.FP2_TEST_TMP_TRACE === '1') {
    process.stderr.write(`FP2_TEST_TMP_DIR=${directory}\n`);
  }
  return directory;
};

function assertInventoryDatabaseReadable(databaseFilePath: string): void {
  const database = new DatabaseSync(databaseFilePath, { readOnly: true });
  try {
    const result = database.prepare('PRAGMA quick_check').get();
    if (!result || Object.values(result)[0] !== 'ok') {
      throw new Error('The isolated Inventory & Shopping database failed its read-only integrity check.');
    }
  } finally {
    database.close();
  }
}

test('isNodeVersionCompatible returns true for Node v24.18.0 and compatible ranges', () => {
  assert.equal(isNodeVersionCompatible('v24.18.0'), true);
  assert.equal(isNodeVersionCompatible('24.18.0'), true);
  assert.equal(isNodeVersionCompatible('v24.19.1'), true);
  assert.equal(isNodeVersionCompatible('v24.20.0'), true);
  assert.equal(isNodeVersionCompatible('v20.19.5'), false);
  assert.equal(isNodeVersionCompatible('v22.19.0'), false);
  assert.equal(isNodeVersionCompatible('v25.0.0'), false);
});

test('runReadinessSession fails preflight when Node version is unsupported', async () => {
  let launcherCalled = false;
  const result = await runReadinessSession({
    nodeVersion: 'v20.19.5',
    databaseSyncAvailable: true,
    launcherFn: async () => {
      launcherCalled = true;
      throw new Error('Launcher should not be called');
    },
  });

  assert.equal(result.exitCode, 2);
  assert.equal(result.runtime.compatible, false);
  assert.equal(launcherCalled, false);
  assert.match(result.error || '', /Incompatible Node.js environment/);
});

test('runReadinessSession fails preflight when DatabaseSync is missing', async () => {
  let launcherCalled = false;
  const result = await runReadinessSession({
    nodeVersion: 'v24.18.0',
    databaseSyncAvailable: false,
    launcherFn: async () => {
      launcherCalled = true;
      throw new Error('Launcher should not be called');
    },
  });

  assert.equal(result.exitCode, 2);
  assert.equal(result.runtime.databaseSync, false);
  assert.equal(launcherCalled, false);
  assert.match(result.error || '', /DatabaseSync Available: NO/);
});

test('runReadinessSession rejects public binding host', async () => {
  let launcherCalled = false;
  const result = await runReadinessSession({
    host: '0.0.0.0',
    nodeVersion: 'v24.18.0',
    databaseSyncAvailable: true,
    launcherFn: async () => {
      launcherCalled = true;
      throw new Error('Launcher should not be called');
    },
  });

  assert.equal(result.exitCode, 2);
  assert.equal(launcherCalled, false);
  assert.match(result.error || '', /Public network binding is forbidden/);
});

test('runReadinessSession handles server startup failure', async () => {
  const result = await runReadinessSession({
    host: '127.0.0.1',
    nodeVersion: 'v24.18.0',
    databaseSyncAvailable: true,
    launcherFn: async () => {
      throw new Error('Port 12345 occupied');
    },
  });

  assert.equal(result.exitCode, 3);
  assert.match(result.error || '', /Port 12345 occupied/);
});

test('runReadinessSession handles route verification failure', async () => {
  let serverStopped = false;
  const mockLauncher = async () => ({
    host: '127.0.0.1',
    port: 12345,
    baseUrl: 'http://127.0.0.1:12345',
    controlCenterHtmlUrl: 'http://127.0.0.1:12345/demo',
    controlCenterJsonUrl: 'http://127.0.0.1:12345/demo/status.json',
    htmlUrl: 'http://127.0.0.1:12345/demo/accounting-outcomes',
    jsonUrl: 'http://127.0.0.1:12345/demo/accounting-outcomes.json',
    galleryHtmlUrl: 'http://127.0.0.1:12345/demo/gallery-migration',
    galleryJsonUrl: 'http://127.0.0.1:12345/demo/gallery-migration.json',
    galleryImportHtmlUrl: 'http://127.0.0.1:12345/demo/gallery-import',
    galleryImportJsonUrl: 'http://127.0.0.1:12345/demo/gallery-import.json',
    stop: async () => {
      serverStopped = true;
    },
  });

  const mockFetch = async (url: string | URL | Request): Promise<Response> => {
    const urlStr = url.toString();
    if (urlStr.endsWith('/demo/status.json')) {
      return new Response('Internal Server Error', { status: 500 });
    }
    return new Response('OK', { status: 200, headers: { 'content-type': 'text/html' } });
  };

  const result = await runReadinessSession({
    host: '127.0.0.1',
    nodeVersion: 'v24.18.0',
    databaseSyncAvailable: true,
    launcherFn: mockLauncher,
    fetchFn: mockFetch as typeof fetch,
  });

  assert.equal(result.exitCode, 4);
  assert.equal(serverStopped, true);
  assert.match(result.error || '', /Route Verification Failed/);
});

test('writeReadinessSnapshotAtomic writes snapshot file atomically without absolute user paths', async () => {
  const tmpDir = createTestOutputRoot('fp2-readiness-snapshot-');
  const snapshot: ReadinessSessionSnapshot = {
    session: {
      timestamp: '2026-08-04T20:40:00.000Z',
      runtimeVersion: 'v24.18.0',
      baseUrl: 'http://127.0.0.1:12345',
      mode: 'check',
    },
    readiness: {
      decision: 'REVIEW_REQUIRED',
      blockerCount: 0,
      warningCount: 1,
      infoCount: 0,
      findings: [],
    },
    findings: [],
  };

  const repoRoot = getRepositoryRoot();
  const absTargetDir = tmpDir;
  try {
    const relativePath = await writeReadinessSnapshotAtomic(tmpDir, snapshot);
    const fullPath = path.resolve(repoRoot, relativePath);
    assert.equal(fs.existsSync(fullPath), true);

    const rawContent = fs.readFileSync(fullPath, 'utf-8');
    const parsed = JSON.parse(rawContent);

    assert.equal(parsed.session.runtimeVersion, 'v24.18.0');
    assert.equal(parsed.readiness.decision, 'REVIEW_REQUIRED');

    // Verify no absolute user filesystem paths in snapshot content
    assert.equal(rawContent.includes('/Users/'), false);
    assert.equal(rawContent.includes('/home/'), false);
  } finally {
    if (fs.existsSync(absTargetDir)) {
      fs.rmSync(absTargetDir, { recursive: true, force: true });
    }
  }
});

test('verifyEightRoutes validates all eight routes successfully', async () => {
  const mockFetch = async (url: string | URL | Request): Promise<Response> => {
    const urlStr = url.toString();
    if (urlStr.endsWith('/demo')) {
      return new Response('<div id="readiness-panel">Readiness Panel</div>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    if (urlStr.endsWith('/demo/status.json')) {
      return new Response(
        JSON.stringify({
          readiness: {
            decision: 'REVIEW_REQUIRED',
            blockerCount: 0,
            warningCount: 1,
            infoCount: 0,
            findings: [],
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        },
      );
    }
    if (urlStr.endsWith('.json')) {
      return new Response(JSON.stringify({ status: 'ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }
    return new Response('<html>HTML Content</html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  };

  const res = await verifyEightRoutes('http://127.0.0.1:12345', mockFetch as typeof fetch);
  assert.equal(res.ok, true);
  assert.equal(res.checks.length, 8);
  assert.equal(res.statusJson?.readiness?.decision, 'REVIEW_REQUIRED');
});

test('check mode with real launcher validates readiness decision exit codes', async () => {
  const tmpOutDir = createTestOutputRoot('fp2-readiness-check-mode-');
  const repoRoot = getRepositoryRoot();
  const housekeepingDatabaseFilePath = path.join(tmpOutDir, 'housekeeping.sqlite');
  const householdInventoryDatabaseFilePath = path.join(tmpOutDir, 'household-inventory.sqlite');
  const householdShoppingListDatabaseFilePath = path.join(tmpOutDir, 'household-shopping-list.sqlite');
  const galleryDatabaseFilePath = path.join(tmpOutDir, 'gallery.sqlite');
  const galleryObjectRootPath = path.join(tmpOutDir, 'gallery-objects');
  const inventoryShoppingDatabaseFilePath = path.join(tmpOutDir, 'inventory-shopping.sqlite');

  try {
    const result = await runReadinessSession({
      check: true,
      nodeVersion: 'v24.18.0',
      databaseSyncAvailable: true,
      outputRoot: tmpOutDir,
      launcherFn: async launcherOptions => {
        if (process.env.FP2_TEST_TMP_TRACE === '1') {
          process.stderr.write('FP2_TEST_LAUNCHER_DB_PATHS=' + JSON.stringify({
            testRoot: tmpOutDir,
            housekeepingDatabaseFilePath,
            householdInventoryDatabaseFilePath,
            householdShoppingListDatabaseFilePath,
            galleryDatabaseFilePath,
            galleryObjectRootPath,
            inventoryShoppingDatabaseFilePath,
          }) + '\n');
        }

        const startedLauncher = await startAccountingOutcomeLabDemoLauncher({
          host: launcherOptions.host ?? '127.0.0.1',
          port: launcherOptions.port ?? 0,
          silent: launcherOptions.silent ?? true,
          housekeepingDatabaseFilePath,
          householdInventoryDatabaseFilePath,
          householdShoppingListDatabaseFilePath,
          galleryDatabaseFilePath,
          galleryObjectRootPath,
          inventoryShoppingDatabaseFilePath,
        });
        return {
          ...startedLauncher,
          stop: async () => {
            await startedLauncher.stop();
            assertInventoryDatabaseReadable(inventoryShoppingDatabaseFilePath);
          },
        };
      },
    });

    assert.equal(result.runtime.compatible, true);
    assert.equal(result.runtime.databaseSync, true);
    assert.ok(result.server);
    assert.ok(result.readiness);

    // Decision is READY and returns exit code 0
    assert.equal(result.readiness?.decision, 'READY');
    assert.equal(result.exitCode, 0);
    assert.ok(result.snapshotPath);

    // Verify snapshot file exists
    const absoluteSnapshotPath = path.resolve(repoRoot, result.snapshotPath);
    assert.equal(fs.existsSync(absoluteSnapshotPath), true);
  } finally {
    const absDir = tmpOutDir;
    if (fs.existsSync(absDir)) {
      fs.rmSync(absDir, { recursive: true, force: true });
    }
  }
});

test('check mode with strict flag returns exit code 5 for REVIEW_REQUIRED', async () => {
  const tmpOutDir = createTestOutputRoot('fp2-readiness-strict-mode-');
  try {
    const result = await runReadinessSession({
      check: true,
      strict: true,
      nodeVersion: 'v24.18.0',
      databaseSyncAvailable: true,
      outputRoot: tmpOutDir,
      launcherFn: async () => {
        const http = await import('node:http');
        const server = http.createServer((req, res) => {
          const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
          if (url.pathname.endsWith('.json')) {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            if (url.pathname === '/demo/status.json') {
              res.end(
                JSON.stringify({
                  readiness: { decision: 'REVIEW_REQUIRED', blockerCount: 0, warningCount: 1, infoCount: 0 },
                }),
              );
            } else {
              res.end(JSON.stringify({ status: 'success' }));
            }
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html id="readiness-panel">Family Platform Migration Control Center Accounting Outcome Lab Gallery Migration Preview Gallery Import Commit</html>');
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
        const address = server.address() as { port: number };
        return {
          host: '127.0.0.1',
          port: address.port,
          baseUrl: `http://127.0.0.1:${address.port}`,
          htmlUrl: `http://127.0.0.1:${address.port}/demo/accounting-outcomes`,
          jsonUrl: `http://127.0.0.1:${address.port}/demo/accounting-outcomes.json`,
          controlCenterHtmlUrl: `http://127.0.0.1:${address.port}/demo`,
          controlCenterJsonUrl: `http://127.0.0.1:${address.port}/demo/status.json`,
          galleryHtmlUrl: `http://127.0.0.1:${address.port}/demo/gallery-migration`,
          galleryJsonUrl: `http://127.0.0.1:${address.port}/demo/gallery-migration.json`,
          galleryImportHtmlUrl: `http://127.0.0.1:${address.port}/demo/gallery-import`,
          galleryImportJsonUrl: `http://127.0.0.1:${address.port}/demo/gallery-import.json`,
          stop: async () => {
            await new Promise<void>(resolve => server.close(() => resolve()));
          },
        };
      },
    });

    assert.equal(result.readiness?.decision, 'REVIEW_REQUIRED');
    assert.equal(result.exitCode, 5);
  } finally {
    const absDir = tmpOutDir;
    if (fs.existsSync(absDir)) {
      fs.rmSync(absDir, { recursive: true, force: true });
    }
  }
});
