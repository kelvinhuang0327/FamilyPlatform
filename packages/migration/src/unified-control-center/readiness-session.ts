import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  startAccountingOutcomeLabDemoLauncher,
  type AccountingOutcomeLabDemoLauncherInstance,
} from '../accounting-outcome-lab/demo-launcher.js';
import type { MigrationReadinessSummary } from './readiness-decision.js';

export interface ReadinessSessionOptions {
  readonly host?: string | undefined;
  readonly port?: number | undefined;
  readonly check?: boolean | undefined;
  readonly json?: boolean | undefined;
  readonly strict?: boolean | undefined;
  readonly duration?: number | undefined;
  readonly outputRoot?: string | undefined;
  readonly nodeVersion?: string | undefined;
  readonly databaseSyncAvailable?: boolean | undefined;
  readonly launcherFn?: ((options: {
    host?: string | undefined;
    port?: number | undefined;
    silent?: boolean | undefined;
  }) => Promise<AccountingOutcomeLabDemoLauncherInstance>) | undefined;
  readonly fetchFn?: typeof fetch | undefined;
  readonly logFn?: ((msg: string) => void) | undefined;
  readonly errFn?: ((msg: string) => void) | undefined;
  readonly registerSignals?: boolean | undefined;
}

export interface ReadinessRouteCheckResult {
  readonly route: string;
  readonly status: number;
  readonly contentType: string;
  readonly ok: boolean;
  readonly error?: string;
}

export interface ReadinessSessionSnapshot {
  readonly session: {
    readonly timestamp: string;
    readonly runtimeVersion: string;
    readonly baseUrl: string;
    readonly mode: 'check' | 'interactive';
  };
  readonly readiness: MigrationReadinessSummary;
  readonly findings: readonly unknown[];
}

export interface ReadinessSessionRunResult {
  readonly exitCode: number;
  readonly runtime: {
    readonly detected: string;
    readonly compatible: boolean;
    readonly databaseSync: boolean;
  };
  readonly server?: {
    readonly baseUrl: string;
    readonly htmlUrl: string;
    readonly jsonUrl: string;
  };
  readonly readiness?: MigrationReadinessSummary;
  readonly findings?: readonly unknown[];
  readonly routeChecks?: readonly ReadinessRouteCheckResult[];
  readonly snapshotPath?: string;
  readonly error?: string;
}

export interface ReadinessSessionController {
  readonly instance: AccountingOutcomeLabDemoLauncherInstance;
  readonly result: ReadinessSessionRunResult;
  stop(): Promise<void>;
}

export function isNodeVersionCompatible(detectedVersion: string): boolean {
  const clean = detectedVersion.replace(/^v/, '');
  const parts = clean.split('.');
  const majorStr = parts[0];
  const minorStr = parts[1];
  if (!majorStr || !minorStr) {
    return false;
  }
  const major = parseInt(majorStr, 10);
  const minor = parseInt(minorStr, 10);

  if (isNaN(major) || isNaN(minor)) {
    return false;
  }

  // Required: Node 24.18.0 or compatible range (>=24.18.0 <25.0.0)
  if (major === 24 && minor >= 18) {
    return true;
  }

  return false;
}

export function isDatabaseSyncAvailable(): boolean {
  try {
    return typeof DatabaseSync === 'function';
  } catch {
    return false;
  }
}

export const EIGHT_ROUTES = [
  { path: '/demo', expectedType: 'text/html', requireHtmlMarker: 'id="readiness-panel"' },
  { path: '/demo/status.json', expectedType: 'application/json', requireJsonKey: 'readiness' },
  { path: '/demo/accounting-outcomes', expectedType: 'text/html' },
  { path: '/demo/accounting-outcomes.json', expectedType: 'application/json' },
  { path: '/demo/gallery-migration', expectedType: 'text/html' },
  { path: '/demo/gallery-migration.json', expectedType: 'application/json' },
  { path: '/demo/gallery-import', expectedType: 'text/html' },
  { path: '/demo/gallery-import.json', expectedType: 'application/json' },
] as const;

export function getRepositoryRoot(): string {
  let curr = process.cwd();
  while (curr !== path.parse(curr).root) {
    if (
      fs.existsSync(path.join(curr, '.git')) ||
      (fs.existsSync(path.join(curr, 'package.json')) && fs.existsSync(path.join(curr, 'packages')))
    ) {
      return curr;
    }
    const parent = path.dirname(curr);
    if (parent === curr) break;
    curr = parent;
  }
  return process.cwd();
}

