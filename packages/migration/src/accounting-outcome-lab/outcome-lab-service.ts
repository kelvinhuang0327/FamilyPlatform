import * as http from 'node:http';
import * as path from 'node:path';
import type {
  AccountingAuthorizationPort,
  AccountingCapability,
  AccountingSessionIdGenerator,
  Clock,
} from '@family-platform/domain';
import type { AccountingTrustedContextResolver } from '../accounting/node-http-server.js';
import {
  createAccountingTrustedSessionResolver,
  type AccountingVerifiedSession,
} from '../accounting/trusted-session-resolver.js';
import { executeSyntheticAccountingMigrationWorkflow, type ActualMigrationResult } from './actual-result.js';
import { computeOutcomeLabCompletion, type OverallCompletion } from './completion.js';
import {
  generateSyntheticMonthlySpendingDataset,
  hashMonthlySeries,
  validateMonthlySeries,
  type MonthlySpendingDataset,
} from './dataset.js';
import {
  evaluateForecastAgainstHoldout,
  trainExponentialSmoothingModel,
  type ForecastEvaluation,
  type TrainedExponentialSmoothingModel,
} from './forecast-model.js';
import { renderOutcomeLabHtml } from './html-template.js';
import {
  runRetrainingComparison,
  type RetrainingComparisonResult,
} from './retraining.js';
import { runGalleryMigrationPreview, renderGalleryMigrationHtml } from '../gallery-migration/index.js';
import {
  executeSyntheticGalleryMigrationCommitWorkflow,
  computeGalleryCommitCompletion,
  renderGalleryImportCommitHtml,
} from '../gallery-migration/index.js';
import { syntheticGalleryBackupV2 } from '../../test/fixtures/synthetic-gallery-backup-v2.js';

import {
  computeUnifiedControlCenterResult,
  renderUnifiedControlCenterHtml,
} from '../unified-control-center/index.js';
import { runSyntheticHousekeepingMigration } from '../unified-control-center/housekeeping-migration.js';
import {
  createHousekeepingUserSurface,
  HOUSEKEEPING_USER_SURFACE_PATH,
  type HousekeepingUserSurface,
} from '../housekeeping/user-surface.js';
import { createDeterministicFakeHousekeepingOcrProvider } from '../housekeeping/ocr.js';
import type { HousekeepingOcrServerConfiguration } from '../housekeeping/ocr-provider-composition.js';
import { renderFamilyHomePage } from '../family-home.js';
import {
  createGalleryUserSurface,
  GALLERY_USER_SURFACE_PATH,
  type GalleryUserSurface,
} from '../gallery-user-surface.js';
import { renderColorMatchPage } from '../kids-zone/color-match-page.js';
import { renderShapeMatchPage } from '../kids-zone/shape-match-page.js';
import { renderKidsZoneLandingPage, renderStoryPage } from '../kids-zone/story-page.js';
import { renderMissionPage } from '../mission-flow/mission-page.js';
import { MISSION_EXPORT_PATH, serveMissionPdfExport } from '../mission-flow/mission-server.js';
import {
  createInventoryShoppingUserSurface,
  INVENTORY_SHOPPING_PATH,
  type InventoryShoppingUserSurface,
} from '@family-platform/inventory-shopping';
import {
  createAccountingUserSurface,
  ACCOUNTING_USER_SURFACE_PATH,
  type AccountingUserSurface,
} from '../accounting/user-surface.js';
import {
  createHouseholdInventoryUserSurface,
  HOUSEHOLD_INVENTORY_ALIAS_PATH,
  HOUSEHOLD_INVENTORY_USER_SURFACE_PATH,
  type HouseholdInventoryUserSurface,
} from '../household-inventory/user-surface.js';
import {
  createHouseholdShoppingListUserSurface,
  HOUSEHOLD_SHOPPING_LIST_USER_SURFACE_PATH,
  type HouseholdShoppingListUserSurface,
} from '../household-shopping-list/user-surface.js';
import { createAccountingMigrationApplication } from '../accounting/composition.js';
import { InMemoryAccountingMigrationRepository } from '../accounting/in-memory-repository.js';
import { InMemoryAccountingSessionRepository } from '../accounting/in-memory-session-repository.js';
import { createAccountingMigrationSessionWorkflow } from '../accounting/session-workflow.js';
import { commitAccountingMigration } from '../accounting/commit.js';
import { planAccountingMigration } from '../accounting/plan.js';
import { previewAccountingBackup } from '../accounting/preview.js';
import { validAccountingBackupV2 } from '../../test/fixtures/valid-accounting-backup-v2.js';
import { explicitTransactionCurrencies } from '../../test/fixtures/accounting-application-core.js';

