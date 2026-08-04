import type { UnifiedControlCenterResult } from './aggregate-result.js';

export function renderUnifiedControlCenterHtml(data: UnifiedControlCenterResult): string {
  const { project, runtime, accounting, galleryPreview, galleryImport, capabilities, completion, links } = data;

  const implementedPct = completion.implementedScopeCompletion.percentage.toFixed(1);
  const roadmapPct = completion.declaredRoadmapCompletion.percentage.toFixed(1);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${project.projectName} - Unified Family Migration Control Center</title>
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
    h1 {
      color: var(--text-heading);
      font-size: 2rem;
      margin-bottom: 0.5rem;
    }
    .subtitle {
      color: var(--text-secondary);
      font-size: 1rem;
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
      padding: 1rem;
    }
    .metric-value {
      font-size: 1.75rem;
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
  </style>
</head>
<body>
  <header>
    <div>
      <span class="badge-synthetic">Synthetic Evaluation</span>
    </div>
    <h1>${project.projectName} Unified Control Center</h1>
    <p class="subtitle">Aggregate status, validation metrics, and capability matrix across Accounting and Gallery domains.</p>
  </header>

  <main>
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
          <span class="metric-label">Declared-Roadmap Completion</span>
          <div class="metric-value" style="color: var(--accent-amber);">${roadmapPct}%</div>
          <p class="subtitle">${completion.declaredRoadmapCompletion.completeCapabilitiesCount} of ${completion.declaredRoadmapCompletion.totalCapabilitiesCount} total roadmap capabilities complete.</p>
        </div>
      </div>
    </section>

    <!-- 2. Accounting Migration -->
    <section id="accounting-migration">
      <h2>2. Accounting Migration Results</h2>
      <div class="grid-3">
        <div class="card">
          <span class="metric-label">Accepted Transactions</span>
          <div class="metric-value">${accounting.acceptedCount}</div>
          <p class="subtitle">Rejected: ${accounting.rejectedCount} | Duplicate: ${accounting.duplicateCount}</p>
        </div>
        <div class="card">
          <span class="metric-label">Committed Ledger Rows</span>
          <div class="metric-value">${accounting.ledgerCount}</div>
          <p class="subtitle">SQLite Migration Ledger</p>
        </div>
        <div class="card">
          <span class="metric-label">Dataset Hash Prefix</span>
          <div class="metric-value" style="font-size: 1.2rem; font-family: monospace;">${accounting.datasetHashPrefix}</div>
          <p class="subtitle">Deterministic Seed Baseline</p>
        </div>
      </div>
    </section>

    <!-- 3. Accounting Forecast -->
    <section id="accounting-forecast">
      <h2>3. Accounting Forecast</h2>
      <div class="grid-3">
        <div class="card">
          <span class="metric-label">Selected Alpha</span>
          <div class="metric-value">${accounting.selectedAlpha.toFixed(2)}</div>
          <p class="subtitle">Model: ${accounting.modelId}</p>
        </div>
        <div class="card">
          <span class="metric-label">Forecast MAE</span>
          <div class="metric-value">$${accounting.forecastMae.toFixed(2)}</div>
          <p class="subtitle">Mean Absolute Error</p>
        </div>
        <div class="card">
          <span class="metric-label">Forecast sMAPE</span>
          <div class="metric-value">${accounting.forecastSmape.toFixed(2)}%</div>
          <p class="subtitle">Symmetric Mean Abs Pct Error</p>
        </div>
      </div>
    </section>

    <!-- 4. Accounting Retraining -->
    <section id="accounting-retraining">
      <h2>4. Accounting Retraining Comparison</h2>
      <div class="grid-3">
        <div class="card">
          <span class="metric-label">Original Model (12 Mo)</span>
          <div class="metric-value">$${accounting.originalModelMetrics.mae.toFixed(2)}</div>
          <p class="subtitle">sMAPE: ${accounting.originalModelMetrics.smape.toFixed(2)}%</p>
        </div>
        <div class="card">
          <span class="metric-label">Retrained Model (18 Mo)</span>
          <div class="metric-value">$${accounting.retrainedModelMetrics.mae.toFixed(2)}</div>
          <p class="subtitle">sMAPE: ${accounting.retrainedModelMetrics.smape.toFixed(2)}%</p>
        </div>
        <div class="card">
          <span class="metric-label">Retraining Classification</span>
          <div class="metric-value" style="color: var(--accent-green); font-size: 1.4rem; text-transform: uppercase;">${accounting.retrainingClassification}</div>
          <p class="subtitle">MAE Delta: $${accounting.metricDeltas.maeDelta.toFixed(2)}</p>
        </div>
      </div>
    </section>

    <!-- 5. Gallery Backup Preview -->
    <section id="gallery-preview">
      <h2>5. Gallery Backup Preview</h2>
      <div class="grid-3">
        <div class="card">
          <span class="metric-label">Total Media Items</span>
          <div class="metric-value">${galleryPreview.totalMediaCount}</div>
          <p class="subtitle">Backup Version: ${galleryPreview.backupVersion}</p>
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
          <p class="subtitle">Import Run Prefix: ${galleryImport.importRunIdPrefix}</p>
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
              <td><code>${c.id}</code></td>
              <td><strong>${c.title}</strong></td>
              <td><span class="status-badge status-${c.status}">${c.status}</span></td>
              <td>${c.completedChecks} / ${c.totalChecks}</td>
              <td>${c.derivedPercentage.toFixed(0)}%</td>
              <td>${c.reason}</td>
              <td>${c.route ? `<a href="${c.route}" class="nav-link" style="padding: 0.2rem 0.5rem; font-size: 0.8rem;">View</a>` : '-'}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </section>

    <!-- 10. Not Yet Implemented -->
    <section id="not-yet-implemented">
      <h2>10. Not Yet Implemented Capabilities</h2>
      <p style="margin-bottom: 1rem; color: var(--text-secondary);">The following capabilities belong to the overall product roadmap but are not yet implemented in the repository.</p>
      <div class="grid-2">
        ${capabilities.filter(c => c.status === 'not_started').map(c => `
          <div class="card">
            <h3>${c.title} (<code>${c.id}</code>)</h3>
            <p class="subtitle">${c.reason}</p>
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
          <li><a href="${links.controlCenterHtml}">Control Center HTML (${links.controlCenterHtml})</a></li>
          <li><a href="${links.controlCenterJson}">Control Center JSON (${links.controlCenterJson})</a></li>
          <li><a href="${links.accountingHtml}">Accounting Outcomes HTML (${links.accountingHtml})</a></li>
          <li><a href="${links.accountingJson}">Accounting Outcomes JSON (${links.accountingJson})</a></li>
          <li><a href="${links.galleryPreviewHtml}">Gallery Migration Preview HTML (${links.galleryPreviewHtml})</a></li>
          <li><a href="${links.galleryPreviewJson}">Gallery Migration Preview JSON (${links.galleryPreviewJson})</a></li>
          <li><a href="${links.galleryImportHtml}">Gallery Import Commit HTML (${links.galleryImportHtml})</a></li>
          <li><a href="${links.galleryImportJson}">Gallery Import Commit JSON (${links.galleryImportJson})</a></li>
        </ul>
      </nav>
    </section>

    <!-- 12. Synthetic Data and Privacy Notice -->
    <section id="privacy-notice">
      <h2>12. Synthetic Data & Privacy Notice</h2>
      <div class="privacy-notice">
        <p><strong>Notice:</strong> This Unified Control Center operates strictly on synthetic local data generated via deterministic seeds. No real financial credentials, personal photos, face descriptors, GPS coordinates, or private user identifiers are accessed, stored, or processed.</p>
        <p style="margin-top: 0.5rem; color: var(--text-secondary);">Node Runtime Version: ${runtime.requiredNodeMajor} | Listener: ${runtime.listenerHost} | Loopback Only: ${runtime.isLoopbackOnly ? 'YES' : 'NO'}</p>
      </div>
    </section>
  </main>
</body>
</html>`;
}
