import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import { startAccountingOutcomeLabDemoLauncher } from '../src/accounting-outcome-lab/demo-launcher.js';
import { executeSyntheticGalleryMigrationCommitWorkflow } from '../src/gallery-migration/actual-result.js';

function fetchUrl(url: string): Promise<{ statusCode: number; contentType: string; body: string }> {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
      let data = '';
      res.on('data', chunk => {
        data += chunk;
      });
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode ?? 0,
          contentType: res.headers['content-type'] ?? '',
          body: data,
        });
      });
    }).on('error', reject);
  });
}

describe('Gallery Import Demo Launcher Integration & HTTP Routes', () => {
  it('launches loopback demo server and exposes all 6 HTML and JSON endpoints', async () => {
    const instance = await startAccountingOutcomeLabDemoLauncher({ silent: true });

    try {
      assert.equal(instance.host, '127.0.0.1');

      // 1. Accounting HTML
      const acctHtml = await fetchUrl(instance.htmlUrl);
      assert.equal(acctHtml.statusCode, 200);
      assert.equal(acctHtml.contentType.includes('text/html'), true);

      // 2. Accounting JSON
      const acctJson = await fetchUrl(instance.jsonUrl);
      assert.equal(acctJson.statusCode, 200);
      assert.equal(acctJson.contentType.includes('application/json'), true);

      // 3. Gallery Migration Preview HTML
      const galPrevHtml = await fetchUrl(instance.galleryHtmlUrl);
      assert.equal(galPrevHtml.statusCode, 200);
      assert.equal(galPrevHtml.contentType.includes('text/html'), true);

      // 4. Gallery Migration Preview JSON
      const galPrevJson = await fetchUrl(instance.galleryJsonUrl);
      assert.equal(galPrevJson.statusCode, 200);
      assert.equal(galPrevJson.contentType.includes('application/json'), true);

      // 5. Gallery Import Commit HTML
      const galImpHtml = await fetchUrl(instance.galleryImportHtmlUrl);
      assert.equal(galImpHtml.statusCode, 200);
      assert.equal(galImpHtml.contentType.includes('text/html'), true);
      assert.equal(galImpHtml.body.includes('Synthetic Gallery Import Commit'), true);
      assert.equal(galImpHtml.body.includes('Overall Completion'), true);

      // 6. Gallery Import Commit JSON
      const galImpJson = await fetchUrl(instance.galleryImportJsonUrl);
      assert.equal(galImpJson.statusCode, 200);
      assert.equal(galImpJson.contentType.includes('application/json'), true);
      const parsed = JSON.parse(galImpJson.body);
      for (const [secName, sec] of Object.entries(parsed.completion.sections as Record<string, { failedCheckNames: string[] }>)) {
        if (sec.failedCheckNames && sec.failedCheckNames.length > 0) {
          console.log('FAILED SECTION:', secName, sec.failedCheckNames);
        }
      }
      assert.equal(parsed.status, 'success');
      assert.equal(parsed.commitResult.committedMediaCount, 4);

      // Privacy boundary check in HTML/JSON output
      assert.equal(galImpHtml.body.includes('faceDescriptors'), false);
      assert.equal(galImpHtml.body.includes('exifGps'), false);
      assert.equal(galImpHtml.body.includes('synthetic-secret-token'), false);
      assert.equal(galImpJson.body.includes('faceDescriptors'), false);
      assert.equal(galImpJson.body.includes('synthetic-secret-token'), false);
    } finally {
      await instance.stop();
    }
  });

  it('demonstrates fresh two-run reproducibility', () => {
    const run1 = executeSyntheticGalleryMigrationCommitWorkflow();
    const run2 = executeSyntheticGalleryMigrationCommitWorkflow();

    assert.equal(run1.sourceHash, run2.sourceHash);
    assert.equal(run1.commitResult.importRunId, run2.commitResult.importRunId);
    assert.equal(run1.commitResult.committedMediaCount, run2.commitResult.committedMediaCount);
    assert.equal(run1.commitResult.uniqueObjectCount, run2.commitResult.uniqueObjectCount);
    assert.equal(run1.commitResult.committedByteTotal, run2.commitResult.committedByteTotal);
    assert.equal(run1.restartPersistenceResult.runExistsAfterReopen, run2.restartPersistenceResult.runExistsAfterReopen);
    assert.equal(run1.rollbackResult.removedMediaCount, run2.rollbackResult.removedMediaCount);
  });
});