const DEFAULT_DEMO_HOUSEKEEPING_HOUSEHOLD_ID = 'household-1';
const DEFAULT_DEMO_HOUSEKEEPING_SUBJECT_ID = 'subject-housekeeping-demo';
const DEFAULT_DEMO_HOUSEKEEPING_AUTHORIZATION_EPOCH = 'authorization-epoch-housekeeping-demo';

const DEFAULT_DEMO_ACCOUNTING_HOUSEHOLD_ID = 'household-1';
const DEFAULT_DEMO_ACCOUNTING_SUBJECT_ID = 'subject-housekeeping-demo';
const DEFAULT_DEMO_ACCOUNTING_AUTHORIZATION_EPOCH = 'authorization-epoch-housekeeping-demo';
const DEFAULT_DEMO_INVENTORY_SHOPPING_HOUSEHOLD_ID = 'household-1';
const DEFAULT_GALLERY_DATABASE_FILE_PATH = path.join(process.cwd(), '.runtime', 'gallery-canonical.sqlite');
const DEFAULT_GALLERY_OBJECT_ROOT_PATH = path.join(process.cwd(), '.runtime', 'gallery-canonical-objects');

const createDefaultDemoHousekeepingTrustedContextResolver = (): AccountingTrustedContextResolver => {
  const session: AccountingVerifiedSession = {
    subjectId: DEFAULT_DEMO_HOUSEKEEPING_SUBJECT_ID,
    actor: {
      subjectId: DEFAULT_DEMO_HOUSEKEEPING_SUBJECT_ID,
      householdId: DEFAULT_DEMO_HOUSEKEEPING_HOUSEHOLD_ID,
    },
    authorizedHouseholdId: DEFAULT_DEMO_HOUSEKEEPING_HOUSEHOLD_ID,
    authorizationEpoch: DEFAULT_DEMO_HOUSEKEEPING_AUTHORIZATION_EPOCH,
    active: true,
    revoked: false,
  };

  return createAccountingTrustedSessionResolver({
    resolveVerifiedSession: () => structuredClone(session),
  });
};

export interface OutcomeLabResult {
  readonly status: 'success';
  readonly isSyntheticEvaluation: true;
  readonly dataset: MonthlySpendingDataset;
  readonly datasetHash: string;
  readonly actualResult: ActualMigrationResult;
  readonly forecastModel: TrainedExponentialSmoothingModel;
  readonly forecastEvaluation: ForecastEvaluation;
  readonly retrainingComparison: RetrainingComparisonResult;
  readonly completion: OverallCompletion;
  readonly isReproducible: boolean;
  readonly htmlText: string;
}

async function executeSinglePass(): Promise<{
  readonly actualResult: ActualMigrationResult;
  readonly dataset: MonthlySpendingDataset;
  readonly datasetHash: string;
  readonly forecastModel: TrainedExponentialSmoothingModel;
  readonly forecastEvaluation: ForecastEvaluation;
  readonly retrainingComparison: RetrainingComparisonResult;
}> {
  const actualResult = await executeSyntheticAccountingMigrationWorkflow();
  const dataset = generateSyntheticMonthlySpendingDataset();
  const validity = validateMonthlySeries(dataset.observations);
  if (!validity.ok) {
    throw new Error(`Dataset validation failed: ${validity.reason}`);
  }
  const datasetHash = hashMonthlySeries(dataset.observations);

  const trainingWindow = dataset.observations.slice(0, 18);
  const holdoutWindow = dataset.observations.slice(18, 24);

  const trainingResult = trainExponentialSmoothingModel(trainingWindow);
  if (!trainingResult.ok) {
    throw new Error(`Forecast model training failed: ${trainingResult.reason}`);
  }
  const forecastModel = trainingResult.model;
  const forecastEvaluation = evaluateForecastAgainstHoldout(forecastModel, holdoutWindow);

  const retrainingOutcome = runRetrainingComparison(dataset.observations);
  if (!retrainingOutcome.ok) {
    throw new Error(`Retraining comparison failed: ${retrainingOutcome.reason}`);
  }
  const retrainingComparison = retrainingOutcome.comparison;

  return {
    actualResult,
    dataset,
    datasetHash,
    forecastModel,
    forecastEvaluation,
    retrainingComparison,
  };
}

