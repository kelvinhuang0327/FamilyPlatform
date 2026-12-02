import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createLocalParentPasswordHash,
  type LocalParentPasswordHashRecord,
} from '../src/mission-flow/local-parent-verifier.js';
import { getPetProgress, type PetProgress } from '../src/mission-flow/pet-progression.js';
import type { MissionRewardState } from '../src/mission-flow/mission-rewards.js';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
const launcherPath = join(repositoryRoot, 'packages/migration/src/mission-flow/mission-local-launcher.ts');
const tsxPath = join(repositoryRoot, 'node_modules/tsx/dist/cli.mjs');
const configuredEvidenceParent = process.env.FP2_MISSION_LOCAL_LAUNCHER_ROOT?.trim();
const requestedEvidenceParent = configuredEvidenceParent === undefined
  ? tmpdir()
  : resolve(configuredEvidenceParent);
await mkdir(requestedEvidenceParent, { recursive: true, mode: 0o700 });
const evidenceParent = await realpath(requestedEvidenceParent);
const evidenceRoot = await mkdtemp(join(evidenceParent, 'mission-local-launcher-'));
await chmod(evidenceRoot, 0o700);
const syntheticPassword = 'FP2-PET-12 synthetic parent password';
const syntheticParentId = 'synthetic-parent-12';
const syntheticHouseholdId = 'synthetic-household-12';
const syntheticChildId = 'synthetic-child-12';
const parentAuthPath = '/mission/api/parent';
const rewardsPath = '/mission/api/rewards';
const demoPath = '/mission/api/demo';
const missionPath = '/mission';

interface HostConfig {
  readonly householdId: string;
  readonly familyTimeZone: string;
  readonly households: readonly { readonly householdId: string; readonly familyTimeZone: string }[];
  readonly children: readonly { readonly id: string; readonly name: string; readonly householdId: string }[];
  readonly localParentCredentialConfig: {
    readonly parentId: string;
    readonly householdId: string;
    readonly passwordHash: LocalParentPasswordHashRecord;
  };
}

