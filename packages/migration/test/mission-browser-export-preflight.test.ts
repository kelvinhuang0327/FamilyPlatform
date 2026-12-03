import assert from 'node:assert/strict';
import test from 'node:test';
import {
  preflightMissionBrowserExport,
  type MissionBrowserExportPreflightResult,
} from '../src/mission-migration/browser-export-preflight.js';
import {
  createMissionRewardState,
  reviewMissionSubmissionDemoOnly,
  submitMissionForReview,
  type MissionRewardState,
} from '../src/mission-flow/mission-rewards.js';

const PRIVATE_CHILD = 'private-child-7f2c';
const PRIVATE_REVIEWER = 'private-reviewer-913a';
const PRIVATE_SESSION = 'private-session-c40d';
const PRIVATE_PROFILE = 'private-profile-32bd';

const makeApprovedLedger = (): MissionRewardState => {
  const pending = submitMissionForReview(createMissionRewardState('Asia/Taipei'), {
    childId: PRIVATE_CHILD,
    missionId: 'shoes-home',
    submittedAt: '2026-11-17T10:00:00.000Z',
  });
  const submission = pending.submissions[0];
  assert.ok(submission);

  return reviewMissionSubmissionDemoOnly(pending, {
    submissionId: submission.id,
    decision: 'approved',
    reviewedAt: '2026-11-17T10:05:00.000Z',
    reviewerId: PRIVATE_REVIEWER,
    reviewMode: 'demo-only',
  });
};

const expectedResult = (
  result: MissionBrowserExportPreflightResult,
): MissionBrowserExportPreflightResult => result;