export async function runAccountingOutcomeLab(
  isLoopbackOnly = true,
): Promise<OutcomeLabResult> {
  const pass1 = await executeSinglePass();
  const pass2 = await executeSinglePass();

  const isReproducible =
    pass1.datasetHash === pass2.datasetHash &&
    pass1.forecastModel.selectedAlpha === pass2.forecastModel.selectedAlpha &&
    pass1.forecastEvaluation.mae === pass2.forecastEvaluation.mae &&
    pass1.retrainingComparison.mae.absoluteDelta ===
      pass2.retrainingComparison.mae.absoluteDelta &&
    pass1.actualResult.acceptedCount === pass2.actualResult.acceptedCount &&
    pass1.actualResult.committedLedgerRowCount ===
      pass2.actualResult.committedLedgerRowCount;

  const completion = computeOutcomeLabCompletion({
    actualResult: pass1.actualResult,
    dataset: pass1.dataset,
    datasetHash: pass1.datasetHash,
    forecastModel: pass1.forecastModel,
    forecastEvaluation: pass1.forecastEvaluation,
    retrainingComparison: pass1.retrainingComparison,
    isReproducible,
    isLoopbackOnly,
  });

  const htmlText = renderOutcomeLabHtml({
    actualResult: pass1.actualResult,
    datasetHash: pass1.datasetHash,
    forecastModel: pass1.forecastModel,
    forecastEvaluation: pass1.forecastEvaluation,
    retrainingComparison: pass1.retrainingComparison,
    completion,
  });

  return {
    status: 'success',
    isSyntheticEvaluation: true,
    dataset: pass1.dataset,
    datasetHash: pass1.datasetHash,
    actualResult: pass1.actualResult,
    forecastModel: pass1.forecastModel,
    forecastEvaluation: pass1.forecastEvaluation,
    retrainingComparison: pass1.retrainingComparison,
    completion,
    isReproducible,
    htmlText,
  };
}

export interface OutcomeLabServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly housekeepingDatabaseFilePath?: string | undefined;
  readonly resolveHousekeepingTrustedContext?: AccountingTrustedContextResolver | undefined;
  readonly housekeepingSeedHouseholdId?: string | undefined;
  readonly housekeepingOcrServerConfig?: HousekeepingOcrServerConfiguration | undefined;
  readonly accountingUserSurface?: AccountingUserSurface | undefined;
  readonly householdInventoryUserSurface?: HouseholdInventoryUserSurface | undefined;
  readonly householdInventoryDatabaseFilePath?: string | undefined;
  readonly resolveHouseholdInventoryTrustedContext?: AccountingTrustedContextResolver | undefined;
  readonly householdInventoryClock?: Clock | undefined;
  readonly householdShoppingListUserSurface?: HouseholdShoppingListUserSurface | undefined;
  readonly householdShoppingListDatabaseFilePath?: string | undefined;
  readonly inventoryShoppingHouseholdId?: string | undefined;
  readonly inventoryShoppingDatabaseFilePath?: string | undefined;
  readonly galleryDatabaseFilePath?: string | undefined;
  readonly galleryObjectRootPath?: string | undefined;
  readonly galleryScopeId?: string | undefined;
}

export interface OutcomeLabServer {
  start(): Promise<{ readonly host: string; readonly port: number }>;
  stop(): Promise<void>;
  readonly baseUrl: string | undefined;
}

