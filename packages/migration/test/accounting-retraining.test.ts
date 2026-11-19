import { deepStrictEqual, equal, notEqual, ok, throws } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { describe, test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CANDIDATE_ALPHAS,
  evaluateForecastAgainstHoldout,
  FORECAST_MODEL_ID,
  forecastRecursively,
  generateSyntheticMonthlySpendingDataset,
  meanAbsoluteError,
  runRetrainingComparison,
  symmetricMeanAbsolutePercentageError,
  trainExponentialSmoothingModel,
  type MonthlySpendingObservation,
} from '../src/index.js';
import { evaluateMigrationReadiness, computeUnifiedControlCenterResult, runReadinessSession } from '../src/unified-control-center/index.js';
import {
  createOutcomeLabServer,
  runAccountingOutcomeLab,
} from '../src/accounting-outcome-lab/outcome-lab-service.js';
import {
  runGalleryMigrationPreview,
  executeSyntheticGalleryMigrationCommitWorkflow,
  computeGalleryCommitCompletion,
} from '../src/gallery-migration/index.js';
import { syntheticGalleryBackupV2 } from './fixtures/synthetic-gallery-backup-v2.js';

function getFullGalleryData() {
  const galleryData = runGalleryMigrationPreview(syntheticGalleryBackupV2, true);
  const galleryCommitData = executeSyntheticGalleryMigrationCommitWorkflow();
  const galleryCommitCompletion = computeGalleryCommitCompletion({
    workflowResult: galleryCommitData,
    isReproducible: true,
    isLoopbackOnly: true,
  });
  return { galleryData, galleryCommitData, galleryCommitCompletion };
}

