import type { ActualMigrationResult } from './actual-result.js';
import type { OverallCompletion } from './completion.js';
import type { ForecastEvaluation, TrainedExponentialSmoothingModel } from './forecast-model.js';
import type { RetrainingComparisonResult } from './retraining.js';

export interface OutcomeLabHtmlInput {
  readonly actualResult: ActualMigrationResult;
  readonly datasetHash: string;
  readonly forecastModel: TrainedExponentialSmoothingModel;
  readonly forecastEvaluation: ForecastEvaluation;
  readonly retrainingComparison: RetrainingComparisonResult;
  readonly completion: OverallCompletion;
}

export function renderOutcomeLabHtml(data: OutcomeLabHtmlInput): string {
  const {
    actualResult,
    datasetHash,
    forecastModel,
    forecastEvaluation,
    retrainingComparison,
    completion,
  } = data;

  const hashPrefix = datasetHash.substring(0, 8);

  const formatClassificationBadge = (classification: string): string => {
    let bg = '#334155';
    let text = '#f8fafc';
    if (classification === 'improved') {
      bg = '#065f46';
      text = '#a7f3d0';
    } else if (classification === 'regressed') {
      bg = '#991b1b';
      text = '#fecaca';
    } else if (classification === 'equal') {
      bg = '#1e3a8a';
      text = '#bfdbfe';
    }
    return `<span style="background:${bg};color:${text};padding:0.25rem 0.5rem;border-radius:0.375rem;font-weight:600;font-size:0.875rem;text-transform:uppercase;">${classification}</span>`;
  };

  const renderChecksList = (checks: readonly { name: string; status: 'pass' | 'fail'; detail?: string }[]) => {
    return checks
      .map(
        c => `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:0.5rem 0;border-bottom:1px solid #334155;">
        <span><strong style="color:${c.status === 'pass' ? '#4ade80' : '#f87171'};">${c.status === 'pass' ? '✓' : '✗'}</strong> ${c.name}</span>
        <span style="color:#94a3b8;font-size:0.85rem;">${c.detail ?? ''}</span>
      </div>`,
      )
      .join('');
  };

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>FP2-B017 Accounting Outcome Lab — Synthetic Evaluation</title>
  <style>
    :root {
      --bg-color: #0f172a;
      --card-bg: #1e293b;
      --text-color: #f8fafc;
      --text-muted: #94a3b8;
      --accent-color: #38bdf8;
      --border-color: #334155;
      --success-color: #22c55e;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
      background-color: var(--bg-color);
      color: var(--text-color);
      line-height: 1.6;
      padding: 2rem;
      max-width: 1200px;
      margin: 0 auto;
    }
    header {
      margin-bottom: 2rem;
      border-bottom: 2px solid var(--border-color);
      padding-bottom: 1rem;
    }
    .badge-banner {
      display: inline-block;
      background: #0284c7;
      color: #ffffff;
      font-weight: 700;
      padding: 0.25rem 0.75rem;
      border-radius: 9999px;
      font-size: 0.875rem;
      margin-bottom: 0.5rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
    h1 { font-size: 2rem; color: var(--text-color); margin-bottom: 0.5rem; }
    .subtitle { color: var(--text-muted); font-size: 1rem; }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(500px, 1fr));
      gap: 1.5rem;
      margin-bottom: 2rem;
    }
    .card {
      background: var(--card-bg);
      border: 1px solid var(--border-color);
      border-radius: 0.75rem;
      padding: 1.5rem;
      box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06);
    }
    .card h2 {
      font-size: 1.25rem;
      color: var(--accent-color);
      margin-bottom: 1rem;
      border-bottom: 1px solid var(--border-color);
      padding-bottom: 0.5rem;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .metric-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 0.5rem 0;
      border-bottom: 1px dashed var(--border-color);
    }
    .metric-label { color: var(--text-muted); font-size: 0.95rem; }
    .metric-value { font-weight: 600; font-family: monospace; font-size: 1rem; }
    .stat-highlight {
      font-size: 1.75rem;
      font-weight: 800;
      color: var(--success-color);
    }
    .completion-bar-container {
      background: #334155;
      border-radius: 9999px;
      height: 1rem;
      width: 100%;
      overflow: hidden;
      margin: 1rem 0;
    }
    .completion-bar-fill {
      background: linear-gradient(90deg, #38bdf8, #22c55e);
      height: 100%;
      transition: width 0.3s ease;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 0.5rem;
    }
    th, td {
      padding: 0.5rem;
      text-align: left;
      border-bottom: 1px solid var(--border-color);
      font-size: 0.9rem;
    }
    th { color: var(--text-muted); font-weight: 600; }
  </style>
</head>
<body>

  <header>
    <div class="badge-banner">Synthetic Evaluation</div>
    <h1>FP2-B017 Accounting Outcome Lab</h1>
    <p class="subtitle">Quantitative validation lab for actual synthetic migration, deterministic forecasting, and holdout retraining comparison.</p>
  </header>

  <main>
    <div class="grid">
      <!-- Card 1: Actual Migration Result -->
      <section class="card" id="card-actual">
        <h2>Section 1: Actual Migration Result <span>FP2-B016 Workflow</span></h2>
        <div class="metric-row">
          <span class="metric-label">Migration Run ID:</span>
          <span class="metric-value">${actualResult.migrationRunId}</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Accepted / Rejected Counts:</span>
          <span class="metric-value">${actualResult.acceptedCount} accepted / ${actualResult.rejectedCount} rejected</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Duplicate / Idempotent Count:</span>
          <span class="metric-value">${actualResult.duplicateCount}</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Committed Ledger Row Count:</span>
          <span class="metric-value">${actualResult.committedLedgerRowCount}</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Restart Persistence Observed:</span>
          <span class="metric-value">${actualResult.restartPersistenceObserved ? 'YES' : 'NO'}</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Committed Replay Observed:</span>
          <span class="metric-value">${actualResult.committedReplayObserved ? 'YES' : 'NO'}</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Rollback Audit Visible:</span>
          <span class="metric-value">${actualResult.rollbackAuditVisible ? 'YES' : 'NO'} (${actualResult.removedTransactionCount} tx, ${actualResult.removedBalanceCount} bal removed)</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Household Boundary:</span>
          <span class="metric-value">${actualResult.householdBoundary}</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Authorization Boundary:</span>
          <span class="metric-value">${actualResult.authorizationBoundary}</span>
        </div>
      </section>

      <!-- Card 2: Forecast Result -->
      <section class="card" id="card-forecast">
        <h2>Section 2: Forecast Result <span>${forecastModel.modelId}</span></h2>
        <div class="metric-row">
          <span class="metric-label">Model ID / Version:</span>
          <span class="metric-value">${forecastModel.modelId} v${forecastModel.modelVersion}</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Dataset Hash Prefix (SHA-256):</span>
          <span class="metric-value">${hashPrefix}</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Sample Count:</span>
          <span class="metric-value">${forecastModel.sampleCount} months</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Selected Alpha:</span>
          <span class="metric-value">${forecastModel.selectedAlpha} (Grid: 0.1–0.9, lower tie-break)</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Training Range:</span>
          <span class="metric-value">M${String(forecastModel.trainingRange.startMonth).padStart(2, '0')} – M${String(forecastModel.trainingRange.endMonth).padStart(2, '0')}</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Training Rolling MAE:</span>
          <span class="metric-value">${forecastModel.trainingRollingMae.toFixed(4)}</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Evaluation Range (Holdout):</span>
          <span class="metric-value">M${String(forecastEvaluation.evaluationRange.startMonth).padStart(2, '0')} – M${String(forecastEvaluation.evaluationRange.endMonth).padStart(2, '0')}</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Evaluation MAE / sMAPE:</span>
          <span class="metric-value">${forecastEvaluation.mae.toFixed(4)} / ${forecastEvaluation.smape.toFixed(2)}%</span>
        </div>
      </section>

      <!-- Card 3: Retraining Comparison -->
      <section class="card" id="card-retraining">
        <h2>Section 3: Retraining Comparison <span>Holdout Evaluation</span></h2>
        <div class="metric-row">
          <span class="metric-label">Original Training Window:</span>
          <span class="metric-value">M01–M12 (Alpha: ${retrainingComparison.originalModel.selectedAlpha})</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Retrained Training Window:</span>
          <span class="metric-value">M01–M18 (Alpha: ${retrainingComparison.retrainedModel.selectedAlpha})</span>
        </div>
        <div class="metric-row">
          <span class="metric-label">Shared Final Holdout Range:</span>
          <span class="metric-value">M19–M24</span>
        </div>

        <table>
          <thead>
            <tr>
              <th>Metric</th>
              <th>Original</th>
              <th>Retrained</th>
              <th>Delta (% Delta)</th>
              <th>Classification</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>MAE</strong></td>
              <td>${retrainingComparison.mae.original.toFixed(2)}</td>
              <td>${retrainingComparison.mae.retrained.toFixed(2)}</td>
              <td>${retrainingComparison.mae.absoluteDelta.toFixed(2)} (${retrainingComparison.mae.percentageDelta.toFixed(2)}%)</td>
              <td>${formatClassificationBadge(retrainingComparison.mae.classification)}</td>
            </tr>
            <tr>
              <td><strong>sMAPE</strong></td>
              <td>${retrainingComparison.smape.original.toFixed(2)}%</td>
              <td>${retrainingComparison.smape.retrained.toFixed(2)}%</td>
              <td>${retrainingComparison.smape.absoluteDelta.toFixed(2)}% (${retrainingComparison.smape.percentageDelta.toFixed(2)}%)</td>
              <td>${formatClassificationBadge(retrainingComparison.smape.classification)}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <!-- Card 4: Automated Completion Checks -->
      <section class="card" id="card-completion">
        <h2>Section 4: Completion Checks <span>Derived Score</span></h2>
        <div style="text-align:center;margin-bottom:1rem;">
          <div class="stat-highlight">${completion.percentage.toFixed(1)}%</div>
          <div style="color:var(--text-muted);font-size:0.9rem;">Overall Verification Score (${completion.totalCompleted} / ${completion.totalChecks} Checks Passed)</div>
        </div>

        <div class="completion-bar-container">
          <div class="completion-bar-fill" style="width: ${completion.percentage}%;"></div>
        </div>

        <div style="margin-top:1rem;">
          <h3 style="font-size:1rem;color:var(--accent-color);margin-bottom:0.5rem;">Check Breakdown</h3>
          <h4>Migration Section (${completion.sections.migrationResult.percentage.toFixed(0)}%)</h4>
          ${renderChecksList(completion.sections.migrationResult.checks)}

          <h4 style="margin-top:0.75rem;">Forecast Section (${completion.sections.forecastResult.percentage.toFixed(0)}%)</h4>
          ${renderChecksList(completion.sections.forecastResult.checks)}

          <h4 style="margin-top:0.75rem;">Retraining Section (${completion.sections.retrainingResult.percentage.toFixed(0)}%)</h4>
          ${renderChecksList(completion.sections.retrainingResult.checks)}

          <h4 style="margin-top:0.75rem;">Reproducibility (${completion.sections.reproducibility.percentage.toFixed(0)}%)</h4>
          ${renderChecksList(completion.sections.reproducibility.checks)}
        </div>
      </section>
    </div>
  </main>

</body>
</html>
`;
}
