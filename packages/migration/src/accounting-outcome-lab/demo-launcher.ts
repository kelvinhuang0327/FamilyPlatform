import { createOutcomeLabServer } from './outcome-lab-service.js';
import type { AccountingTrustedContextResolver } from '../accounting/node-http-server.js';
import type { AccountingUserSurface } from '../accounting/user-surface.js';
import type {
  HouseholdInventoryUserSurface,
} from '../household-inventory/user-surface.js';
import type {
  HouseholdShoppingListUserSurface,
} from '../household-shopping-list/user-surface.js';
import {
  readHousekeepingOcrServerConfiguration,
  type HousekeepingOcrServerConfiguration,
} from '../housekeeping/ocr-provider-composition.js';

export interface AccountingOutcomeLabDemoLauncherOptions {
  readonly host?: string;
  readonly port?: number;
  readonly silent?: boolean;
  readonly housekeepingDatabaseFilePath?: string | undefined;
  readonly resolveHousekeepingTrustedContext?: AccountingTrustedContextResolver;
  readonly housekeepingSeedHouseholdId?: string | undefined;
  readonly housekeepingOcrServerConfig?: HousekeepingOcrServerConfiguration | undefined;
  readonly accountingUserSurface?: AccountingUserSurface | undefined;
  readonly householdInventoryUserSurface?: HouseholdInventoryUserSurface | undefined;
  readonly householdInventoryDatabaseFilePath?: string | undefined;
  readonly resolveHouseholdInventoryTrustedContext?: AccountingTrustedContextResolver;
  readonly householdInventoryClock?: import('@family-platform/domain').Clock | undefined;
  readonly householdShoppingListUserSurface?: HouseholdShoppingListUserSurface | undefined;
  readonly householdShoppingListDatabaseFilePath?: string | undefined;
  readonly inventoryShoppingDatabaseFilePath?: string | undefined;
  readonly galleryDatabaseFilePath?: string | undefined;
  readonly galleryObjectRootPath?: string | undefined;
  readonly galleryScopeId?: string | undefined;
}

export interface AccountingOutcomeLabDemoLauncherInstance {
  readonly host: string;
  readonly port: number;
  readonly baseUrl: string;
  readonly controlCenterHtmlUrl: string;
  readonly controlCenterJsonUrl: string;
  readonly htmlUrl: string;
  readonly jsonUrl: string;
  readonly galleryHtmlUrl: string;
  readonly galleryJsonUrl: string;
  readonly galleryImportHtmlUrl: string;
  readonly galleryImportJsonUrl: string;
  readonly housekeepingHtmlUrl?: string;
  readonly housekeepingApiUrl?: string;
  readonly accountingHtmlUrl?: string;
  readonly householdInventoryHtmlUrl?: string;
  readonly householdShoppingListHtmlUrl?: string;
  stop(): Promise<void>;
}

