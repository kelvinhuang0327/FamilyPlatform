import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createLocalParentPasswordHash,
  createLocalParentVerifier,
  type LocalParentCredentialConfig,
  type LocalParentPasswordHashRecord,
} from '../src/mission-flow/local-parent-verifier.js';
import { ParentAuthService } from '../src/mission-flow/parent-auth.js';

const SYNTHETIC_PASSWORD = 'synthetic-parent-password-2026';

const syntheticConfig = async (
  parentId = 'synthetic-parent-a',
  householdId = 'synthetic-household-a',
  password = SYNTHETIC_PASSWORD,
): Promise<LocalParentCredentialConfig> => ({
  parentId,
  householdId,
  passwordHash: await createLocalParentPasswordHash(password),
});

test('scrypt records use independent salts and verify only the matching password', async () => {
  const first = await createLocalParentPasswordHash(SYNTHETIC_PASSWORD);
  const second = await createLocalParentPasswordHash(SYNTHETIC_PASSWORD);

  assert.equal(first.algorithm, 'scrypt');
  assert.equal(first.version, 'scrypt-v1');
  assert.deepEqual(first.parameters, {
    N: 16_384,
    r: 8,
    p: 1,
    keyLength: 32,
    saltLengthBytes: 16,
  });
  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.hash, second.hash);

  const verifier = createLocalParentVerifier({
    parentId: 'synthetic-parent-a',
    householdId: 'synthetic-household-a',
    passwordHash: first,
  });
  assert.ok(verifier);
  assert.deepEqual(await verifier({ password: SYNTHETIC_PASSWORD }), {
    parentId: 'synthetic-parent-a',
    householdId: 'synthetic-household-a',
  });
  assert.equal(await verifier({ password: 'incorrect synthetic password' }), null);
});

test('correct password creates a PET-08 session with the configured trusted identity', async () => {
  const config = await syntheticConfig();
  const verifier = createLocalParentVerifier(config);
  assert.ok(verifier);

  const auth = new ParentAuthService({ verifyCredentials: verifier });
  const result = await auth.login({
    username: 'untrusted-form-value',
    password: SYNTHETIC_PASSWORD,
    parentId: 'forged-parent',
    householdId: 'forged-household',
  }, '127.0.0.1');

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(auth.getSession(result.sessionToken), result.context);
  assert.equal(result.context.parentId, config.parentId);
  assert.equal(result.context.householdId, config.householdId);
  assert.deepEqual(await verifier({ password: SYNTHETIC_PASSWORD }), {
    parentId: config.parentId,
    householdId: config.householdId,
  });
});

test('wrong password is rejected and does not issue a PET-08 session token', async () => {
  const verifier = createLocalParentVerifier(await syntheticConfig());
  assert.ok(verifier);
  const auth = new ParentAuthService({ verifyCredentials: verifier });

  const result = await auth.login({ password: 'wrong synthetic password' }, '127.0.0.1');
  assert.deepEqual(result, { ok: false, reason: 'invalid' });
  assert.equal('sessionToken' in result, false);
  assert.equal('context' in result, false);
});

test('blank, missing, oversized, and malformed submitted credentials fail closed', async () => {
  const verifier = createLocalParentVerifier(await syntheticConfig());
  assert.ok(verifier);
  const invalidInputs: readonly unknown[] = [
    null,
    'synthetic password',
    {},
    { password: '' },
    { password: '   \n\t' },
    { password: 42 },
    { password: 'x'.repeat(1_025) },
    Object.create({ password: SYNTHETIC_PASSWORD }) as unknown,
    Object.defineProperty({}, 'password', { get: () => SYNTHETIC_PASSWORD }),
  ];

  for (const credentials of invalidInputs) {
    assert.equal(await verifier(credentials), null);
  }
});

test('trusted family A credentials cannot produce family B identity', async () => {
  const configA = await syntheticConfig('synthetic-parent-a', 'synthetic-household-a', 'synthetic-password-a');
  const configB = await syntheticConfig('synthetic-parent-b', 'synthetic-household-b', 'synthetic-password-b');
  const verifierA = createLocalParentVerifier(configA);
  const verifierB = createLocalParentVerifier(configB);
  assert.ok(verifierA);
  assert.ok(verifierB);

  const authA = new ParentAuthService({ verifyCredentials: verifierA });
  const familyALogin = await authA.login({
    password: 'synthetic-password-a',
    parentId: configB.parentId,
    householdId: configB.householdId,
  }, '127.0.0.1');
  assert.equal(familyALogin.ok, true);
  if (familyALogin.ok) {
    assert.equal(familyALogin.context.parentId, configA.parentId);
    assert.equal(familyALogin.context.householdId, configA.householdId);
  }

  const authB = new ParentAuthService({ verifyCredentials: verifierB });
  const crossFamilyAttempt = await authB.login({ password: 'synthetic-password-a' }, '127.0.0.1');
  assert.deepEqual(crossFamilyAttempt, { ok: false, reason: 'invalid' });
});

test('missing or malformed trusted configuration leaves parent auth unavailable', async () => {
  assert.equal(createLocalParentVerifier(undefined), undefined);
  assert.equal(createLocalParentVerifier(null), undefined);

  const auth = new ParentAuthService({});
  assert.equal(auth.configured, false);
  const result = await auth.login({ password: SYNTHETIC_PASSWORD }, '127.0.0.1');
  assert.deepEqual(result, { ok: false, reason: 'unavailable' });
  assert.equal('sessionToken' in result, false);
});

test('unsupported KDF versions, parameters, and malformed hash formats are disabled', async () => {
  const config = await syntheticConfig();
  const mutateRecord = (changes: Partial<LocalParentPasswordHashRecord>): LocalParentCredentialConfig => ({
    ...config,
    passwordHash: { ...config.passwordHash, ...changes },
  });
  const malformed: readonly unknown[] = [
    mutateRecord({ version: 'scrypt-v2' as 'scrypt-v1' }),
    mutateRecord({ algorithm: 'sha256' as 'scrypt' }),
    mutateRecord({ parameters: { ...config.passwordHash.parameters, N: 1_024 } as unknown as LocalParentPasswordHashRecord['parameters'] }),
    mutateRecord({ salt: 'not-a-canonical-salt' }),
    mutateRecord({ hash: 'not-a-canonical-hash' }),
  ];

  for (const invalidConfig of malformed) {
    assert.equal(createLocalParentVerifier(invalidConfig as LocalParentCredentialConfig), undefined);
  }
});

test('password hash creation rejects blank and oversized input without persisting it', async () => {
  await assert.rejects(createLocalParentPasswordHash(''), TypeError);
  await assert.rejects(createLocalParentPasswordHash(' \t '), TypeError);
  await assert.rejects(createLocalParentPasswordHash('x'.repeat(1_025)), TypeError);
});
