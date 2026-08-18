import type { UnifiedControlCenterResult } from './aggregate-result.js';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMonthRange(range: { readonly startMonth: number; readonly endMonth: number }): string {
  const formatMonth = (month: number) => `M${String(month).padStart(2, '0')}`;
  return `${formatMonth(range.startMonth)}–${formatMonth(range.endMonth)}`;
}

function classificationColor(classification: string): string {
  if (classification === 'improved') return 'var(--accent-green)';
  if (classification === 'regressed') return 'var(--accent-red)';
  return 'var(--accent-amber)';
}

function classificationLabel(classification: string): string {
  return classification.toUpperCase();
}

export function renderUnifiedControlCenterHtml(data: UnifiedControlCenterResult): string {
  const { project, runtime, readiness, showcase, accounting, galleryPreview, galleryImport, capabilities, completion, links } = data;

  const implementedPct = completion.implementedScopeCompletion.percentage.toFixed(1);
  const roadmapPct = completion.declaredRoadmapCompletion.percentage.toFixed(1);

  const decisionBadgeClass =
    readiness.decision === 'READY'
      ? 'decision-ready'
      : readiness.decision === 'BLOCKED'
      ? 'decision-blocked'
      : 'decision-review';

  const decisionBadgeText =
    readiness.decision === 'READY'
      ? '[READY] READY TO PROCEED'
      : readiness.decision === 'BLOCKED'
      ? '[BLOCKED] MIGRATION BLOCKED'
      : '[REVIEW REQUIRED] OPERATOR REVIEW NEEDED';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(project.projectName)} - Unified Family Migration Control Center</title>
  <style>
    :root {
      --bg-primary: #0d1117;
      --bg-secondary: #161b22;
      --bg-card: #21262d;
      --border-color: #30363d;
      --text-primary: #c9d1d9;
      --text-secondary: #8b949e;
      --text-heading: #f0f6fc;
      --accent-blue: #58a6ff;
      --accent-green: #3fb950;
      --accent-amber: #d29922;
      --accent-red: #f85149;
      --accent-purple: #bc8cff;
      --font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background-color: var(--bg-primary);
      color: var(--text-primary);
      font-family: var(--font-family);
      line-height: 1.5;
      padding: 1.5rem;
      max-width: 1200px;
      margin: 0 auto;
    }
    header {
      border-bottom: 1px solid var(--border-color);
      padding-bottom: 1.5rem;
      margin-bottom: 2rem;
    }
    .badge-synthetic {
      display: inline-block;
      background-color: rgba(210, 153, 34, 0.15);
      color: var(--accent-amber);
      border: 1px solid rgba(210, 153, 34, 0.4);
      border-radius: 6px;
      padding: 0.25rem 0.6rem;
      font-size: 0.85rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      margin-bottom: 0.5rem;
    }
    .showcase-kicker {
      color: var(--accent-blue);
      font-size: 0.85rem;
      font-weight: 700;
      letter-spacing: 0.12em;
      margin-bottom: 0.35rem;
    }
    h1 {
      color: var(--text-heading);
      font-size: 2rem;
      margin-bottom: 0.5rem;
    }
    .subtitle {
      color: var(--text-secondary);
      font-size: 1rem;
    }
    .showcase-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 1rem;
    }
    .scope-total-badge {
      display: inline-block;
      background: rgba(63, 185, 80, 0.15);
      color: var(--accent-green);
      border: 1px solid var(--accent-green);
      border-radius: 6px;
      padding: 0.45rem 0.7rem;
      font-size: 0.8rem;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
    }
    .scope-card {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .scope-card h3 {
      margin-bottom: 0.15rem;
    }
    .scope-counts {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 0.75rem;
      margin: 0.4rem 0;
    }
    .scope-count {
      color: var(--text-heading);
      font-size: 1.45rem;
      font-weight: 700;
    }
    .scope-percent {
      color: var(--accent-green);
      font-size: 1.1rem;
      font-weight: 700;
    }
    .scope-status {
      color: var(--accent-green);
      font-size: 0.72rem;
      font-weight: 700;
      letter-spacing: 0.04em;
      margin-bottom: 0.75rem;
    }
    .scope-list {
      color: var(--text-secondary);
      font-size: 0.82rem;
      line-height: 1.45;
      list-style: none;
      margin: 0 0 0.85rem;
    }
    .scope-list li::before {
      color: var(--accent-green);
      content: '✓';
      margin-right: 0.4rem;
    }
    .scope-highlight {
      border-top: 1px solid var(--border-color);
      color: var(--text-primary);
      font-size: 0.88rem;
      margin-top: auto;
      padding-top: 0.75rem;
    }
    .scope-note {
      background: rgba(210, 153, 34, 0.1);
      border-left: 3px solid var(--accent-amber);
      border-radius: 4px;
      color: var(--text-primary);
      font-size: 0.88rem;
      margin-top: 1.25rem;
      padding: 0.8rem;
    }
    .ocr-status {
      background: rgba(88, 166, 255, 0.08);
      border-left: 3px solid var(--accent-blue);
      border-radius: 4px;
      color: var(--text-primary);
      font-size: 0.88rem;
      margin-top: 0.75rem;
      padding: 0.8rem;
    }
    .ocr-status dl {
      margin: 0.35rem 0 0;
    }
    .ocr-status dt {
      color: var(--text-muted, var(--text-secondary, #8b949e));
      font-size: 0.75rem;
      font-weight: 700;
      letter-spacing: 0.04em;
      margin-top: 0.55rem;
      text-transform: uppercase;
    }
    .ocr-status dt:first-of-type {
      margin-top: 0;
    }
    .ocr-status dd {
      margin: 0.15rem 0 0;
      font-weight: 600;
    }
    .section-kicker {
      color: var(--accent-blue);
      font-size: 0.78rem;
      font-weight: 700;
      letter-spacing: 0.08em;
      margin: -0.75rem 0 1rem;
      text-transform: uppercase;
    }
    section {
      background-color: var(--bg-secondary);
      border: 1px solid var(--border-color);
      border-radius: 8px;
      padding: 1.5rem;
      margin-bottom: 2rem;
    }
    h2 {
      color: var(--text-heading);
      font-size: 1.35rem;
      border-bottom: 1px solid var(--border-color);
      padding-bottom: 0.75rem;
      margin-bottom: 1.25rem;
    }
    h3 {
      color: var(--accent-blue);
      font-size: 1.1rem;
      margin-bottom: 0.75rem;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 1.25rem;
    }
    .grid-3 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 1.25rem;
    }
    .card {
      background-color: var(--bg-card);
      border: 1px solid var(--border-color);
      border-radius: 6px;
      padding: 1.25rem;
    }
    .metric-value {
      font-size: 1.8rem;
      font-weight: 700;
      color: var(--text-heading);
      margin: 0.25rem 0;
    }
    .metric-label {
      font-size: 0.85rem;
      color: var(--text-secondary);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .status-badge {
      display: inline-block;
      border-radius: 4px;
      padding: 0.2rem 0.5rem;
      font-size: 0.8rem;
      font-weight: 600;
    }
    .status-complete { background: rgba(63, 185, 80, 0.2); color: var(--accent-green); border: 1px solid var(--accent-green); }
    .status-partial { background: rgba(210, 153, 34, 0.2); color: var(--accent-amber); border: 1px solid var(--accent-amber); }
    .status-not_started { background: rgba(139, 148, 158, 0.2); color: var(--text-secondary); border: 1px solid var(--text-secondary); }
    
    /* Readiness Panel Styles */
    .decision-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 1rem;
      border-bottom: 1px solid var(--border-color);
      padding-bottom: 1rem;
      margin-bottom: 1rem;
    }
    .decision-badge {
      display: inline-block;
      padding: 0.4rem 0.8rem;
      border-radius: 6px;
      font-size: 1rem;
      font-weight: 700;
      letter-spacing: 0.05em;
    }
    .decision-ready { background: rgba(63, 185, 80, 0.2); color: var(--accent-green); border: 2px solid var(--accent-green); }
    .decision-blocked { background: rgba(248, 81, 73, 0.2); color: var(--accent-red); border: 2px solid var(--accent-red); }
    .decision-review { background: rgba(210, 153, 34, 0.2); color: var(--accent-amber); border: 2px solid var(--accent-amber); }
    .readiness-counts {
      font-size: 0.95rem;
      color: var(--text-primary);
      margin-bottom: 1rem;
    }
    .readiness-explanation {
      font-size: 0.95rem;
      color: var(--text-secondary);
      margin-bottom: 1.25rem;
      padding: 0.75rem;
      background-color: var(--bg-card);
      border-left: 3px solid var(--accent-blue);
      border-radius: 4px;
    }
    .no-findings {
      color: var(--accent-green);
      font-weight: 500;
      padding: 0.75rem;
      background: rgba(63, 185, 80, 0.1);
      border-radius: 6px;
    }
    .findings-list {
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 1rem;
    }
    .finding-item {
      background-color: var(--bg-card);
      border: 1px solid var(--border-color);
      border-radius: 6px;
      padding: 1rem;
    }
    .finding-blocker { border-left: 4px solid var(--accent-red); }
    .finding-warning { border-left: 4px solid var(--accent-amber); }
    .finding-info { border-left: 4px solid var(--accent-blue); }

    .finding-header {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      margin-bottom: 0.5rem;
      font-size: 0.85rem;
    }
    .severity-badge {
      font-weight: 700;
      padding: 0.15rem 0.4rem;
      border-radius: 4px;
      font-size: 0.75rem;
    }
    .severity-blocker { background: rgba(248, 81, 73, 0.2); color: var(--accent-red); border: 1px solid var(--accent-red); }
    .severity-warning { background: rgba(210, 153, 34, 0.2); color: var(--accent-amber); border: 1px solid var(--accent-amber); }
    .severity-info { background: rgba(88, 166, 255, 0.2); color: var(--accent-blue); border: 1px solid var(--accent-blue); }

    .finding-title {
      color: var(--text-heading);
      font-size: 1.05rem;
      margin-bottom: 0.4rem;
    }
    .finding-reason {
      color: var(--text-primary);
      font-size: 0.9rem;
      margin-bottom: 0.5rem;
    }
    .finding-action {
      color: var(--accent-blue);
      font-size: 0.9rem;
      margin-bottom: 0.5rem;
    }
    .finding-link {
      display: inline-block;
      margin-top: 0.25rem;
      font-size: 0.85rem;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 1rem;
    }
    th, td {
      padding: 0.75rem;
      text-align: left;
      border-bottom: 1px solid var(--border-color);
    }
    th {
      background-color: var(--bg-card);
      color: var(--text-heading);
      font-size: 0.9rem;
    }
    td {
      font-size: 0.9rem;
    }
    nav ul {
      list-style: none;
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem;
    }
    nav a, a.nav-link {
      display: inline-block;
      background-color: var(--bg-card);
      color: var(--accent-blue);
      text-decoration: none;
      padding: 0.5rem 1rem;
      border-radius: 6px;
      border: 1px solid var(--border-color);
      font-size: 0.9rem;
      font-weight: 500;
      transition: background-color 0.2s;
    }
    nav a:hover, a.nav-link:hover, nav a:focus, a.nav-link:focus {
      background-color: #2b313a;
      outline: 2px solid var(--accent-blue);
    }
    .privacy-notice {
      background-color: rgba(88, 166, 255, 0.08);
      border: 1px solid rgba(88, 166, 255, 0.3);
      border-radius: 6px;
      padding: 1rem;
      font-size: 0.875rem;
      color: var(--text-primary);
    }
    .data-boundary {
      border-color: rgba(210, 153, 34, 0.55);
      background-color: rgba(210, 153, 34, 0.1);
    }
    .boundary-label {
      color: var(--accent-amber);
      font-size: 1.05rem;
      font-weight: 800;
      letter-spacing: 0.08em;
      margin-bottom: 0.5rem;
      text-transform: uppercase;
    }
    .boundary-warning {
      color: var(--text-heading);
      font-size: 1rem;
      font-weight: 700;
      margin-bottom: 0.35rem;
      text-transform: uppercase;
    }
    .table-scroll {
      max-width: 100%;
      overflow-x: auto;
    }
    td, th, code {
      overflow-wrap: anywhere;
    }
    .result-table {
      min-width: 600px;
    }
    .classification-badge {
      border: 1px solid currentColor;
      border-radius: 4px;
      display: inline-block;
      font-size: 0.75rem;
      font-weight: 700;
      padding: 0.2rem 0.4rem;
    }
    @media (max-width: 600px) {
      body { padding: 1rem; }
      section { padding: 1rem; }
      h1 { font-size: 1.65rem; }
      .metric-value { font-size: 1.55rem; }
    }
  </style>
</head>
<body>
  <header>
    <div>
      <span class="badge-synthetic">Synthetic Evaluation</span>
    </div>
    <p class="showcase-kicker">${escapeHtml(showcase.title)}</p>
    <h1>${escapeHtml(project.projectName)} Unified Control Center</h1>
    <p class="subtitle">Approved-scope product completion and current migration, prediction, and retraining results.</p>
  </header>

  <main>
    <!-- FP2-B064: Approved product scope showcase -->
    <section id="approved-scope" aria-label="Approved Safe Showcase Scope">
      <div class="showcase-header">
        <div>
          <h2>${escapeHtml(showcase.title)}</h2>
          <p class="section-kicker">${escapeHtml(showcase.scopeLabel)}</p>
        </div>
        <span class="scope-total-badge">100% OF CURRENT APPROVED / SAFE SHOWCASE SCOPE</span>
      </div>
      <p class="subtitle">Current migrated product areas are complete within the approved safe showcase scope below. This is not total legacy-system completion.</p>
      <div class="grid-3" style="margin-top: 1.25rem;">
        ${showcase.productAreas.map(area => `
          <article class="card scope-card" aria-label="${escapeHtml(area.name)} approved scope">
            <h3>${escapeHtml(area.name)}</h3>
            <p class="metric-label">${escapeHtml(area.scopeLabel)}</p>
            <div class="scope-counts">
              <span class="scope-count">${area.completedCount} / ${area.approvedCount}</span>
              <span class="scope-percent">${area.percentage.toFixed(0)}%</span>
            </div>
            <p class="scope-status">${escapeHtml(showcase.scopeLabel)}</p>
            <ul class="scope-list">
              ${area.approvedItems.map(item => `<li>${escapeHtml(item)}</li>`).join('')}
            </ul>
            <p class="scope-highlight"><strong>Highlight:</strong> ${escapeHtml(area.highlight)}</p>
          </article>
        `).join('')}
      </div>
      <p class="scope-note"><strong>Deferred scope:</strong> ${escapeHtml(showcase.deferredScopeNote)}</p>
      <aside class="ocr-status" aria-label="Housekeeping OCR current status">
        <p class="section-kicker">Housekeeping OCR</p>
        <dl>
          <dt>Secure server architecture</dt>
          <dd>${escapeHtml(showcase.housekeepingOcrStatus.architecture)} (secure server boundary)</dd>
          <dt>Gemini server adapter</dt>
          <dd>${escapeHtml(showcase.housekeepingOcrStatus.geminiAdapter)}</dd>
          <dt>OCR availability preflight</dt>
          <dd>${escapeHtml(showcase.housekeepingOcrStatus.availabilityPreflight)} — checked before each submission.</dd>
          <dt>Unavailable fallback</dt>
          <dd>${escapeHtml(showcase.housekeepingOcrStatus.providerUnavailableFallback)} — manual entry remains usable.</dd>
          <dt>Provider-failure recovery</dt>
          <dd>${escapeHtml(showcase.housekeepingOcrStatus.providerFailureRecovery)} — no writes or retries.</dd>
          <dt>Live Gemini verification</dt>
          <dd>${escapeHtml(showcase.housekeepingOcrStatus.liveVerification)} — ${escapeHtml(showcase.housekeepingOcrStatus.deferredReason)}</dd>
          <dt>Production OCR accuracy</dt>
          <dd>${escapeHtml(showcase.housekeepingOcrStatus.productionAccuracy)}</dd>
        </dl>
      </aside>
    </section>

    <!-- 0. Unified Migration Readiness Decision Panel -->
    <section id="readiness-panel" aria-label="Migration Readiness Decision Panel">
      <div class="decision-header">
        <h2 style="border-bottom: none; margin-bottom: 0; padding-bottom: 0;">Unified Migration Readiness Decision</h2>
        <span class="decision-badge ${decisionBadgeClass}" role="status">${escapeHtml(decisionBadgeText)}</span>
      </div>

      <p class="readiness-explanation">
        <strong>Evaluation Scope:</strong> Implemented readiness reflects automated checks across Accounting and Gallery subsystems. Implemented scope readiness does not authorize production deployment or imply 100% roadmap completion.
      </p>

      <div class="readiness-counts">
        <span><strong>Blocker Count:</strong> ${readiness.blockerCount}</span> &nbsp;|&nbsp;
        <span><strong>Warning Count:</strong> ${readiness.warningCount}</span> &nbsp;|&nbsp;
        <span><strong>Info Count:</strong> ${readiness.infoCount}</span>
      </div>

      ${readiness.findings.length === 0 ? `
        <div class="no-findings" role="status">
          ✓ All implemented-scope checks passed cleanly. No blocking issues or warnings detected.
        </div>
      ` : `
        <ul class="findings-list" aria-label="Readiness Findings">
          ${readiness.findings.map(f => `
            <li class="finding-item finding-${escapeHtml(f.severity.toLowerCase())}">
              <div class="finding-header">
                <span class="severity-badge severity-${escapeHtml(f.severity.toLowerCase())}">[${escapeHtml(f.severity)}]</span>
                <span class="finding-source">Source: <strong>${escapeHtml(f.source)}</strong></span>
                <span class="finding-id"><code>${escapeHtml(f.id)}</code></span>
              </div>
              <h4 class="finding-title">${escapeHtml(f.title)}</h4>
              <p class="finding-reason">${escapeHtml(f.reason)}</p>
              <p class="finding-action"><strong>Next Action:</strong> ${escapeHtml(f.nextAction)}</p>
              ${f.detailHtmlPath ? `
                <a href="${escapeHtml(f.detailHtmlPath)}" class="nav-link finding-link">View Subsystem Detail (${escapeHtml(f.source)})</a>
              ` : ''}
            </li>
          `).join('')}
        </ul>
      `}
    </section>

    <!-- 1. Executive Summary -->
    <section id="executive-summary">
      <h2>1. Executive Summary</h2>
      <div class="grid-2">
        <div class="card">
          <span class="metric-label">Implemented-Scope Completion</span>
          <div class="metric-value" style="color: var(--accent-green);">${implementedPct}%</div>
          <p class="subtitle">${completion.implementedScopeCompletion.completedChecks} / ${completion.implementedScopeCompletion.totalChecks} automated checks passed across active capabilities.</p>
        </div>
        <div class="card">
          <span class="metric-label">Declared-Roadmap View</span>
          <div class="metric-value" style="color: var(--accent-amber);">${roadmapPct}%</div>
          <p class="subtitle">${completion.declaredRoadmapCompletion.completeCapabilitiesCount} of ${completion.declaredRoadmapCompletion.totalCapabilitiesCount} total roadmap capabilities complete. Not the approved showcase scope.</p>
        </div>
      </div>
    </section>

    <!-- 2. Accounting Outcomes -->
    <section id="accounting-outcomes">
      <h2>2. Accounting Outcomes</h2>
      <p class="section-kicker">Migration Result · fresh current run</p>
      <div class="grid-3">
        <div class="card">
          <span class="metric-label">Accepted Records</span>
          <div class="metric-value">${accounting.acceptedCount}</div>
          <p class="subtitle">Rejected: ${accounting.rejectedCount} | Duplicates: ${accounting.duplicateCount}</p>
        </div>
        <div class="card">
          <span class="metric-label">Committed Ledger Rows</span>
          <div class="metric-value">${accounting.ledgerCount}</div>
          <p class="subtitle">SQLite Migration Ledger</p>
        </div>
        <div class="card">
          <span class="metric-label">Dataset Hash Prefix</span>
          <div class="metric-value" style="font-size: 1.2rem; font-family: monospace;">${escapeHtml(accounting.datasetHashPrefix)}</div>
          <p class="subtitle">Deterministic Seed Baseline</p>
        </div>
      </div>
    </section>

    <!-- 3. Accounting Forecast -->
    <section id="accounting-forecast">
      <h2>3. Accounting Forecast</h2>
      <p class="section-kicker">Prediction Result · fresh current run</p>
      <div class="grid-3">
        <div class="card">
          <span class="metric-label">Selected Alpha</span>
          <div class="metric-value">${accounting.selectedAlpha.toFixed(2)}</div>
          <p class="subtitle">Model: ${escapeHtml(accounting.modelId)} v${escapeHtml(accounting.modelVersion)}</p>
        </div>
        <div class="card">
          <span class="metric-label">Training Window</span>
          <div class="metric-value">${formatMonthRange(accounting.forecastTrainingWindow)}</div>
          <p class="subtitle">${accounting.forecastTrainingWindow.endMonth - accounting.forecastTrainingWindow.startMonth + 1} months · rolling MAE ${accounting.trainingRollingMae.toFixed(4)}</p>
        </div>
        <div class="card">
          <span class="metric-label">Holdout Window</span>
          <div class="metric-value">${formatMonthRange(accounting.forecastHoldoutWindow)}</div>
          <p class="subtitle">${accounting.forecastHoldoutWindow.endMonth - accounting.forecastHoldoutWindow.startMonth + 1} months</p>
        </div>
      </div>
      <div class="grid-3" style="margin-top: 1.25rem;">
        <div class="card">
          <span class="metric-label">Holdout MAE</span>
          <div class="metric-value">$${accounting.forecastMae.toFixed(4)}</div>
          <p class="subtitle">Mean Absolute Error</p>
        </div>
        <div class="card">
          <span class="metric-label">Holdout sMAPE</span>
          <div class="metric-value">${accounting.forecastSmape.toFixed(4)}%</div>
          <p class="subtitle">Symmetric Mean Abs Pct Error</p>
        </div>
        <div class="card">
          <span class="metric-label">Training Rolling MAE</span>
          <div class="metric-value">${accounting.trainingRollingMae.toFixed(4)}</div>
          <p class="subtitle">Training metric on ${formatMonthRange(accounting.forecastTrainingWindow)}</p>
        </div>
      </div>
    </section>

    <!-- 4. Accounting Retraining -->
    <section id="accounting-retraining">
      <h2>4. Accounting Retraining Comparison</h2>
      <p class="section-kicker">Retraining Result · original vs retrained on common holdout</p>
      <div class="grid-3">
        <div class="card">
          <span class="metric-label">Original Training Window</span>
          <div class="metric-value">${formatMonthRange(accounting.originalTrainingWindow)}</div>
          <p class="subtitle">Original model · alpha ${accounting.originalSelectedAlpha.toFixed(2)}</p>
        </div>
        <div class="card">
          <span class="metric-label">Retrained Training Window</span>
          <div class="metric-value">${formatMonthRange(accounting.retrainedTrainingWindow)}</div>
          <p class="subtitle">Retrained model · alpha ${accounting.retrainedSelectedAlpha.toFixed(2)} · holdout ${formatMonthRange(accounting.retrainingHoldoutWindow)}</p>
        </div>
        <div class="card">
          <span class="metric-label">Interpretation</span>
          <div class="metric-value" style="color: ${classificationColor(accounting.retrainingClassifications.mae)}; font-size: 1.25rem; text-transform: uppercase;">MAE ${classificationLabel(accounting.retrainingClassifications.mae)}</div>
          <p class="subtitle">sMAPE ${classificationLabel(accounting.retrainingClassifications.smape)}</p>
        </div>
      </div>
      <div class="table-scroll">
        <table class="result-table" aria-label="Original versus retrained holdout results">
          <thead>
            <tr>
              <th>Metric</th>
              <th>Original</th>
              <th>Retrained</th>
              <th>Delta</th>
              <th>Interpretation</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><strong>MAE</strong></td>
              <td>$${accounting.originalModelMetrics.mae.toFixed(4)}</td>
              <td>$${accounting.retrainedModelMetrics.mae.toFixed(4)}</td>
              <td>${accounting.metricDeltas.maeDelta.toFixed(4)} (${accounting.metricDeltas.maePercentageDelta.toFixed(4)}%)</td>
              <td><span class="classification-badge" style="color: ${classificationColor(accounting.retrainingClassifications.mae)};">${classificationLabel(accounting.retrainingClassifications.mae)}</span></td>
            </tr>
            <tr>
              <td><strong>sMAPE</strong></td>
              <td>${accounting.originalModelMetrics.smape.toFixed(4)}%</td>
              <td>${accounting.retrainedModelMetrics.smape.toFixed(4)}%</td>
              <td>${accounting.metricDeltas.smapeDelta.toFixed(4)} pts (${accounting.metricDeltas.smapePercentageDelta.toFixed(4)}%)</td>
              <td><span class="classification-badge" style="color: ${classificationColor(accounting.retrainingClassifications.smape)};">${classificationLabel(accounting.retrainingClassifications.smape)}</span></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- 5. Gallery Backup Preview -->
    <section id="gallery-preview">
      <h2>5. Gallery Backup Preview</h2>
      <div class="grid-3">
        <div class="card">
          <span class="metric-label">Total Media Items</span>
          <div class="metric-value">${galleryPreview.totalMediaCount}</div>
          <p class="subtitle">Backup Version: ${escapeHtml(galleryPreview.backupVersion)}</p>
        </div>
        <div class="card">
          <span class="metric-label">Accepted Media</span>
          <div class="metric-value">${galleryPreview.acceptedCount}</div>
          <p class="subtitle">Rejected: ${galleryPreview.rejectedCount} | Dupes: ${galleryPreview.duplicateCount}</p>
        </div>
        <div class="card">
          <span class="metric-label">Accepted Bytes</span>
          <div class="metric-value">${(galleryPreview.acceptedByteTotal / 1024).toFixed(1)} KB</div>
          <p class="subtitle">Privacy Excluded: ${galleryPreview.privacyExcludedCount}</p>
        </div>
      </div>
    </section>

    <!-- 6. Gallery Import Storage -->
    <section id="gallery-import">
      <h2>6. Gallery Import Storage</h2>
      <div class="grid-3">
        <div class="card">
          <span class="metric-label">Committed Objects</span>
          <div class="metric-value">${galleryImport.committedMediaCount}</div>
          <p class="subtitle">Import Run Prefix: ${escapeHtml(galleryImport.importRunIdPrefix)}</p>
        </div>
        <div class="card">
          <span class="metric-label">Unique Physical Objects</span>
          <div class="metric-value">${galleryImport.uniqueObjectCount}</div>
          <p class="subtitle">Content Addressed SHA-256</p>
        </div>
        <div class="card">
          <span class="metric-label">Committed Byte Total</span>
          <div class="metric-value">${(galleryImport.committedByteTotal / 1024).toFixed(1)} KB</div>
          <p class="subtitle">Privacy Boundary: ${galleryImport.privacyCheck ? 'PASSED' : 'FAILED'}</p>
        </div>
      </div>
    </section>

    <!-- 7. Restart and Replay -->
    <section id="restart-replay">
      <h2>7. Restart and Replay Verification</h2>
      <div class="grid-2">
        <div class="card">
          <h3>Accounting Domain</h3>
          <p>Restart Persistence: <strong style="color: var(--accent-green);">${accounting.restartPersistenceResult ? 'VERIFIED' : 'FAILED'}</strong></p>
          <p>Idempotent Replay: <strong style="color: var(--accent-green);">${accounting.replayResult ? 'VERIFIED' : 'FAILED'}</strong></p>
        </div>
        <div class="card">
          <h3>Gallery Domain</h3>
          <p>Restart Persistence: <strong style="color: var(--accent-green);">${galleryImport.restartResult ? 'VERIFIED' : 'FAILED'}</strong></p>
          <p>Idempotent Replay (Zero Inserts): <strong style="color: var(--accent-green);">${galleryImport.replayResult ? 'VERIFIED' : 'FAILED'}</strong></p>
        </div>
      </div>
    </section>

    <!-- 8. Rollback Audit -->
    <section id="rollback-audit">
      <h2>8. Rollback Audit</h2>
      <div class="grid-2">
        <div class="card">
          <h3>Accounting Rollback</h3>
          <p>Rollback Audit Ledger: <strong style="color: var(--accent-green);">${accounting.rollbackAuditResult ? 'VERIFIED' : 'FAILED'}</strong></p>
        </div>
        <div class="card">
          <h3>Gallery Rollback</h3>
          <p>Rollback Audit Status: <strong style="color: var(--accent-green);">${galleryImport.rollbackAuditResult ? 'VERIFIED' : 'FAILED'}</strong></p>
          <p>Shared Object Retention: <strong style="color: var(--accent-green);">${galleryImport.rollbackResult ? 'VERIFIED' : 'FAILED'}</strong></p>
        </div>
      </div>
    </section>

    <!-- 9. Capability Completion Matrix -->
    <section id="capability-matrix">
      <h2>9. Capability Completion Matrix</h2>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Capability ID</th>
              <th>Title</th>
              <th>Status</th>
              <th>Checks (Passed / Total)</th>
              <th>Derived %</th>
              <th>Details</th>
              <th>Route</th>
            </tr>
          </thead>
          <tbody>
            ${capabilities.map(c => `
              <tr>
                <td><code>${escapeHtml(c.id)}</code></td>
                <td><strong>${escapeHtml(c.title)}</strong></td>
                <td><span class="status-badge status-${escapeHtml(c.status)}">${escapeHtml(c.status)}</span></td>
                <td>${c.completedChecks} / ${c.totalChecks}</td>
                <td>${c.derivedPercentage.toFixed(0)}%</td>
                <td>${escapeHtml(c.reason)}</td>
                <td>${c.route ? `<a href="${escapeHtml(c.route)}" class="nav-link" style="padding: 0.2rem 0.5rem; font-size: 0.8rem;">View</a>` : '-'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </section>

    <!-- 10. Not Yet Implemented -->
    <section id="not-yet-implemented">
      <h2>10. Not Yet Implemented Capabilities</h2>
      <p style="margin-bottom: 1rem; color: var(--text-secondary);">The following capabilities belong to the overall product roadmap but are not yet implemented in the repository.</p>
      <div class="grid-2">
        ${capabilities.filter(c => c.status === 'not_started').map(c => `
          <div class="card">
            <h3>${escapeHtml(c.title)} (<code>${escapeHtml(c.id)}</code>)</h3>
            <p class="subtitle">${escapeHtml(c.reason)}</p>
            <span class="status-badge status-not_started" style="margin-top: 0.5rem;">NOT STARTED (0%)</span>
          </div>
        `).join('')}
      </div>
    </section>

    <!-- 11. Demo Navigation -->
    <section id="demo-navigation">
      <h2>11. Detailed Demo Routes Navigation</h2>
      <nav aria-label="Detailed Demo Routes">
        <ul>
          <li><a href="${escapeHtml(links.controlCenterHtml)}">Control Center HTML (${escapeHtml(links.controlCenterHtml)})</a></li>
          <li><a href="${escapeHtml(links.controlCenterJson)}">Control Center JSON (${escapeHtml(links.controlCenterJson)})</a></li>
          <li><a href="${escapeHtml(links.accountingHtml)}">Accounting Outcomes HTML (${escapeHtml(links.accountingHtml)})</a></li>
          <li><a href="${escapeHtml(links.accountingJson)}">Accounting Outcomes JSON (${escapeHtml(links.accountingJson)})</a></li>
          <li><a href="${escapeHtml(links.galleryPreviewHtml)}">Gallery Migration Preview HTML (${escapeHtml(links.galleryPreviewHtml)})</a></li>
          <li><a href="${escapeHtml(links.galleryPreviewJson)}">Gallery Migration Preview JSON (${escapeHtml(links.galleryPreviewJson)})</a></li>
          <li><a href="${escapeHtml(links.galleryImportHtml)}">Gallery Import Commit HTML (${escapeHtml(links.galleryImportHtml)})</a></li>
          <li><a href="${escapeHtml(links.galleryImportJson)}">Gallery Import Commit JSON (${escapeHtml(links.galleryImportJson)})</a></li>
        </ul>
      </nav>
    </section>

    <!-- 12. Synthetic Data and Privacy Notice -->
    <section id="privacy-notice">
      <h2>12. Synthetic Data & Privacy Notice</h2>
      <div class="privacy-notice data-boundary">
        <p class="boundary-label">${escapeHtml(showcase.dataBoundary.label)}</p>
        <p class="boundary-warning">${escapeHtml(showcase.dataBoundary.accuracyNote)}</p>
        <p class="boundary-warning">${escapeHtml(showcase.dataBoundary.householdPerformanceNote)}</p>
        <p><strong>Notice:</strong> This Unified Control Center operates strictly on synthetic local data generated via deterministic seeds. No real financial credentials, personal photos, face descriptors, GPS coordinates, or private user identifiers are accessed, stored, or processed.</p>
        <p style="margin-top: 0.5rem; color: var(--text-secondary);">Node Runtime Version: ${escapeHtml(runtime.requiredNodeMajor)} | Listener: ${escapeHtml(runtime.listenerHost)} | Loopback Only: ${runtime.isLoopbackOnly ? 'YES' : 'NO'}</p>
      </div>
    </section>
  </main>
</body>
</html>`;
}
