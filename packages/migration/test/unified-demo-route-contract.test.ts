import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAccountingOutcomeLabDemoLauncher as startOutcomeLabDemoLauncher } from '../src/accounting-outcome-lab/demo-launcher.js';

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
  const testRoot = mkdtempSync(join(tmpdir(), 'fp2p23-demo-routes-'));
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

interface RouteContractSpec {
  readonly route: string;
  readonly kind: 'html' | 'json';
  readonly expectedContentType: string;
  readonly pairedRoute: string;
  readonly expectedFieldOrMarker: string;
}

const ROUTE_CONTRACTS: readonly RouteContractSpec[] = [
  {
    route: '/demo',
    kind: 'html',
    expectedContentType: 'text/html',
    pairedRoute: '/demo/status.json',
    expectedFieldOrMarker: 'Unified Family Migration Control Center',
  },
  {
    route: '/demo/status.json',
    kind: 'json',
    expectedContentType: 'application/json',
    pairedRoute: '/demo',
    expectedFieldOrMarker: 'project',
  },
  {
    route: '/demo/accounting-outcomes',
    kind: 'html',
    expectedContentType: 'text/html',
    pairedRoute: '/demo/accounting-outcomes.json',
    expectedFieldOrMarker: 'Accounting Outcome Lab',
  },
  {
    route: '/demo/accounting-outcomes.json',
    kind: 'json',
    expectedContentType: 'application/json',
    pairedRoute: '/demo/accounting-outcomes',
    expectedFieldOrMarker: 'actualResult',
  },
  {
    route: '/demo/gallery-migration',
    kind: 'html',
    expectedContentType: 'text/html',
    pairedRoute: '/demo/gallery-migration.json',
    expectedFieldOrMarker: 'Gallery Migration Preview',
  },
  {
    route: '/demo/gallery-migration.json',
    kind: 'json',
    expectedContentType: 'application/json',
    pairedRoute: '/demo/gallery-migration',
    expectedFieldOrMarker: 'totalMediaEntries',
  },
  {
    route: '/demo/gallery-import',
    kind: 'html',
    expectedContentType: 'text/html',
    pairedRoute: '/demo/gallery-import.json',
    expectedFieldOrMarker: 'Gallery Import',
  },
  {
    route: '/demo/gallery-import.json',
    kind: 'json',
    expectedContentType: 'application/json',
    pairedRoute: '/demo/gallery-import',
    expectedFieldOrMarker: 'commitResult',
  },
];