export function createOutcomeLabServer(
  options: OutcomeLabServerOptions = {},
): OutcomeLabServer {
  const host = options.host ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error('Accounting Outcome Lab server is loopback-only (127.0.0.1).');
  }

  let server: http.Server | null = null;
  let activePort: number | undefined = undefined;
  let housekeepingSurface: HousekeepingUserSurface | null = null;
  let accountingSurface: AccountingUserSurface | null = null;
  let householdInventorySurface: HouseholdInventoryUserSurface | null = null;
  let householdShoppingListSurface: HouseholdShoppingListUserSurface | null = null;
  let gallerySurface: GalleryUserSurface | null = null;
  let inventoryShoppingSurface: InventoryShoppingUserSurface | null = null;

  const createDefaultAccountingUserSurface = (): AccountingUserSurface => {
    const repository = new InMemoryAccountingMigrationRepository();
    const clock: Clock = { now: () => 1_784_937_600_000 };
    const actor = {
      subjectId: DEFAULT_DEMO_ACCOUNTING_SUBJECT_ID,
      householdId: DEFAULT_DEMO_ACCOUNTING_HOUSEHOLD_ID,
    };
    const authorization: AccountingAuthorizationPort = {
      authorize: request => request.subjectId === actor.subjectId
        && request.householdId === actor.householdId
        && request.capability === ('accounting.ledger.read' satisfies AccountingCapability)
        ? 'allow'
        : 'deny',
    };
    const preview = previewAccountingBackup(
      structuredClone(validAccountingBackupV2),
      DEFAULT_DEMO_ACCOUNTING_HOUSEHOLD_ID,
    );
    const plan = planAccountingMigration(preview, explicitTransactionCurrencies);
    if (plan.status !== 'ready') throw new Error('Default Accounting fixture could not be planned.');
    const committed = commitAccountingMigration({ plan: plan.plan, repository, clock });
    if (committed.status !== 'committed') throw new Error('Default Accounting fixture could not be committed.');
    const service = createAccountingMigrationApplication({ authorization, repository, clock });
    const sessionIdGenerator: AccountingSessionIdGenerator = { generate: () => 'accounting-surface-session' };
    const workflow = createAccountingMigrationSessionWorkflow({
      service,
      sessionRepository: new InMemoryAccountingSessionRepository(),
      authorization,
      clock,
      sessionIdGenerator,
      sessionTtlMs: 5 * 60 * 1000,
    });
    const resolveTrustedContext = createAccountingTrustedSessionResolver({
      resolveVerifiedSession: () => ({
        subjectId: actor.subjectId,
        actor,
        authorizedHouseholdId: actor.householdId,
        authorizationEpoch: DEFAULT_DEMO_ACCOUNTING_AUTHORIZATION_EPOCH,
        active: true,
        revoked: false,
      }),
    });
    return createAccountingUserSurface({ workflow, resolveTrustedContext });
  };

  return {
    get baseUrl() {
      return activePort !== undefined ? `http://${host}:${activePort}` : undefined;
    },
    async start() {
      const outcomeLabData = await runAccountingOutcomeLab(host === '127.0.0.1');
      const galleryData = runGalleryMigrationPreview(syntheticGalleryBackupV2, host === '127.0.0.1');
      const galleryHtml = renderGalleryMigrationHtml(galleryData);

      const galleryCommitData1 = executeSyntheticGalleryMigrationCommitWorkflow();
      const galleryCommitData2 = executeSyntheticGalleryMigrationCommitWorkflow();
      const isGalleryCommitReproducible =
        galleryCommitData1.sourceHash === galleryCommitData2.sourceHash &&
        galleryCommitData1.commitResult.importRunId === galleryCommitData2.commitResult.importRunId &&
        galleryCommitData1.commitResult.committedMediaCount === galleryCommitData2.commitResult.committedMediaCount &&
        galleryCommitData1.commitResult.committedByteTotal === galleryCommitData2.commitResult.committedByteTotal;

      const galleryCommitCompletion = computeGalleryCommitCompletion({
        workflowResult: galleryCommitData1,
        isReproducible: isGalleryCommitReproducible,
        isLoopbackOnly: host === '127.0.0.1',
      });
      const galleryCommitHtml = renderGalleryImportCommitHtml({
        workflowResult: galleryCommitData1,
        completion: galleryCommitCompletion,
      });

      const unifiedControlCenterResult = computeUnifiedControlCenterResult({
        outcomeLabData,
        galleryData,
        galleryCommitData: galleryCommitData1,
        galleryCommitCompletion,
        housekeepingMigrationChecks: runSyntheticHousekeepingMigration(),
        host,
        isLoopbackOnly: host === '127.0.0.1',
      });
      const unifiedControlCenterHtml = renderUnifiedControlCenterHtml(unifiedControlCenterResult);
      housekeepingSurface = createHousekeepingUserSurface({
        databaseFilePath: options.housekeepingDatabaseFilePath,
        resolveTrustedContext: options.resolveHousekeepingTrustedContext
          ?? createDefaultDemoHousekeepingTrustedContextResolver(),
        seedHouseholdId: options.housekeepingSeedHouseholdId ?? DEFAULT_DEMO_HOUSEKEEPING_HOUSEHOLD_ID,
        ocrProvider: createDeterministicFakeHousekeepingOcrProvider(),
        ocrServerConfig: options.housekeepingOcrServerConfig,
      });
      accountingSurface = options.accountingUserSurface ?? createDefaultAccountingUserSurface();
      householdInventorySurface = options.householdInventoryUserSurface ?? createHouseholdInventoryUserSurface({
        databaseFilePath: options.householdInventoryDatabaseFilePath,
        resolveTrustedContext: options.resolveHouseholdInventoryTrustedContext
          ?? createDefaultDemoHousekeepingTrustedContextResolver(),
        clock: options.householdInventoryClock,
      });
      householdShoppingListSurface = options.householdShoppingListUserSurface
        ?? createHouseholdShoppingListUserSurface({
          databaseFilePath: options.householdShoppingListDatabaseFilePath,
          inventoryDatabaseFilePath: options.householdInventoryDatabaseFilePath,
          resolveTrustedContext: options.resolveHouseholdInventoryTrustedContext
            ?? createDefaultDemoHousekeepingTrustedContextResolver(),
          clock: options.householdInventoryClock,
        });
      gallerySurface = createGalleryUserSurface({
        databaseFilePath: options.galleryDatabaseFilePath ?? DEFAULT_GALLERY_DATABASE_FILE_PATH,
        objectRootPath: options.galleryObjectRootPath ?? DEFAULT_GALLERY_OBJECT_ROOT_PATH,
        scopeId: options.galleryScopeId,
      });
      inventoryShoppingSurface = createInventoryShoppingUserSurface({
        householdId: options.inventoryShoppingHouseholdId ?? DEFAULT_DEMO_INVENTORY_SHOPPING_HOUSEHOLD_ID,
        ...(options.inventoryShoppingDatabaseFilePath === undefined
          ? {}
          : { databaseFilePath: options.inventoryShoppingDatabaseFilePath }),
      });

      const sendHtml = (res: http.ServerResponse, body: string) => {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(body);
      };

      const sendJson = (res: http.ServerResponse, payload: unknown) => {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(payload, null, 2));
      };

      server = http.createServer((req, res) => {
        const url = new URL(req.url ?? '/', `http://${req.headers.host}`);

        if (url.pathname === INVENTORY_SHOPPING_PATH
          || url.pathname.startsWith(INVENTORY_SHOPPING_PATH + '/')) {
          void inventoryShoppingSurface?.handleRequest(req, res);
          return;
        }

        if (url.pathname === MISSION_EXPORT_PATH) {
          void serveMissionPdfExport(req, res);
          return;
        }

        if (url.pathname === GALLERY_USER_SURFACE_PATH
          || url.pathname.startsWith(GALLERY_USER_SURFACE_PATH + '/')) {
          void gallerySurface?.handleRequest(req, res);
          return;
        }

        if (url.pathname === HOUSEKEEPING_USER_SURFACE_PATH
          || url.pathname.startsWith(HOUSEKEEPING_USER_SURFACE_PATH + '/')) {
          void housekeepingSurface?.handleRequest(req, res);
          return;
        }

        if (url.pathname === ACCOUNTING_USER_SURFACE_PATH
          || url.pathname.startsWith(ACCOUNTING_USER_SURFACE_PATH + '/')) {
          void accountingSurface?.handleRequest(req, res);
          return;
        }

        if (url.pathname === HOUSEHOLD_INVENTORY_USER_SURFACE_PATH
          || url.pathname.startsWith(HOUSEHOLD_INVENTORY_USER_SURFACE_PATH + '/')
          || url.pathname === HOUSEHOLD_INVENTORY_ALIAS_PATH
          || url.pathname.startsWith(HOUSEHOLD_INVENTORY_ALIAS_PATH + '/')) {
          void householdInventorySurface?.handleRequest(req, res);
          return;
        }

        if (url.pathname === HOUSEHOLD_SHOPPING_LIST_USER_SURFACE_PATH
          || url.pathname.startsWith(HOUSEHOLD_SHOPPING_LIST_USER_SURFACE_PATH + '/')) {
          void householdShoppingListSurface?.handleRequest(req, res);
          return;
        }

        const isNavigationPath = url.pathname === '/'
          || url.pathname === '/kids-zone'
          || url.pathname === '/kids-zone/game/story'
          || url.pathname === '/kids-zone/game/color-match'
          || url.pathname === '/kids-zone/game/shape-match'
          || url.pathname === '/mission'
          || url.pathname === ACCOUNTING_USER_SURFACE_PATH
          || url.pathname === ACCOUNTING_USER_SURFACE_PATH + '/'
          || url.pathname === HOUSEHOLD_INVENTORY_USER_SURFACE_PATH
          || url.pathname === HOUSEHOLD_INVENTORY_USER_SURFACE_PATH + '/'
          || url.pathname === HOUSEHOLD_INVENTORY_ALIAS_PATH
          || url.pathname === HOUSEHOLD_INVENTORY_ALIAS_PATH + '/';
        if (isNavigationPath && req.method !== 'GET') {
          res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Method Not Allowed');
          return;
        }

        if (url.pathname === '/') {
          sendHtml(res, renderFamilyHomePage());
          return;
        }

        if (url.pathname === '/kids-zone') {
          sendHtml(res, renderKidsZoneLandingPage());
          return;
        }

        if (url.pathname === '/kids-zone/game/story') {
          sendHtml(res, renderStoryPage());
          return;
        }

        if (url.pathname === '/kids-zone/game/color-match') {
          sendHtml(res, renderColorMatchPage());
          return;
        }

        if (url.pathname === '/kids-zone/game/shape-match') {
          sendHtml(res, renderShapeMatchPage());
          return;
        }

        if (url.pathname === '/mission') {
          sendHtml(res, renderMissionPage());
          return;
        }

        if (url.pathname === '/demo' || url.pathname === '/demo/') {
          sendHtml(res, unifiedControlCenterHtml);
          return;
        }

        if (url.pathname === '/demo/status.json') {
          sendJson(res, unifiedControlCenterResult);
          return;
        }

        if (url.pathname === '/demo/accounting-outcomes') {
          sendHtml(res, outcomeLabData.htmlText);
          return;
        }

        if (url.pathname === '/demo/accounting-outcomes.json') {
          sendJson(res, outcomeLabData);
          return;
        }

        if (url.pathname === '/demo/gallery-migration') {
          sendHtml(res, galleryHtml);
          return;
        }

        if (url.pathname === '/demo/gallery-migration.json') {
          sendJson(res, galleryData);
          return;
        }

        if (url.pathname === '/demo/gallery-import') {
          sendHtml(res, galleryCommitHtml);
          return;
        }

        if (url.pathname === '/demo/gallery-import.json') {
          sendJson(res, {
            status: 'success',
            isSyntheticEvaluation: true,
            sourceHash: galleryCommitData1.sourceHash,
            previewResult: galleryCommitData1.previewResult,
            commitResult: galleryCommitData1.commitResult,
            restartPersistenceResult: galleryCommitData1.restartPersistenceResult,
            replayResult: galleryCommitData1.replayResult,
            rollbackResult: galleryCommitData1.rollbackResult,
            rollbackAuditResult: galleryCommitData1.rollbackAuditResult,
            privacyBoundaryPassed: galleryCommitData1.privacyBoundaryPassed,
            completion: galleryCommitCompletion,
            isReproducible: isGalleryCommitReproducible,
            isLoopbackOnly: host === '127.0.0.1',
          });
          return;
        }

        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Not Found' }));
      });

      await new Promise<void>((resolve, reject) => {
        server?.listen(options.port ?? 0, host, () => {
          const address = server?.address();
          if (address && typeof address === 'object') {
            activePort = address.port;
          }
          resolve();
        });
        server?.on('error', reject);
      });

      return { host, port: activePort! };
    },

    async stop() {
      if (server) {
        await new Promise<void>((resolve, reject) => {
          server?.close(err => (err ? reject(err) : resolve()));
        });
        server = null;
        activePort = undefined;
      }
      if (housekeepingSurface) {
        housekeepingSurface.close();
        housekeepingSurface = null;
      }
      if (accountingSurface) {
        accountingSurface.close();
        accountingSurface = null;
      }
      if (householdInventorySurface) {
        householdInventorySurface.close();
        householdInventorySurface = null;
      }
      if (householdShoppingListSurface) {
        householdShoppingListSurface.close();
        householdShoppingListSurface = null;
      }
      if (gallerySurface) {
        gallerySurface.close();
        gallerySurface = null;
      }
      if (inventoryShoppingSurface) {
        inventoryShoppingSurface.close();
        inventoryShoppingSurface = null;
      }
    },
  };
}
