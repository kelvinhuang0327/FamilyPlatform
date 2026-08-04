import * as http from 'node:http';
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
        host,
        isLoopbackOnly: host === '127.0.0.1',
      });
      const unifiedControlCenterHtml = renderUnifiedControlCenterHtml(unifiedControlCenterResult);

      server = http.createServer((req, res) => {
        const url = new URL(req.url ?? '/', `http://${req.headers.host}`);

        if (url.pathname === '/demo' || url.pathname === '/demo/') {
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(unifiedControlCenterHtml);
          return;
        }

        if (url.pathname === '/demo/status.json') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(JSON.stringify(unifiedControlCenterResult, null, 2));
          return;
        }

        if (url.pathname === '/demo/accounting-outcomes') {
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(outcomeLabData.htmlText);
          return;
        }

        if (url.pathname === '/demo/accounting-outcomes.json') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          const jsonPayload = JSON.stringify(outcomeLabData, null, 2);
          res.end(jsonPayload);
          return;
        }

        if (url.pathname === '/demo/gallery-migration') {
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(galleryHtml);
          return;
        }

        if (url.pathname === '/demo/gallery-migration.json') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          const jsonPayload = JSON.stringify(galleryData, null, 2);
          res.end(jsonPayload);
          return;
        }

        if (url.pathname === '/demo/gallery-import') {
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(galleryCommitHtml);
          return;
        }

        if (url.pathname === '/demo/gallery-import.json') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          const jsonPayload = JSON.stringify(
            {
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
            },
            null,
            2,
          );
          res.end(jsonPayload);
          return;
        }

        res.writeHead(404, { 'Content-Type': 'application/json' });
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
    },
  };
}