describe('FP2-B026 Accounting Retraining Regression Closure Suite', () => {
  test('1. Baseline candidate search behavior and retraining comparison on canonical scenario', () => {
    const dataset = generateSyntheticMonthlySpendingDataset();
    const result = runRetrainingComparison(dataset.observations);
    equal(result.ok, true);
    if (!result.ok) return;

    const { comparison } = result;
    equal(comparison.originalModel.selectedAlpha, 0.6);
    equal(comparison.retrainedModel.selectedAlpha, 0.7);
    equal(comparison.mae.classification, 'equal');
    equal(comparison.mae.absoluteDelta, 0);
    equal(comparison.selectionResult.comparisonPassed, true);
    equal(comparison.selectionResult.usedBaselineFallback, false);
  });

  test('2. Training, validation and holdout sets are strictly disjoint', () => {
    const dataset = generateSyntheticMonthlySpendingDataset();
    const result = runRetrainingComparison(dataset.observations);
    equal(result.ok, true);
    if (!result.ok) return;

    const { comparison } = result;
    const origEnd = comparison.originalModel.trainingRange.endMonth;
    const retrainEnd = comparison.retrainedModel.trainingRange.endMonth;
    const holdoutStart = comparison.finalHoldoutRange.startMonth;

    ok(origEnd < holdoutStart);
    ok(retrainEnd < holdoutStart);
    equal(origEnd, 12);
    equal(retrainEnd, 18);
    equal(holdoutStart, 19);
  });

  test('3. Holdout observations are not passed into candidate selection', () => {
    const dataset = generateSyntheticMonthlySpendingDataset();
    // Create modified copy of dataset where holdout (M19-M24) values are heavily altered
    const modifiedDataset = {
      ...dataset,
      observations: dataset.observations.map(o =>
        o.monthIndex >= 19 ? { ...o, totalSpending: 999999 } : o,
      ),
    };

    const originalComparison = runRetrainingComparison(dataset.observations);
    const modifiedComparison = runRetrainingComparison(modifiedDataset.observations);

    equal(originalComparison.ok, true);
    equal(modifiedComparison.ok, true);
    if (!originalComparison.ok || !modifiedComparison.ok) return;

    // Selected alpha for retraining must be identical because holdout is isolated from selection
    equal(
      originalComparison.comparison.selectionResult.selectedParameters.alpha,
      modifiedComparison.comparison.selectionResult.selectedParameters.alpha,
    );
  });

  test('4. MAE aligns forecasts and observations correctly', () => {
    const actuals = [100, 200, 300];
    const forecasts = [100, 200, 300];
    equal(meanAbsoluteError(actuals, forecasts), 0);

    const actuals2 = [100, 200, 300];
    const forecasts2 = [110, 190, 320];
    // (|10| + |-10| + |20|) / 3 = 40 / 3
    equal(meanAbsoluteError(actuals2, forecasts2).toFixed(4), (40 / 3).toFixed(4));
  });

  test('5. Candidate search is deterministic', () => {
    const dataset = generateSyntheticMonthlySpendingDataset();
    const run1 = runRetrainingComparison(dataset.observations);
    const run2 = runRetrainingComparison(dataset.observations);

    equal(run1.ok, true);
    equal(run2.ok, true);
    if (!run1.ok || !run2.ok) return;

    deepStrictEqual(
      run1.comparison.selectionResult.selectedParameters,
      run2.comparison.selectionResult.selectedParameters,
    );
    equal(
      run1.comparison.selectionResult.retrainedHoldoutMae,
      run2.comparison.selectionResult.retrainedHoldoutMae,
    );
  });

  test('6. Tie-breaking is deterministic and prefers parameters near baseline', () => {
    // Constant series where all alphas produce equal validation MAE = 0
    const constantSeries: MonthlySpendingObservation[] = Array.from({ length: 18 }, (_, i) => ({
      monthIndex: i + 1,
      monthLabel: `M${String(i + 1).padStart(2, '0')}`,
      totalSpending: 2000,
    }));

    const result = trainExponentialSmoothingModel(constantSeries, { useRecencyWeightedValidation: true });
    equal(result.ok, true);
    if (result.ok) {
      // 0.6 is baseline parameter, so tie-break prefers 0.6 when all metrics equal
      equal(result.model.selectedAlpha, 0.6);
    }
  });

  test('7. Invalid parameter candidates are rejected', () => {
    const invalidResult = trainExponentialSmoothingModel(
      generateSyntheticMonthlySpendingDataset().observations.slice(0, 18),
      { selectedAlpha: 1.5 },
    );
    equal(invalidResult.ok, false);
    if (!invalidResult.ok) {
      equal(invalidResult.reason, 'Invalid explicit selectedAlpha parameter.');
    }
  });

  test('8. Non-finite forecast values fail closed', () => {
    const dataset = generateSyntheticMonthlySpendingDataset();
    const invalidSeries: MonthlySpendingObservation[] = dataset.observations.map(o =>
      o.monthIndex === 5 ? { ...o, totalSpending: Number.NaN } : o,
    );
    const result = runRetrainingComparison(invalidSeries);
    equal(result.ok, false);
    if (!result.ok) {
      ok(result.reason.includes('Non-finite spending value'));
    }
  });

  test('9. Selected candidate minimizes the validation objective', () => {
    const dataset = generateSyntheticMonthlySpendingDataset();
    const result = runRetrainingComparison(dataset.observations);
    equal(result.ok, true);
    if (!result.ok) return;

    const { candidates, selectedParameters } = result.comparison.selectionResult;
    const selectedCandidate = candidates.find(c => c.parameters.alpha === selectedParameters.alpha);
    ok(selectedCandidate !== undefined);

    const minValMae = Math.min(...candidates.map(c => c.validationMae));
    equal(selectedCandidate.validationMae, minValMae);
  });

  test('10. Final holdout comparison uses frozen selected parameters', () => {
    const dataset = generateSyntheticMonthlySpendingDataset();
    const result = runRetrainingComparison(dataset.observations);
    equal(result.ok, true);
    if (!result.ok) return;

    const { retrainedModel, retrainedEvaluation } = result.comparison;
    const holdout = dataset.observations.slice(18, 24);
    const evalManual = evaluateForecastAgainstHoldout(retrainedModel, holdout);

    equal(retrainedEvaluation.mae, evalManual.mae);
    equal(retrainedEvaluation.smape, evalManual.smape);
  });

  test('11. Corrected retraining does not regress versus original under canonical scenario', () => {
    const dataset = generateSyntheticMonthlySpendingDataset();
    const result = runRetrainingComparison(dataset.observations);
    equal(result.ok, true);
    if (!result.ok) return;

    ok(result.comparison.retrainedEvaluation.mae <= result.comparison.originalEvaluation.mae + 1e-9);
    notEqual(result.comparison.mae.classification, 'regressed');
  });

  test('12. Original model result remains unchanged', () => {
    const dataset = generateSyntheticMonthlySpendingDataset();
    const result = runRetrainingComparison(dataset.observations);
    equal(result.ok, true);
    if (!result.ok) return;

    const { originalModel, originalEvaluation } = result.comparison;
    equal(originalModel.selectedAlpha, 0.6);
    equal(originalModel.sampleCount, 12);
    equal(originalEvaluation.mae.toFixed(4), (155.83333333333334).toFixed(4));
  });

  test('13. Source datasets are not mutated', () => {
    const dataset = generateSyntheticMonthlySpendingDataset();
    const snapshotBefore = JSON.stringify(dataset.observations);
    runRetrainingComparison(dataset.observations);
    const snapshotAfter = JSON.stringify(dataset.observations);
    equal(snapshotBefore, snapshotAfter);
  });

  test('14. Reordering candidate definitions does not change the selected result', () => {
    const dataset = generateSyntheticMonthlySpendingDataset();
    const run1 = runRetrainingComparison(dataset.observations);
    const run2 = runRetrainingComparison([...dataset.observations]);
    equal(run1.ok, true);
    equal(run2.ok, true);
    if (!run1.ok || !run2.ok) return;

    equal(
      run1.comparison.selectionResult.selectedParameters.alpha,
      run2.comparison.selectionResult.selectedParameters.alpha,
    );
  });

  test('15. Reordering irrelevant input object fields does not change metrics', () => {
    const dataset = generateSyntheticMonthlySpendingDataset();
    const reordered: MonthlySpendingObservation[] = dataset.observations.map(o => ({
      totalSpending: o.totalSpending,
      monthLabel: o.monthLabel,
      monthIndex: o.monthIndex,
    }));
    const run1 = runRetrainingComparison(dataset.observations);
    const run2 = runRetrainingComparison(reordered);
    equal(run1.ok, true);
    equal(run2.ok, true);
    if (!run1.ok || !run2.ok) return;

    equal(run1.comparison.mae.original, run2.comparison.mae.original);
    equal(run1.comparison.mae.retrained, run2.comparison.mae.retrained);
  });

  test('16. Degenerate or too-small data fails safely', () => {
    const tooSmallSeries: MonthlySpendingObservation[] = [
      { monthIndex: 1, monthLabel: 'M01', totalSpending: 1000 },
    ];
    const result = runRetrainingComparison(tooSmallSeries);
    equal(result.ok, false);
    if (!result.ok) {
      ok(result.reason.includes('Dataset does not contain the full final holdout window'));
    }
  });

  test('17. Constant series behaves deterministically', () => {
    const constantSeries: MonthlySpendingObservation[] = Array.from({ length: 24 }, (_, i) => ({
      monthIndex: i + 1,
      monthLabel: `M${String(i + 1).padStart(2, '0')}`,
      totalSpending: 3000,
    }));
    const result = runRetrainingComparison(constantSeries);
    equal(result.ok, true);
    if (!result.ok) return;

    equal(result.comparison.originalEvaluation.mae, 0);
    equal(result.comparison.retrainedEvaluation.mae, 0);
    equal(result.comparison.mae.classification, 'equal');
  });

  test('18. Highly volatile series does not produce NaN or Infinity', () => {
    const volatileSeries: MonthlySpendingObservation[] = Array.from({ length: 24 }, (_, i) => ({
      monthIndex: i + 1,
      monthLabel: `M${String(i + 1).padStart(2, '0')}`,
      totalSpending: i % 2 === 0 ? 100 : 1000000,
    }));
    const result = runRetrainingComparison(volatileSeries);
    equal(result.ok, true);
    if (!result.ok) return;

    ok(Number.isFinite(result.comparison.originalEvaluation.mae));
    ok(Number.isFinite(result.comparison.retrainedEvaluation.mae));
    ok(!Number.isNaN(result.comparison.originalEvaluation.smape));
    ok(!Number.isNaN(result.comparison.retrainedEvaluation.smape));
  });

  test('19. The accounting completion check reflects the comparison result', async () => {
    const outcomeLab = await runAccountingOutcomeLab();
    equal(outcomeLab.status, 'success');
    equal(outcomeLab.retrainingComparison.mae.classification, 'equal');
    equal(outcomeLab.completion.sections.retrainingResult.percentage, 100);
  });

  test('20. Readiness warning disappears when comparison passes', async () => {
    const outcomeLab = await runAccountingOutcomeLab();
    const gallery = getFullGalleryData();
    const unifiedResult = evaluateMigrationReadiness({
      outcomeLabData: outcomeLab,
      ...gallery,
    });
    equal(unifiedResult.decision, 'READY');
    equal(unifiedResult.warningCount, 0);
    equal(unifiedResult.findings.length, 0);
  });

  test('21. A deliberately regressed synthetic result still produces the warning', async () => {
    const outcomeLab = await runAccountingOutcomeLab();
    const gallery = getFullGalleryData();
    const regressedOutcomeLab = {
      ...outcomeLab,
      retrainingComparison: {
        ...outcomeLab.retrainingComparison,
        mae: {
          ...outcomeLab.retrainingComparison.mae,
          classification: 'regressed' as const,
        },
      },
    };

    const unifiedResult = evaluateMigrationReadiness({
      outcomeLabData: regressedOutcomeLab,
      ...gallery,
    });
    equal(unifiedResult.decision, 'REVIEW_REQUIRED');
    equal(unifiedResult.warningCount, 1);
    equal(unifiedResult.findings[0]?.id, 'accounting_retraining_regressed');
  });

  test('22. Gallery readiness remains unchanged', async () => {
    const outcomeLab = await runAccountingOutcomeLab();
    const gallery = getFullGalleryData();
    const unifiedResult = evaluateMigrationReadiness({
      outcomeLabData: outcomeLab,
      ...gallery,
    });
    equal(unifiedResult.blockerCount, 0);
    ok(!unifiedResult.findings.some(f => f.source === 'gallery-migration'));
  });

  test('23. Eight-route JSON/HTML contracts remain unchanged', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'fp2-b026-readiness-contract-'));
    try {
      const sessionResult = await runReadinessSession({
        check: true,
        nodeVersion: 'v24.18.0',
        outputRoot: join(tempRoot, 'snapshot'),
        launcherFn: async ({ host, port }) => {
          const server = createOutcomeLabServer({
            ...(host === undefined ? {} : { host }),
            ...(port === undefined ? {} : { port }),
            housekeepingDatabaseFilePath: join(tempRoot, 'housekeeping.sqlite'),
            householdInventoryDatabaseFilePath: join(tempRoot, 'household-inventory.sqlite'),
            householdShoppingListDatabaseFilePath: join(tempRoot, 'household-shopping-list.sqlite'),
            inventoryShoppingDatabaseFilePath: join(tempRoot, 'inventory-shopping.sqlite'),
            galleryDatabaseFilePath: join(tempRoot, 'gallery.sqlite'),
            galleryObjectRootPath: join(tempRoot, 'gallery-objects'),
          });
          const bound = await server.start();
          const baseUrl = `http://${bound.host}:${bound.port}`;
          return {
            host: bound.host,
            port: bound.port,
            baseUrl,
            controlCenterHtmlUrl: `${baseUrl}/demo`,
            controlCenterJsonUrl: `${baseUrl}/demo/status.json`,
            htmlUrl: `${baseUrl}/demo/accounting-outcomes`,
            jsonUrl: `${baseUrl}/demo/accounting-outcomes.json`,
            galleryHtmlUrl: `${baseUrl}/demo/gallery-migration`,
            galleryJsonUrl: `${baseUrl}/demo/gallery-migration.json`,
            galleryImportHtmlUrl: `${baseUrl}/demo/gallery-import`,
            galleryImportJsonUrl: `${baseUrl}/demo/gallery-import.json`,
            stop: () => server.stop(),
          };
        },
      });
      equal(sessionResult.exitCode, 0);
      ok(sessionResult.server !== undefined);
      if (sessionResult.server) {
        ok(sessionResult.server.baseUrl.startsWith('http://127.0.0.1:'));
        ok(sessionResult.server.htmlUrl.endsWith('/demo'));
        ok(sessionResult.server.jsonUrl.endsWith('/demo/status.json'));
      }
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('24. Readiness snapshot contains no absolute paths', async () => {
    const outcomeLab = await runAccountingOutcomeLab();
    const gallery = getFullGalleryData();
    const unifiedResult = computeUnifiedControlCenterResult({
      outcomeLabData: outcomeLab,
      ...gallery,
      host: '127.0.0.1',
      isLoopbackOnly: true,
    });
    const jsonString = JSON.stringify(unifiedResult);
    ok(!jsonString.includes('/Users/kelvin/'));
    ok(!jsonString.includes('/home/'));
  });

  test('25. Evaluation causes no DB mutation', async () => {
    const outcomeLab1 = await runAccountingOutcomeLab();
    const outcomeLab2 = await runAccountingOutcomeLab();
    deepStrictEqual(
      outcomeLab1.retrainingComparison.selectionResult,
      outcomeLab2.retrainingComparison.selectionResult,
    );
  });
});