export async function writeReadinessSnapshotAtomic(
  outputRoot: string,
  snapshot: ReadinessSessionSnapshot,
): Promise<string> {
  const repoRoot = getRepositoryRoot();
  const targetDir = path.isAbsolute(outputRoot)
    ? outputRoot
    : path.resolve(repoRoot, outputRoot);

  fs.mkdirSync(targetDir, { recursive: true });

  const finalPath = path.join(targetDir, 'latest.json');
  const tempPath = path.join(
    targetDir,
    `latest.json.tmp.${Date.now()}_${Math.random().toString(36).substring(2)}`,
  );

  const jsonContent = JSON.stringify(snapshot, null, 2);

  fs.writeFileSync(tempPath, jsonContent, 'utf-8');
  fs.renameSync(tempPath, finalPath);

  // Return relative path from repository root for clean snapshot reporting
  return path.relative(repoRoot, finalPath) || finalPath;
}

export async function verifyEightRoutes(
  baseUrl: string,
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<{ ok: boolean; checks: ReadinessRouteCheckResult[]; statusJson?: any; error?: string }> {
  const checks: ReadinessRouteCheckResult[] = [];
  let statusJson: any = null;

  for (const routeSpec of EIGHT_ROUTES) {
    const url = `${baseUrl}${routeSpec.path}`;
    try {
      const res = await fetchFn(url);
      const contentType = res.headers.get('content-type') || '';
      const text = await res.text();

      if (res.status !== 200) {
        const error = `Route ${routeSpec.path} returned status ${res.status}`;
        checks.push({ route: routeSpec.path, status: res.status, contentType, ok: false, error });
        return { ok: false, checks, error };
      }

      if (!contentType.includes(routeSpec.expectedType)) {
        const error = `Route ${routeSpec.path} returned content-type '${contentType}', expected '${routeSpec.expectedType}'`;
        checks.push({ route: routeSpec.path, status: res.status, contentType, ok: false, error });
        return { ok: false, checks, error };
      }

      if (routeSpec.expectedType === 'application/json') {
        let parsed: any;
        try {
          parsed = JSON.parse(text);
        } catch {
          const error = `Route ${routeSpec.path} returned invalid JSON`;
          checks.push({ route: routeSpec.path, status: res.status, contentType, ok: false, error });
          return { ok: false, checks, error };
        }

        if (routeSpec.path === '/demo/status.json') {
          statusJson = parsed;
          if (!parsed || typeof parsed !== 'object' || !parsed.readiness) {
            const error = `Route /demo/status.json missing required top-level 'readiness' object`;
            checks.push({ route: routeSpec.path, status: res.status, contentType, ok: false, error });
            return { ok: false, checks, error };
          }
        }
      }

      if (routeSpec.expectedType === 'text/html' && 'requireHtmlMarker' in routeSpec && routeSpec.requireHtmlMarker) {
        if (!text.includes(routeSpec.requireHtmlMarker)) {
          const error = `Route ${routeSpec.path} HTML body missing required marker '${routeSpec.requireHtmlMarker}'`;
          checks.push({ route: routeSpec.path, status: res.status, contentType, ok: false, error });
          return { ok: false, checks, error };
        }
      }

      checks.push({ route: routeSpec.path, status: res.status, contentType, ok: true });
    } catch (err: any) {
      const error = `Failed to fetch route ${routeSpec.path}: ${err?.message || String(err)}`;
      checks.push({ route: routeSpec.path, status: 0, contentType: '', ok: false, error });
      return { ok: false, checks, error };
    }
  }

  return { ok: true, checks, statusJson };
}

export async function runReadinessSession(
  options: ReadinessSessionOptions = {},
): Promise<ReadinessSessionRunResult> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 0;
  const checkOnly = options.check ?? false;
  const isStrict = options.strict ?? false;
  const outputRoot = options.outputRoot ?? '.runtime/migration-readiness';
  const detectedVersion = options.nodeVersion ?? process.version;
  const dbSyncAvailable = options.databaseSyncAvailable ?? isDatabaseSyncAvailable();
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const launcherFn = options.launcherFn ?? startAccountingOutcomeLabDemoLauncher;

  // 1. Runtime Preflight Check
  const compatible = isNodeVersionCompatible(detectedVersion);
  if (!compatible || !dbSyncAvailable) {
    const errorMsg = [
      `[Runtime Preflight Failed] Incompatible Node.js environment detected.`,
      `  Detected Node Version: ${detectedVersion}`,
      `  Required Node Version: Node.js 24.18.0 (or range >=24.18.0 <25.0.0)`,
      `  node:sqlite DatabaseSync Available: ${dbSyncAvailable ? 'YES' : 'NO'}`,
      `  Remediation Command: nvm use 24.18.0 (or nvm install 24.18.0)`,
    ].join('\n');

    return {
      exitCode: 2,
      runtime: {
        detected: detectedVersion,
        compatible,
        databaseSync: dbSyncAvailable,
      },
      error: errorMsg,
    };
  }

  // 2. Host Safety Preflight
  if (host !== '127.0.0.1' && host !== 'localhost') {
    const errorMsg = `[Preflight Failed] Public network binding is forbidden. Host must be 127.0.0.1 or localhost (received '${host}').`;
    return {
      exitCode: 2,
      runtime: {
        detected: detectedVersion,
        compatible: true,
        databaseSync: true,
      },
      error: errorMsg,
    };
  }

  // 3. Server Startup
  let instance: AccountingOutcomeLabDemoLauncherInstance;
  try {
    instance = await launcherFn({ host, port, silent: true });
  } catch (err: any) {
    return {
      exitCode: 3,
      runtime: {
        detected: detectedVersion,
        compatible: true,
        databaseSync: true,
      },
      error: `[Server Startup Failed] ${err?.message || String(err)}`,
    };
  }

  // 4. Eight-Route Self-Test & Status Fetch
  const routeVerification = await verifyEightRoutes(instance.baseUrl, fetchFn);
  if (!routeVerification.ok || !routeVerification.statusJson) {
    await instance.stop();
    return {
      exitCode: 4,
      runtime: {
        detected: detectedVersion,
        compatible: true,
        databaseSync: true,
      },
      server: {
        baseUrl: instance.baseUrl,
        htmlUrl: instance.controlCenterHtmlUrl,
        jsonUrl: instance.controlCenterJsonUrl,
      },
      routeChecks: routeVerification.checks,
      error: `[Route Verification Failed] ${routeVerification.error}`,
    };
  }

  const readiness: MigrationReadinessSummary = routeVerification.statusJson.readiness;

  // 5. Atomic Snapshot Generation
  let snapshotPath: string;
  try {
    const snapshot: ReadinessSessionSnapshot = {
      session: {
        timestamp: new Date().toISOString(),
        runtimeVersion: detectedVersion,
        baseUrl: instance.baseUrl,
        mode: checkOnly ? 'check' : 'interactive',
      },
      readiness,
      findings: readiness.findings ?? [],
    };
    snapshotPath = await writeReadinessSnapshotAtomic(outputRoot, snapshot);
  } catch (err: any) {
    await instance.stop();
    return {
      exitCode: 6,
      runtime: {
        detected: detectedVersion,
        compatible: true,
        databaseSync: true,
      },
      server: {
        baseUrl: instance.baseUrl,
        htmlUrl: instance.controlCenterHtmlUrl,
        jsonUrl: instance.controlCenterJsonUrl,
      },
      readiness,
      findings: readiness.findings,
      routeChecks: routeVerification.checks,
      error: `[Snapshot Write Failed] ${err?.message || String(err)}`,
    };
  }

  // 6. Exit Code Determination
  let exitCode = 0;
  if (readiness.decision === 'BLOCKED') {
    exitCode = 5;
  } else if (readiness.decision === 'REVIEW_REQUIRED' && isStrict) {
    exitCode = 5;
  }

  if (checkOnly) {
    await instance.stop();
  }

  return {
    exitCode,
    runtime: {
      detected: detectedVersion,
      compatible: true,
      databaseSync: true,
    },
    server: {
      baseUrl: instance.baseUrl,
      htmlUrl: instance.controlCenterHtmlUrl,
      jsonUrl: instance.controlCenterJsonUrl,
    },
    readiness,
    findings: readiness.findings,
    routeChecks: routeVerification.checks,
    snapshotPath,
  };
}