interface HttpResult {
  readonly statusCode: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

interface Browser {
  readonly cookies: Map<string, string>;
  csrfToken: string;
}

interface RewardPayload {
  readonly mode: string;
  readonly persistence: 'sqlite' | 'session-only';
  readonly familyTimeZone: string;
  readonly children: readonly {
    readonly id: string;
    readonly approvedXp: number;
    readonly petProgress: PetProgress;
  }[];
  readonly rewardState: MissionRewardState;
  readonly authenticated?: boolean;
  readonly parentId?: string;
};

interface ChildExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

interface LauncherProcess {
  readonly child: ReturnType<typeof spawn>;
  readonly pid: number;
  readonly argv: readonly string[];
  readonly output: { stdout: string; stderr: string };
  readonly exit: Promise<ChildExit>;
}

const createPrivateDirectory = async (parent: string, prefix: string): Promise<string> => {
  await mkdir(parent, { recursive: true, mode: 0o700 });
  await chmod(parent, 0o700);
  const directory = await mkdtemp(join(parent, prefix));
  await chmod(directory, 0o700);
  return directory;
};

const createTestDirectory = async (prefix: string): Promise<string> =>
  createPrivateDirectory(join(evidenceRoot!, 'launcher-runs'), prefix);

const makeHostConfig = async (): Promise<HostConfig> => ({
  householdId: syntheticHouseholdId,
  familyTimeZone: 'Asia/Taipei',
  households: [{ householdId: syntheticHouseholdId, familyTimeZone: 'Asia/Taipei' }],
  children: [{ id: syntheticChildId, name: 'Synthetic Child', householdId: syntheticHouseholdId }],
  localParentCredentialConfig: {
    parentId: syntheticParentId,
    householdId: syntheticHouseholdId,
    passwordHash: await createLocalParentPasswordHash(syntheticPassword),
  },
});

const writePrivateConfig = async (filePath: string, config: unknown): Promise<void> => {
  await writeFile(filePath, JSON.stringify(config, null, 2), { mode: 0o600 });
  await chmod(filePath, 0o600);
};

const makeFixture = async (prefix: string) => {
  const directory = await createTestDirectory(prefix);
  const config = await makeHostConfig();
  const configFile = join(directory, 'trusted-host.json');
  const databaseFile = join(directory, 'mission.sqlite');
  await writePrivateConfig(configFile, config);
  return { directory, config, configFile, databaseFile };
};

const spawnLauncher = (args: readonly string[]): LauncherProcess => {
  const argv = [tsxPath, launcherPath, ...args];
  const child = spawn(process.execPath, argv, {
    cwd: repositoryRoot,
    env: { ...process.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output = { stdout: '', stderr: '' };
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => { output.stdout += chunk; });
  child.stderr?.on('data', (chunk: string) => { output.stderr += chunk; });
  child.on('error', (error) => { output.stderr += 'spawn-error:' + error.name; });
  const exit = new Promise<ChildExit>((resolveExit) => {
    child.once('close', (code, signal) => resolveExit({ code, signal }));
  });
  return { child, pid: child.pid ?? -1, argv, output, exit };
};

const waitForReady = async (processHandle: LauncherProcess): Promise<string> => {
  const matcher = /Mission local server ready at (http:\/\/127\.0\.0\.1:\d+)\/mission/;
  const existing = matcher.exec(processHandle.output.stdout);
  if (existing?.[1] !== undefined) return existing[1];

  return new Promise<string>((resolveReady, rejectReady) => {
    let settled = false;
    const finish = (error?: Error, value?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      processHandle.child.stdout?.off('data', onData);
      processHandle.child.stderr?.off('data', onData);
      if (error !== undefined) rejectReady(error);
      else resolveReady(value!);
    };
    const onData = (): void => {
      const found = matcher.exec(processHandle.output.stdout);
      if (found?.[1] !== undefined) finish(undefined, found[1]);
    };
    const timer = setTimeout(() => finish(new Error('Timed out waiting for the local launcher.')), 10_000);
    processHandle.child.stdout?.on('data', onData);
    processHandle.child.stderr?.on('data', onData);
    void processHandle.exit.then((result) => {
      finish(new Error('Launcher exited before readiness with code ' + String(result.code) + '.'));
    });
    onData();
  });
};

const waitForExit = async (processHandle: LauncherProcess, milliseconds = 5_000): Promise<ChildExit> => {
  let timer: NodeJS.Timeout | undefined;
  const result = await Promise.race([
    processHandle.exit,
    new Promise<undefined>((resolveTimeout) => {
      timer = setTimeout(() => resolveTimeout(undefined), milliseconds);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
  if (result !== undefined) return result;
  processHandle.child.kill('SIGKILL');
  return processHandle.exit;
};

const stopLauncher = async (
  processHandle: LauncherProcess,
  signal: NodeJS.Signals = 'SIGTERM',
): Promise<ChildExit> => {
  if (processHandle.child.exitCode === null && processHandle.child.signalCode === null) {
    processHandle.child.kill(signal);
  }
  return waitForExit(processHandle);
};

const waitForHttp = (
  baseUrl: string,
  path: string,
  method = 'GET',
  input?: unknown,
  browser?: Browser,
): Promise<HttpResult> => new Promise((resolveResponse, rejectResponse) => {
  const url = new URL(path, baseUrl);
  const body = input === undefined ? undefined : JSON.stringify(input);
  const headers: Record<string, string | number> = {};
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = Buffer.byteLength(body);
  }
  if (method === 'POST') headers.origin = url.origin;
  if (browser !== undefined) {
    if (browser.cookies.size > 0) {
      headers.cookie = [...browser.cookies].map(([name, value]) => name + '=' + value).join('; ');
    }
    if (browser.csrfToken.length > 0) headers['x-csrf-token'] = browser.csrfToken;
  }

  const outgoing = http.request(url, { method, headers }, (response) => {
    const chunks: Buffer[] = [];
    response.on('data', (chunk: Buffer) => chunks.push(chunk));
    response.on('end', () => {
      const result = {
        statusCode: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      if (browser !== undefined) syncBrowser(browser, result);
      resolveResponse(result);
    });
  });
  outgoing.on('error', rejectResponse);
  if (body !== undefined) outgoing.write(body);
  outgoing.end();
});

const syncBrowser = (browser: Browser, response: HttpResult): void => {
  for (const cookie of response.headers['set-cookie'] ?? []) {
    const pair = cookie.split(';', 1)[0];
    const separator = pair?.indexOf('=') ?? -1;
    if (pair === undefined || separator < 0) continue;
    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);
    if (/;\s*max-age=0/i.test(cookie)) browser.cookies.delete(name);
    else browser.cookies.set(name, value);
  }
  try {
    const payload = JSON.parse(response.body) as { csrfToken?: unknown };
    if (typeof payload.csrfToken === 'string') browser.csrfToken = payload.csrfToken;
  } catch {
    // Non-JSON error responses do not rotate the browser's CSRF proof.
  }
};

const jsonBody = <T>(response: HttpResult): T => JSON.parse(response.body) as T;

const openBrowser = async (baseUrl: string): Promise<Browser> => {
  const browser: Browser = { cookies: new Map(), csrfToken: '' };
  const response = await waitForHttp(baseUrl, parentAuthPath + '/session', 'GET', undefined, browser);
  assert.equal(response.statusCode, 200);
  assert.equal(jsonBody<{ authenticated: boolean }>(response).authenticated, false);
  return browser;
};

const freeLoopbackPort = async (): Promise<number> => {
  const server = http.createServer();
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  const address = server.address();
  assert.ok(address !== null && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>((resolveClose, rejectClose) => {
    server.close((error) => error === undefined ? resolveClose() : rejectClose(error));
  });
  return port;
};

const assertPortClosed = async (port: number): Promise<void> => {
  await new Promise<void>((resolveClosed, rejectClosed) => {
    const request = http.get('http://127.0.0.1:' + port + '/mission', (response) => {
      response.resume();
      rejectClosed(new Error('A rejected launcher left an HTTP listener open.'));
    });
    request.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED') resolveClosed();
      else rejectClosed(error);
    });
  });
};

const assertFileDoesNotExist = async (filePath: string): Promise<void> => {
  await assert.rejects(lstat(filePath), (error: NodeJS.ErrnoException) => error.code === 'ENOENT');
};

const dbSnapshot = (databaseFile: string) => {
  const database = new DatabaseSync(databaseFile);
  try {
    const submissions = database.prepare(
      "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved FROM mission_submissions WHERE household_id = ?",
    ).get(syntheticHouseholdId) as Record<string, number>;
    const rewards = database.prepare(
      'SELECT COUNT(*) AS total, COALESCE(SUM(xp), 0) AS xp FROM mission_rewards WHERE household_id = ?',
    ).get(syntheticHouseholdId) as Record<string, number>;
    return {
      submissions: {
        total: Number(submissions.total),
        pending: Number(submissions.pending),
        approved: Number(submissions.approved),
      },
      rewards: { total: Number(rewards.total), xp: Number(rewards.xp) },
    };
  } finally {
    database.close();
  }
};

const startArguments = (configFile: string, databaseFile: string) => [
  '--config-file', configFile,
  '--database-file', databaseFile,
  '--port', '0',
];

const assertRejectedBeforeListening = async (
  args: readonly string[],
  port: number,
  databaseFile: string,
  expectedError?: RegExp,
): Promise<{ readonly exit: ChildExit; readonly output: string }> => {
  const processHandle = spawnLauncher(args);
  const exit = await waitForExit(processHandle);
  assert.notEqual(exit.code, 0);
  const output = processHandle.output.stdout + processHandle.output.stderr;
  assert.match(output, /Mission local launcher error:/);
  assert.doesNotMatch(output, /Mission local server ready/);
  if (expectedError !== undefined) assert.match(output, expectedError);
  assert.doesNotMatch(output, new RegExp(syntheticPassword));
  assert.equal(output.includes('session-only'), false);
  assert.equal(output.includes('demo-only'), false);
  await assertPortClosed(port);
  await assertFileDoesNotExist(databaseFile);
  return { exit, output };
};

test('--help shows a copyable explicit launch command without credentials', async () => {
  const processHandle = spawnLauncher(['--help']);
  const exit = await waitForExit(processHandle);
  const output = processHandle.output.stdout + processHandle.output.stderr;
  assert.equal(exit.code, 0);
  assert.match(output, /node_modules\/\.bin\/tsx packages\/migration\/src\/mission-flow\/mission-local-launcher\.ts --config-file/);
  assert.match(output, /--database-file <path>/);
  assert.match(output, /No host override is supported/);
  assert.equal(output.includes(syntheticPassword), false);
  assert.equal(output.includes('sessionToken'), false);

  const extraOption = spawnLauncher(['--help', '--password']);
  const extraOptionExit = await waitForExit(extraOption);
  const extraOptionOutput = extraOption.output.stdout + extraOption.output.stderr;
  assert.notEqual(extraOptionExit.code, 0);
  assert.match(extraOptionOutput, /Use --help by itself/);
  assert.equal(extraOptionOutput.includes(syntheticPassword), false);
});

test('trusted HTTP approval and PET-03 progress survive two real launcher processes', async (t) => {
  const fixture = await makeFixture('workflow-');
  const configMode = (await lstat(fixture.configFile)).mode & 0o777;
  assert.equal(configMode, 0o600);
  assert.equal((await lstat(fixture.directory)).mode & 0o777, 0o700);
  const configText = await readFile(fixture.configFile, 'utf8');
  assert.equal(configText.includes(syntheticPassword), false);
  assert.equal(fixture.config.localParentCredentialConfig.passwordHash.algorithm, 'scrypt');

  const argvA = startArguments(fixture.configFile, fixture.databaseFile);
  const processA = spawnLauncher(argvA);
  t.after(async () => {
    if (processA.child.exitCode === null && processA.child.signalCode === null) await stopLauncher(processA);
  });
  const baseA = await waitForReady(processA);
  const portA = Number(new URL(baseA).port);
  assert.ok(processA.pid > 0);
  assert.equal(argvA.includes(syntheticPassword), false);
  assert.equal(processA.output.stderr.includes(syntheticPassword), false);
  assert.equal(processA.output.stdout.includes(syntheticPassword), false);
  assert.match(processA.output.stdout, /persistence: SQLite/);
  const fullArgvA = [process.execPath, ...processA.argv];
  assert.equal(fullArgvA.includes(syntheticPassword), false);

  const page = await waitForHttp(baseA, missionPath);
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /星星資料存放在本機伺服器 SQLite/);

  const browser = await openBrowser(baseA);
  const pendingResponse = await waitForHttp(baseA, rewardsPath + '/submit', 'POST', {
    childId: syntheticChildId,
    missionId: 'shoes-home',
    householdId: 'forged-household',
    familyTimeZone: 'UTC',
  }, browser);
  assert.equal(pendingResponse.statusCode, 200);
  const pendingPayload = jsonBody<RewardPayload>(pendingResponse);
  assert.equal(pendingPayload.persistence, 'sqlite');
  assert.equal(pendingPayload.familyTimeZone, 'Asia/Taipei');
  const pending = pendingPayload.rewardState.submissions.find(({ status }) => status === 'pending');
  assert.ok(pending !== undefined);
  const pendingId = pending.id;

  const deniedApproval = await waitForHttp(baseA, parentAuthPath + '/review', 'POST', {
    submissionId: pendingId,
    decision: 'approved',
  }, browser);
  assert.equal(deniedApproval.statusCode, 401);
  const disabledDemoReview = await waitForHttp(baseA, demoPath + '/review', 'POST', {
    submissionId: pendingId,
    decision: 'approved',
  }, browser);
  assert.equal(disabledDemoReview.statusCode, 404);

  const login = await waitForHttp(baseA, parentAuthPath + '/login', 'POST', {
    credentials: {
      username: 'ignored-synthetic-name',
      password: syntheticPassword,
      parentId: 'forged-parent',
      householdId: 'forged-household',
      reviewerId: 'forged-reviewer',
    },
  }, browser);
  assert.equal(login.statusCode, 200);
  const session = await waitForHttp(baseA, parentAuthPath + '/session', 'GET', undefined, browser);
  assert.equal(session.statusCode, 200);
  assert.equal(jsonBody<RewardPayload>(session).authenticated, true);
  assert.equal(jsonBody<RewardPayload>(session).parentId, syntheticParentId);
  const parentSessionToken = browser.cookies.get('mission_parent_session');
  const parentCsrfProof = browser.csrfToken;
  assert.ok(parentSessionToken !== undefined);

  const approval = await waitForHttp(baseA, parentAuthPath + '/review', 'POST', {
    submissionId: pendingId,
    decision: 'approved',
    parentId: 'forged-parent',
    householdId: 'forged-household',
    reviewerId: 'forged-reviewer',
    familyTimeZone: 'UTC',
    childId: 'forged-child',
  }, browser);
  assert.equal(approval.statusCode, 200);
  const approvedPayload = jsonBody<RewardPayload>(approval);
  assert.equal(approvedPayload.rewardState.submissions[0]?.status, 'approved');
  assert.equal(approvedPayload.rewardState.submissions[0]?.reviewerId, syntheticParentId);
  assert.equal(approvedPayload.rewardState.rewards.length, 1);
  assert.equal(approvedPayload.children[0]?.approvedXp, 10);
  assert.deepEqual(
    approvedPayload.children[0]?.petProgress,
    getPetProgress(syntheticChildId, approvedPayload.rewardState),
  );
  const beforeRestartApiState = approvedPayload;
  const beforeRestartDb = dbSnapshot(fixture.databaseFile);
  assert.equal((await lstat(fixture.databaseFile)).mode & 0o077, 0);
  assert.deepEqual(beforeRestartDb, {
    submissions: { total: 1, pending: 0, approved: 1 },
    rewards: { total: 1, xp: 10 },
  });

  const stopA = await stopLauncher(processA, 'SIGINT');
  assert.deepEqual(stopA, { code: 0, signal: null });
  assert.match(processA.output.stdout, /stopped normally after SIGINT/);
  await assertPortClosed(portA);

  const argvB = startArguments(fixture.configFile, fixture.databaseFile);
  const processB = spawnLauncher(argvB);
  t.after(async () => {
    if (processB.child.exitCode === null && processB.child.signalCode === null) await stopLauncher(processB);
  });
  const baseB = await waitForReady(processB);
  const portB = Number(new URL(baseB).port);
  assert.ok(processB.pid > 0);
  assert.notEqual(processB.pid, processA.pid);
  const reloaded = await waitForHttp(baseB, rewardsPath + '/state');
  assert.equal(reloaded.statusCode, 200);
  const reloadedPayload = jsonBody<RewardPayload>(reloaded);
  assert.equal(reloadedPayload.persistence, 'sqlite');
  assert.equal(reloadedPayload.rewardState.submissions.length, 1);
  assert.equal(reloadedPayload.rewardState.submissions[0]?.id, pendingId);
  assert.equal(reloadedPayload.rewardState.submissions[0]?.status, 'approved');
  assert.equal(reloadedPayload.rewardState.rewards.length, 1);
  assert.equal(reloadedPayload.children[0]?.approvedXp, 10);
  assert.deepEqual(
    reloadedPayload.children[0]?.petProgress,
    getPetProgress(syntheticChildId, reloadedPayload.rewardState),
  );

  const staleSession = await waitForHttp(baseB, parentAuthPath + '/session', 'GET', undefined, browser);
  assert.equal(staleSession.statusCode, 200);
  assert.equal(jsonBody<RewardPayload>(staleSession).authenticated, false);
  assert.equal(browser.cookies.has('mission_parent_session'), false);
  const relogin = await waitForHttp(baseB, parentAuthPath + '/login', 'POST', {
    credentials: { password: syntheticPassword },
  }, browser);
  assert.equal(relogin.statusCode, 200);
  const repeatReview = await waitForHttp(baseB, parentAuthPath + '/review', 'POST', {
    submissionId: pendingId,
    decision: 'approved',
  }, browser);
  assert.equal(repeatReview.statusCode, 200);
  const afterRestartApiState = jsonBody<RewardPayload>(repeatReview);
  assert.equal(afterRestartApiState.children[0]?.approvedXp, 10);
  assert.equal(afterRestartApiState.rewardState.rewards.length, 1);
  const afterRestartDb = dbSnapshot(fixture.databaseFile);
  assert.deepEqual(afterRestartDb, beforeRestartDb);

  const stopB = await stopLauncher(processB);
  assert.deepEqual(stopB, { code: 0, signal: null });
  assert.match(processB.output.stdout, /stopped normally after SIGTERM/);
  await assertPortClosed(portB);

  const allOutput = processA.output.stdout + processA.output.stderr
    + processB.output.stdout + processB.output.stderr;
  const passwordHash = fixture.config.localParentCredentialConfig.passwordHash;
  assert.equal(allOutput.includes(syntheticPassword), false);
  assert.equal(allOutput.includes(passwordHash.salt), false);
  assert.equal(allOutput.includes(passwordHash.hash), false);
  assert.equal(allOutput.includes(parentSessionToken), false);
  assert.equal(allOutput.includes(parentCsrfProof), false);
  assert.equal(allOutput.includes('mission_parent_session='), false);
  assert.equal(allOutput.includes('mission_csrf='), false);
  assert.equal(allOutput.includes('x-csrf-token'), false);
  assert.equal(allOutput.includes('forged-reviewer'), false);
  assert.equal(allOutput.includes('Synthetic Child'), false);

  t.diagnostic(JSON.stringify({
    event: 'launcher-process-lifecycle',
    launch_argv: fullArgvA,
    lifecycle_log: allOutput,
    processes: [
      { pid: processA.pid, port: portA, signal_sent: 'SIGINT', exit_signal: stopA.signal, exit_code: stopA.code },
      { pid: processB.pid, port: portB, signal_sent: 'SIGTERM', exit_signal: stopB.signal, exit_code: stopB.code },
    ],
    page_status: page.statusCode,
    denied_review_status: deniedApproval.statusCode,
    demo_review_status: disabledDemoReview.statusCode,
    pending_status: pending.status,
    pending_xp: pendingPayload.children[0]?.approvedXp,
    parent_login_status: login.statusCode,
    approval_status: approval.statusCode,
    reviewer_id: approvedPayload.rewardState.submissions[0]?.reviewerId,
    stale_session_authenticated: jsonBody<RewardPayload>(staleSession).authenticated,
    re_login_status: relogin.statusCode,
    before_restart: beforeRestartDb,
    after_restart: afterRestartDb,
    xp_before_restart: beforeRestartApiState.children[0]?.approvedXp,
    xp_after_restart: afterRestartApiState.children[0]?.approvedXp,
    pet_before_restart: beforeRestartApiState.children[0]?.petProgress,
    pet_after_restart: reloadedPayload.children[0]?.petProgress,
    database_file: fixture.databaseFile,
    private_config_mode: '0600',
  }));
});

test('missing config or database arguments and plaintext-password option fail closed', async (t) => {
  const fixture = await makeFixture('missing-args-');
  const missingConfigPort = await freeLoopbackPort();
  const missingConfig = await assertRejectedBeforeListening(
    ['--database-file', fixture.databaseFile, '--port', String(missingConfigPort)],
    missingConfigPort,
    fixture.databaseFile,
    /Both --config-file and --database-file are required/,
  );
  const missingDatabasePort = await freeLoopbackPort();
  const missingDatabase = await assertRejectedBeforeListening(
    ['--config-file', fixture.configFile, '--port', String(missingDatabasePort)],
    missingDatabasePort,
    fixture.databaseFile,
    /Both --config-file and --database-file are required/,
  );
  const passwordOptionPort = await freeLoopbackPort();
  const passwordOptionDatabase = join(fixture.directory, 'password-option.sqlite');
  const passwordOption = await assertRejectedBeforeListening(
    ['--config-file', fixture.configFile, '--database-file', passwordOptionDatabase,
      '--port', String(passwordOptionPort), '--password'],
    passwordOptionPort,
    passwordOptionDatabase,
    /Unsupported launcher option/,
  );
  t.diagnostic(JSON.stringify({
    event: 'missing-required-options',
    missing_config: { exit_code: missingConfig.exit.code, port_closed: true, database_created: false },
    missing_database: { exit_code: missingDatabase.exit.code, port_closed: true, database_created: false },
    password_option: { exit_code: passwordOption.exit.code, port_closed: true, database_created: false },
  }));
});

test('missing config file fails before opening the port or creating SQLite', async (t) => {
  const fixture = await makeFixture('missing-file-');
  const missingConfig = join(fixture.directory, 'does-not-exist.json');
  const port = await freeLoopbackPort();
  const rejected = await assertRejectedBeforeListening(
    ['--config-file', missingConfig, '--database-file', fixture.databaseFile, '--port', String(port)],
    port,
    fixture.databaseFile,
    /Cannot read a private Mission Host config file/,
  );
  t.diagnostic(JSON.stringify({ event: 'missing-config-file', exit_code: rejected.exit.code, port_closed: true, database_created: false }));
});

test('invalid Host shape fails before opening the port or creating SQLite', async (t) => {
  const fixture = await makeFixture('invalid-host-shape-');
  await writePrivateConfig(fixture.configFile, { householdId: syntheticHouseholdId, children: [] });
  const port = await freeLoopbackPort();
  const rejected = await assertRejectedBeforeListening(
    [...startArguments(fixture.configFile, fixture.databaseFile).slice(0, 4), '--port', String(port)],
    port,
    fixture.databaseFile,
    /required trusted format/,
  );
  t.diagnostic(JSON.stringify({ event: 'invalid-host-shape', exit_code: rejected.exit.code, port_closed: true, database_created: false }));
});

test('invalid JSON fails before opening the port or creating SQLite', async (t) => {
  const fixture = await makeFixture('invalid-json-');
  await writeFile(fixture.configFile, '{"householdId":', { mode: 0o600 });
  await chmod(fixture.configFile, 0o600);
  const port = await freeLoopbackPort();
  const rejected = await assertRejectedBeforeListening(
    startArguments(fixture.configFile, fixture.databaseFile),
    port,
    fixture.databaseFile,
    /must be valid JSON/,
  );
  t.diagnostic(JSON.stringify({ event: 'invalid-json', exit_code: rejected.exit.code, port_closed: true, database_created: false }));
});

test('malformed scrypt credential record fails before opening the port or creating SQLite', async (t) => {
  const fixture = await makeFixture('invalid-credential-');
  const malformed = {
    ...fixture.config,
    localParentCredentialConfig: {
      ...fixture.config.localParentCredentialConfig,
      passwordHash: { algorithm: 'scrypt', version: 'scrypt-v1', parameters: {}, salt: 'bad', hash: 'bad' },
    },
  };
  await writePrivateConfig(fixture.configFile, malformed);
  const port = await freeLoopbackPort();
  const rejected = await assertRejectedBeforeListening(
    startArguments(fixture.configFile, fixture.databaseFile),
    port,
    fixture.databaseFile,
    /parent credential record is invalid/,
  );
  t.diagnostic(JSON.stringify({ event: 'invalid-credential', exit_code: rejected.exit.code, port_closed: true, database_created: false }));
});

test('overly broad config permissions fail before opening the port or creating SQLite', async (t) => {
  const fixture = await makeFixture('broad-mode-');
  await chmod(fixture.configFile, 0o644);
  assert.equal((await lstat(fixture.configFile)).mode & 0o077, 0o044);
  const port = await freeLoopbackPort();
  const rejected = await assertRejectedBeforeListening(
    startArguments(fixture.configFile, fixture.databaseFile),
    port,
    fixture.databaseFile,
    /Cannot read a private Mission Host config file/,
  );
  t.diagnostic(JSON.stringify({ event: 'broad-config-mode', exit_code: rejected.exit.code, mode: '0644', port_closed: true, database_created: false }));
});

test('config symlink fails before opening the port or creating SQLite', async (t) => {
  const fixture = await makeFixture('symlink-config-');
  const symlinkPath = join(fixture.directory, 'linked-host.json');
  await symlink(fixture.configFile, symlinkPath);
  const port = await freeLoopbackPort();
  const rejected = await assertRejectedBeforeListening(
    startArguments(symlinkPath, fixture.databaseFile),
    port,
    fixture.databaseFile,
    /Cannot read a private Mission Host config file/,
  );
  t.diagnostic(JSON.stringify({ event: 'config-symlink', exit_code: rejected.exit.code, port_closed: true, database_created: false }));
});

test('external host binding option is rejected before database creation', async (t) => {
  const fixture = await makeFixture('external-host-');
  const port = await freeLoopbackPort();
  const rejected = await assertRejectedBeforeListening(
    [...startArguments(fixture.configFile, fixture.databaseFile).slice(0, 4), '--host', '0.0.0.0', '--port', String(port)],
    port,
    fixture.databaseFile,
    /Unsupported launcher option/,
  );
  t.diagnostic(JSON.stringify({ event: 'external-host-option', exit_code: rejected.exit.code, port_closed: true, database_created: false }));
});
