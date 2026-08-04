import { deepStrictEqual, equal, match, ok } from 'node:assert';
import { describe, test } from 'node:test';
import { startAccountingOutcomeLabDemoLauncher } from '../src/index.js';

describe('Gallery Migration Demo Server & Reproducibility', () => {
  test('16. loopback-only route availability and HTTP 200 responses', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      equal(launcher.host, '127.0.0.1');

      // Test Gallery HTML route
      const htmlRes = await fetch(launcher.galleryHtmlUrl);
      equal(htmlRes.status, 200);
      equal(htmlRes.headers.get('content-type')?.includes('text/html'), true);
      const htmlText = await htmlRes.text();
      match(htmlText, /Synthetic Gallery Migration Preview/);

      // Test Gallery JSON route
      const jsonRes = await fetch(launcher.galleryJsonUrl);
      equal(jsonRes.status, 200);
      equal(jsonRes.headers.get('content-type')?.includes('application/json'), true);
      const jsonBody = (await jsonRes.json()) as Record<string, unknown>;
      equal(jsonBody.status, 'success');
      ok(typeof jsonBody.sourceHash === 'string');
      ok(typeof jsonBody.acceptedCount === 'number');
    } finally {
      await launcher.stop();
    }
  });

  test('17. Accounting route non-regression', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      // Confirm accounting HTML route
      const htmlRes = await fetch(launcher.htmlUrl);
      equal(htmlRes.status, 200);
      const htmlText = await htmlRes.text();
      match(htmlText, /Accounting Outcome Lab/);

      // Confirm accounting JSON route
      const jsonRes = await fetch(launcher.jsonUrl);
      equal(jsonRes.status, 200);
      const jsonBody = (await jsonRes.json()) as Record<string, unknown>;
      equal(jsonBody.status, 'success');
    } finally {
      await launcher.stop();
    }
  });

  test('18. two-run reproducibility', async () => {
    const launcher1 = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    let json1: Record<string, unknown>;
    try {
      const res = await fetch(launcher1.galleryJsonUrl);
      json1 = (await res.json()) as Record<string, unknown>;
    } finally {
      await launcher1.stop();
    }

    const launcher2 = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    let json2: Record<string, unknown>;
    try {
      const res = await fetch(launcher2.galleryJsonUrl);
      json2 = (await res.json()) as Record<string, unknown>;
    } finally {
      await launcher2.stop();
    }

    // Exclude port/URL differences and compare substantive JSON payload
    equal(json1.sourceHash, json2.sourceHash);
    equal(json1.acceptedCount, json2.acceptedCount);
    equal(json1.rejectedCount, json2.rejectedCount);
    equal(json1.duplicateCount, json2.duplicateCount);
    equal(json1.privacyExcludedCount, json2.privacyExcludedCount);
    equal(json1.unresolvedAlbumRefCount, json2.unresolvedAlbumRefCount);
    equal(json1.unresolvedTagRefCount, json2.unresolvedTagRefCount);
    equal(json1.acceptedByteTotal, json2.acceptedByteTotal);
    deepStrictEqual(json1.mimeDistribution, json2.mimeDistribution);
    deepStrictEqual(json1.rejectionReasons, json2.rejectionReasons);
    deepStrictEqual(json1.completion, json2.completion);
    equal(json1.isReproducible, true);
    equal(json2.isReproducible, true);
  });
});