export async function startAccountingOutcomeLabDemoLauncher(
  options: AccountingOutcomeLabDemoLauncherOptions = {},
): Promise<AccountingOutcomeLabDemoLauncherInstance> {
  const host = options.host ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error('Accounting Outcome Lab server is loopback-only (127.0.0.1).');
  }

  const port = options.port ?? (process.env.PORT ? parseInt(process.env.PORT, 10) : 0);
  const server = createOutcomeLabServer({
    host,
    port,
    housekeepingDatabaseFilePath: options.housekeepingDatabaseFilePath,
    resolveHousekeepingTrustedContext: options.resolveHousekeepingTrustedContext,
    housekeepingSeedHouseholdId: options.housekeepingSeedHouseholdId,
    housekeepingOcrServerConfig: options.housekeepingOcrServerConfig,
    accountingUserSurface: options.accountingUserSurface,
    householdInventoryUserSurface: options.householdInventoryUserSurface,
    householdInventoryDatabaseFilePath: options.householdInventoryDatabaseFilePath,
    resolveHouseholdInventoryTrustedContext: options.resolveHouseholdInventoryTrustedContext,
    householdInventoryClock: options.householdInventoryClock,
    householdShoppingListUserSurface: options.householdShoppingListUserSurface,
    householdShoppingListDatabaseFilePath: options.householdShoppingListDatabaseFilePath,
    inventoryShoppingDatabaseFilePath: options.inventoryShoppingDatabaseFilePath,
    galleryDatabaseFilePath: options.galleryDatabaseFilePath,
    galleryObjectRootPath: options.galleryObjectRootPath,
    galleryScopeId: options.galleryScopeId,
  });
  const bound = await server.start();

  const baseUrl = `http://${bound.host}:${bound.port}`;
  const controlCenterHtmlUrl = `${baseUrl}/demo`;
  const controlCenterJsonUrl = `${baseUrl}/demo/status.json`;
  const htmlUrl = `${baseUrl}/demo/accounting-outcomes`;
  const jsonUrl = `${baseUrl}/demo/accounting-outcomes.json`;
  const galleryHtmlUrl = `${baseUrl}/demo/gallery-migration`;
  const galleryJsonUrl = `${baseUrl}/demo/gallery-migration.json`;
  const galleryImportHtmlUrl = `${baseUrl}/demo/gallery-import`;
  const galleryImportJsonUrl = `${baseUrl}/demo/gallery-import.json`;
  const housekeepingHtmlUrl = `${baseUrl}/housekeeping`;
  const housekeepingApiUrl = `${baseUrl}/housekeeping/api/records`;
  const accountingHtmlUrl = `${baseUrl}/accounting`;
  const householdInventoryHtmlUrl = `${baseUrl}/inventory`;
  const householdShoppingListHtmlUrl = `${baseUrl}/shopping-list`;

  if (!options.silent) {
    console.log('[Synthetic Evaluation] Family Migration Control Center Demo Server');
    console.log(`Server listening on loopback ${baseUrl}`);
    console.log(`HTML Unified Control Center URL: ${controlCenterHtmlUrl}`);
    console.log(`JSON Unified Status URL: ${controlCenterJsonUrl}`);
    console.log(`HTML Outcome Lab URL: ${htmlUrl}`);
    console.log(`JSON Outcome Lab URL: ${jsonUrl}`);
    console.log(`HTML Gallery Migration URL: ${galleryHtmlUrl}`);
    console.log(`JSON Gallery Migration URL: ${galleryJsonUrl}`);
    console.log(`HTML Gallery Import URL: ${galleryImportHtmlUrl}`);
    console.log(`JSON Gallery Import URL: ${galleryImportJsonUrl}`);
    console.log(`HTML Housekeeping URL: ${housekeepingHtmlUrl}`);
    console.log(`Housekeeping API URL: ${housekeepingApiUrl}`);
    console.log(`Accounting URL: ${accountingHtmlUrl}`);
    console.log(`Household Inventory URL: ${householdInventoryHtmlUrl}`);
    console.log(`Household Shopping List URL: ${householdShoppingListHtmlUrl}`);
  }

  return {
    host: bound.host,
    port: bound.port,
    baseUrl,
    controlCenterHtmlUrl,
    controlCenterJsonUrl,
    htmlUrl,
    jsonUrl,
    galleryHtmlUrl,
    galleryJsonUrl,
    galleryImportHtmlUrl,
    galleryImportJsonUrl,
    housekeepingHtmlUrl,
    housekeepingApiUrl,
    accountingHtmlUrl,
    householdInventoryHtmlUrl,
    householdShoppingListHtmlUrl,
    stop: async () => {
      await server.stop();
    },
  };
}

async function runCli(): Promise<void> {
  let instance: AccountingOutcomeLabDemoLauncherInstance | null = null;
  try {
    instance = await startAccountingOutcomeLabDemoLauncher({
      housekeepingOcrServerConfig: readHousekeepingOcrServerConfiguration(process.env),
    });

    const shutdown = async (signal: string) => {
      console.log(`Received ${signal}, shutting down Accounting Outcome Lab Demo Server...`);
      if (instance) {
        await instance.stop();
        instance = null;
      }
      process.exit(0);
    };

    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
  } catch (err) {
    console.error('Failed to start Accounting Outcome Lab Demo Server:', err);
    process.exit(1);
  }
}

if (
  process.argv[1] &&
  (process.argv[1].endsWith('demo-launcher.ts') ||
    process.argv[1].endsWith('demo-launcher.js') ||
    import.meta.url === `file://${process.argv[1]}`)
) {
  void runCli();
}