describe('Unified Demo Eight-Route HTTP Contract Hardening', () => {
  it('1. All eight demo routes return HTTP 200 and exact Content-Type headers', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      for (const spec of ROUTE_CONTRACTS) {
        const res = await fetch(`${launcher.baseUrl}${spec.route}`);
        assert.equal(
          res.status,
          200,
          `Route ${spec.route} returned status ${res.status}, expected 200`,
        );

        const contentType = res.headers.get('content-type') ?? '';
        assert.ok(
          contentType.includes(spec.expectedContentType),
          `Route ${spec.route} Content-Type '${contentType}' does not include '${spec.expectedContentType}'`,
        );
      }
    } finally {
      await launcher.stop();
    }
  });

  it('2. All four JSON endpoints produce valid non-null JSON bodies without HTML markers', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const jsonSpecs = ROUTE_CONTRACTS.filter(s => s.kind === 'json');
      for (const spec of jsonSpecs) {
        const res = await fetch(`${launcher.baseUrl}${spec.route}`);
        const bodyText = await res.text();

        assert.ok(
          !bodyText.trimStart().startsWith('<!') && !bodyText.trimStart().startsWith('<html'),
          `JSON route ${spec.route} body must not start with HTML markers`,
        );

        let parsed: unknown;
        assert.doesNotThrow(() => {
          parsed = JSON.parse(bodyText);
        }, `JSON route ${spec.route} body failed JSON.parse`);

        assert.ok(
          parsed !== null && typeof parsed === 'object',
          `JSON route ${spec.route} parsed output must be a non-null object`,
        );

        assert.ok(
          spec.expectedFieldOrMarker in (parsed as Record<string, unknown>),
          `JSON route ${spec.route} missing expected property '${spec.expectedFieldOrMarker}'`,
        );
      }
    } finally {
      await launcher.stop();
    }
  });

  it('3. All four HTML endpoints produce valid HTML markup with expected landmarks', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const htmlSpecs = ROUTE_CONTRACTS.filter(s => s.kind === 'html');
      for (const spec of htmlSpecs) {
        const res = await fetch(`${launcher.baseUrl}${spec.route}`);
        const bodyText = await res.text();

        assert.ok(
          bodyText.includes('<!DOCTYPE html>') || bodyText.includes('<html'),
          `HTML route ${spec.route} must contain valid HTML structure`,
        );

        assert.ok(
          bodyText.includes(spec.expectedFieldOrMarker),
          `HTML route ${spec.route} missing landmark text '${spec.expectedFieldOrMarker}'`,
        );

        assert.throws(() => {
          JSON.parse(bodyText);
        }, `HTML route ${spec.route} should not parse as valid top-level JSON`);
      }
    } finally {
      await launcher.stop();
    }
  });

  it('4. Paired HTML and JSON endpoints are not cross-wired', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      for (const spec of ROUTE_CONTRACTS) {
        const primaryRes = await fetch(`${launcher.baseUrl}${spec.route}`);
        const primaryText = await primaryRes.text();

        const pairedRes = await fetch(`${launcher.baseUrl}${spec.pairedRoute}`);
        const pairedText = await pairedRes.text();

        assert.notEqual(
          primaryText,
          pairedText,
          `Route ${spec.route} and paired route ${spec.pairedRoute} returned identical bodies`,
        );

        const primaryCt = primaryRes.headers.get('content-type') ?? '';
        const pairedCt = pairedRes.headers.get('content-type') ?? '';
        assert.notEqual(
          primaryCt,
          pairedCt,
          `Route ${spec.route} and paired route ${spec.pairedRoute} returned identical Content-Type`,
        );
      }
    } finally {
      await launcher.stop();
    }
  });

  it('5. All JSON routes are deterministic across consecutive requests', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const jsonSpecs = ROUTE_CONTRACTS.filter(s => s.kind === 'json');
      for (const spec of jsonSpecs) {
        const res1 = await fetch(`${launcher.baseUrl}${spec.route}`);
        const text1 = await res1.text();

        const res2 = await fetch(`${launcher.baseUrl}${spec.route}`);
        const text2 = await res2.text();

        assert.equal(
          text1,
          text2,
          `JSON route ${spec.route} returned non-deterministic responses on consecutive fetches`,
        );
      }
    } finally {
      await launcher.stop();
    }
  });

  it('6. Specific payload contracts for /demo/status.json', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const data = (await res.json()) as Record<string, any>;

      assert.ok(data.project && data.project.projectName === 'Family-Platform2');
      assert.ok(data.accounting && typeof data.accounting.acceptedCount === 'number');
      assert.ok(data.galleryPreview && data.galleryPreview.backupVersion === '2.0');
      assert.ok(data.galleryImport && typeof data.galleryImport.committedMediaCount === 'number');
      assert.ok(data.completion && typeof data.completion.implementedScopeCompletion === 'object');

      const impl = data.completion.implementedScopeCompletion;
      assert.ok(impl.completedChecks <= impl.totalChecks);
    } finally {
      await launcher.stop();
    }
  });

  it('7. Specific payload contract for /demo/gallery-import.json', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo/gallery-import.json`);
      const contentType = res.headers.get('content-type') ?? '';
      assert.ok(contentType.includes('application/json'));

      const data = (await res.json()) as Record<string, any>;
      assert.equal(data.status, 'success');
      assert.equal(data.isSyntheticEvaluation, true);
      assert.ok(data.commitResult && typeof data.commitResult.committedMediaCount === 'number');
      assert.ok(data.previewResult && typeof data.previewResult.acceptedCount === 'number');
      assert.equal(data.privacyBoundaryPassed, true);
    } finally {
      await launcher.stop();
    }
  });
});