test('browser export preflight classifies envelopes and ledgers with conserved counts', () => {
  const approvedLedger = makeApprovedLedger();
  const approvedReward = approvedLedger.rewards[0];
  assert.ok(approvedReward);

  const cases: {
    readonly name: string;
    readonly input: unknown;
    readonly expected: MissionBrowserExportPreflightResult;
  }[] = [
    {
      name: 'invalid top-level value',
      input: null,
      expected: expectedResult({
        status: 'invalid_envelope',
        formatValid: false,
        sourceVersion: null,
        counts: null,
        authoritativeXpImportableCount: 0,
        reasonCodes: ['ENVELOPE_INVALID'],
      }),
    },
    {
      name: 'malformed version',
      input: { version: '2', state: {} },
      expected: expectedResult({
        status: 'invalid_envelope',
        formatValid: false,
        sourceVersion: null,
        counts: null,
        authoritativeXpImportableCount: 0,
        reasonCodes: ['ENVELOPE_INVALID'],
      }),
    },
    {
      name: 'unsupported future version',
      input: { version: 2, state: {} },
      expected: expectedResult({
        status: 'unsupported_version',
        formatValid: false,
        sourceVersion: 2,
        counts: null,
        authoritativeXpImportableCount: 0,
        reasonCodes: ['VERSION_UNSUPPORTED'],
      }),
    },
    {
      name: 'version zero with no ledger',
      input: { state: { [PRIVATE_PROFILE]: { marker: true } } },
      expected: expectedResult({
        status: 'no_ledger',
        formatValid: true,
        sourceVersion: 0,
        counts: {
          submissionCount: 0,
          pendingSubmissionCount: 0,
          approvedSubmissionCount: 0,
          needsRetrySubmissionCount: 0,
          rewardCount: 0,
        },
        authoritativeXpImportableCount: 0,
        reasonCodes: ['LEDGER_ABSENT'],
      }),
    },
    {
      name: 'version one with no ledger',
      input: { version: 1, state: {} },
      expected: expectedResult({
        status: 'no_ledger',
        formatValid: true,
        sourceVersion: 1,
        counts: {
          submissionCount: 0,
          pendingSubmissionCount: 0,
          approvedSubmissionCount: 0,
          needsRetrySubmissionCount: 0,
          rewardCount: 0,
        },
        authoritativeXpImportableCount: 0,
        reasonCodes: ['LEDGER_ABSENT'],
      }),
    },
    {
      name: 'version zero approved ledger still needs review',
      input: {
        state: {
          missionRewardState: approvedLedger,
          displayName: PRIVATE_PROFILE,
        },
        sessionToken: PRIVATE_SESSION,
      },
      expected: expectedResult({
        status: 'review_required',
        formatValid: true,
        sourceVersion: 0,
        counts: {
          submissionCount: 1,
          pendingSubmissionCount: 0,
          approvedSubmissionCount: 1,
          needsRetrySubmissionCount: 0,
          rewardCount: 1,
        },
        authoritativeXpImportableCount: 0,
        reasonCodes: ['LEGACY_VERSION_0', 'BROWSER_LEDGER_REQUIRES_REVIEW'],
      }),
    },
    {
      name: 'version one orphan reward is an invalid ledger',
      input: {
        version: 1,
        state: {
          missionRewardState: {
            ...approvedLedger,
            rewards: [{ ...approvedReward, submissionId: 'private-orphan-submission' }],
          },
        },
      },
      expected: expectedResult({
        status: 'invalid_ledger',
        formatValid: false,
        sourceVersion: 1,
        counts: null,
        authoritativeXpImportableCount: 0,
        reasonCodes: ['LEDGER_INVALID'],
      }),
    },
    {
      name: 'version one invalid family time zone is an invalid ledger',
      input: {
        version: 1,
        state: {
          missionRewardState: {
            ...approvedLedger,
            familyTimeZone: 'Not/AZone',
          },
        },
      },
      expected: expectedResult({
        status: 'invalid_ledger',
        formatValid: false,
        sourceVersion: 1,
        counts: null,
        authoritativeXpImportableCount: 0,
        reasonCodes: ['LEDGER_INVALID'],
      }),
    },
    {
      name: 'version one duplicate reward is an invalid ledger',
      input: {
        version: 1,
        state: {
          missionRewardState: {
            ...approvedLedger,
            rewards: [approvedReward, approvedReward],
          },
        },
      },
      expected: expectedResult({
        status: 'invalid_ledger',
        formatValid: false,
        sourceVersion: 1,
        counts: null,
        authoritativeXpImportableCount: 0,
        reasonCodes: ['LEDGER_INVALID'],
      }),
    },
  ];

  const actual = cases.map(({ input }) => preflightMissionBrowserExport(input));
  const expected = cases.map(({ expected }) => expected);
  assert.deepEqual(actual, expected);
  assert.equal(actual.length, cases.length);
  const expectedStatusCounts = {
    invalid_envelope: 2,
    unsupported_version: 1,
    no_ledger: 2,
    invalid_ledger: 3,
    review_required: 1,
  };
  const actualStatusCounts = actual.reduce<Record<string, number>>((counts, { status }) => {
    counts[status] = (counts[status] ?? 0) + 1;
    return counts;
  }, {});
  assert.deepEqual(actualStatusCounts, expectedStatusCounts);
  assert.equal(Object.values(actualStatusCounts).reduce((sum, count) => sum + count, 0), cases.length);
  assert.equal(actual.every(({ authoritativeXpImportableCount }) => authoritativeXpImportableCount === 0), true);

  const orphanCase = cases.find(({ name }) => name.includes('orphan'));
  assert.ok(orphanCase);
  assert.equal(
    JSON.stringify(preflightMissionBrowserExport(orphanCase.input)).includes('private-orphan-submission'),
    false,
  );
});

test('approved browser data remains review-only, private fields stay hidden, and input is unchanged', () => {
  const envelope = {
    version: 1,
    state: {
      missionRewardState: makeApprovedLedger(),
      displayName: PRIVATE_PROFILE,
      householdId: 'private-household-42a1',
    },
    sessionToken: PRIVATE_SESSION,
    originalXpPayload: { amount: 987654321 },
  };
  const before = structuredClone(envelope);

  const report = preflightMissionBrowserExport(envelope);
  const reportJson = JSON.stringify(report);

  assert.equal(report.status, 'review_required');
  assert.equal(report.authoritativeXpImportableCount, 0);
  assert.equal(report.counts?.approvedSubmissionCount, 1);
  assert.deepEqual(envelope, before);
  assert.deepEqual(report, preflightMissionBrowserExport(envelope));
  for (const privateValue of [
    PRIVATE_CHILD,
    PRIVATE_REVIEWER,
    PRIVATE_SESSION,
    PRIVATE_PROFILE,
    'private-household-42a1',
    '987654321',
  ]) {
    assert.equal(reportJson.includes(privateValue), false, `${privateValue} leaked into the report`);
  }
  assert.doesNotMatch(reportJson, /"xp"\s*:/i);
});
