import { deepStrictEqual, equal, match, ok } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { startAccountingOutcomeLabDemoLauncher as startOutcomeLabDemoLauncher } from '../src/index.js';

type DemoLauncherOptions = NonNullable<Parameters<typeof startOutcomeLabDemoLauncher>[0]>;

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

async function startAccountingOutcomeLabDemoLauncher(options: DemoLauncherOptions = {}) {
  const testRoot = mkdtempSync(join(tmpdir(), 'fp2p23-gallery-migration-'));
  const inventoryShoppingDatabaseFilePath = join(testRoot, 'inventory-shopping.sqlite');
  const launcherOptions: DemoLauncherOptions = {
    ...options,
    housekeepingDatabaseFilePath: options.housekeepingDatabaseFilePath ?? join(testRoot, 'housekeeping.sqlite'),
    householdInventoryDatabaseFilePath: options.householdInventoryDatabaseFilePath ?? join(testRoot, 'household-inventory.sqlite'),
    householdShoppingListDatabaseFilePath: options.householdShoppingListDatabaseFilePath ?? join(testRoot, 'household-shopping-list.sqlite'),
    galleryDatabaseFilePath: options.galleryDatabaseFilePath ?? join(testRoot, 'gallery.sqlite'),
    galleryObjectRootPath: options.galleryObjectRootPath ?? join(testRoot, 'gallery-objects'),
    inventoryShoppingDatabaseFilePath,
  };

  if (process.env.FP2_TEST_TMP_TRACE === '1') {
    process.stderr.write('FP2_TEST_LAUNCHER_DB_PATHS=' + JSON.stringify({
      testRoot,
      housekeepingDatabaseFilePath: launcherOptions.housekeepingDatabaseFilePath,
      householdInventoryDatabaseFilePath: launcherOptions.householdInventoryDatabaseFilePath,
      householdShoppingListDatabaseFilePath: launcherOptions.householdShoppingListDatabaseFilePath,
      galleryDatabaseFilePath: launcherOptions.galleryDatabaseFilePath,
      galleryObjectRootPath: launcherOptions.galleryObjectRootPath,
      inventoryShoppingDatabaseFilePath,
    }) + '\n');
  }

  try {
    const launcher = await startOutcomeLabDemoLauncher(launcherOptions);
    return {
      ...launcher,
      stop: async () => {
        await launcher.stop();
        try {
          assertInventoryDatabaseReadable(inventoryShoppingDatabaseFilePath);
        } finally {
          rmSync(testRoot, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    rmSync(testRoot, { recursive: true, force: true });
    throw error;
  }
}

describe('Gallery Migration Demo Server & Reproducibility', () => {
  test('16. loopback-only route availability and HTTP 200 responses', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      equal(launcher.host, '127.0.0.1');

      // Test Gallery HTML route
      const htmlRes = await fetch(launcher.galleryHtmlUrl);
      equal(htmlRes.status, 200);
      equal(htmlRes.headers.get('content-type')?.includes('text/html'), true);
      const htmlText = await htmlRes.text();
      match(htmlText, /Synthetic Gallery Migration Preview/);

      // Test Gallery JSON route
      const jsonRes = await fetch(launcher.galleryJsonUrl);
      equal(jsonRes.status, 200);
      equal(jsonRes.headers.get('content-type')?.includes('application/json'), true);
      const jsonBody = (await jsonRes.json()) as Record<string, unknown>;
      equal(jsonBody.status, 'success');
      ok(typeof jsonBody.sourceHash === 'string');
      ok(typeof jsonBody.acceptedCount === 'number');
    } finally {
      await launcher.stop();
    }
  });

  test('17. Accounting route non-regression', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      // Confirm accounting HTML route
      const htmlRes = await fetch(launcher.htmlUrl);
      equal(htmlRes.status, 200);
      const htmlText = await htmlRes.text();
      match(htmlText, /Accounting Outcome Lab/);

      // Confirm accounting JSON route
      const jsonRes = await fetch(launcher.jsonUrl);
      equal(jsonRes.status, 200);
      const jsonBody = (await jsonRes.json()) as Record<string, unknown>;
      equal(jsonBody.status, 'success');
    } finally {
      await launcher.stop();
    }
  });

  test('18. two-run reproducibility', async () => {
    const launcher1 = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    let json1: Record<string, unknown>;
    try {
      const res = await fetch(launcher1.galleryJsonUrl);
      json1 = (await res.json()) as Record<string, unknown>;
    } finally {
      await launcher1.stop();
    }

    const launcher2 = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    let json2: Record<string, unknown>;
    try {
      const res = await fetch(launcher2.galleryJsonUrl);
      json2 = (await res.json()) as Record<string, unknown>;
    } finally {
      await launcher2.stop();
    }

    // Exclude port/URL differences and compare substantive JSON payload
    equal(json1.sourceHash, json2.sourceHash);
    equal(json1.acceptedCount, json2.acceptedCount);
    equal(json1.rejectedCount, json2.rejectedCount);
    equal(json1.duplicateCount, json2.duplicateCount);
    equal(json1.privacyExcludedCount, json2.privacyExcludedCount);
    equal(json1.unresolvedAlbumRefCount, json2.unresolvedAlbumRefCount);
    equal(json1.unresolvedTagRefCount, json2.unresolvedTagRefCount);
    equal(json1.acceptedByteTotal, json2.acceptedByteTotal);
    deepStrictEqual(json1.mimeDistribution, json2.mimeDistribution);
    deepStrictEqual(json1.rejectionReasons, json2.rejectionReasons);
    deepStrictEqual(json1.completion, json2.completion);
    equal(json1.isReproducible, true);
    equal(json2.isReproducible, true);
  });
});
