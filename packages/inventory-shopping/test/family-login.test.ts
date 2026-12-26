import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FamilyLogin } from '../src/family-login.js';
import {
  addFamilyMember, createMemberPasswordHash, readFamilyMembers, updateFamilyMember, type FamilyMember,
} from '../src/family-members.js';
import { startInventoryShoppingServer, type InventoryShoppingServerOptions } from '../src/http-server.js';
import { parseLaunchOptions, phoneUrls } from '../src/launch-options.js';
import { lockoutControlFilePath } from '../src/lockout-control.js';
import { runMembersCli } from '../src/members-cli.js';
import { SqliteInventoryShoppingRepository } from '../src/repository.js';
import { createInventoryShoppingService } from '../src/service.js';
import { createProcessTerminal, type Terminal, type TerminalInput } from '../src/terminal.js';

// FP-I2: family sign-in. Every password, hash, and certificate here is
// generated for the run and lives in a temporary directory.

const PAGE = '/inventory-shopping';
const LOGIN = `${PAGE}/login`;
const LOGOUT = `${PAGE}/logout`;
const MINUTE = 60_000;
const SESSION_TTL_MS = 60 * MINUTE;

const newPassword = (): string => randomBytes(12).toString('base64url');

interface Reply {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

/** A browser-like client: keeps cookies, never follows redirects on its own. */
class Browser {
  readonly cookies = new Map<string, string>();
  readonly setCookies: string[] = [];
  csrfToken = '';

  constructor(readonly baseUrl: string, readonly ca?: Buffer) {}

  async send(
    path: string,
    form?: Record<string, string>,
    headers: Record<string, string> = {},
  ): Promise<Reply> {
    const target = new URL(path, this.baseUrl);
    const body = form === undefined ? undefined : new URLSearchParams(form).toString();
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const reply = await new Promise<Reply>((resolve, reject) => {
      const outgoing = (target.protocol === 'https:' ? https : http).request(target, {
        method: body === undefined ? 'GET' : 'POST',
        agent: false,
        ...(this.ca === undefined ? {} : { ca: this.ca }),
        headers: {
          ...(cookie === '' ? {} : { cookie }),
          ...(body === undefined ? {} : {
            'content-type': 'application/x-www-form-urlencoded', origin: target.origin, 'sec-fetch-site': 'same-origin',
          }),
          ...headers,
        },
      }, incoming => {
        const chunks: Buffer[] = [];
        incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
        incoming.once('end', () => resolve({
          status: incoming.statusCode ?? 0, headers: incoming.headers, body: Buffer.concat(chunks).toString('utf8'),
        }));
      });
      outgoing.once('error', reject);
      outgoing.end(body);
    });
    for (const line of reply.headers['set-cookie'] ?? []) {
      this.setCookies.push(line);
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (/; Max-Age=0(;|$)/.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    this.csrfToken = /name="csrfToken" value="([^"]+)"/.exec(reply.body)?.[1] ?? this.csrfToken;
    return reply;
  }

  async signIn(memberId: string, password: string): Promise<Reply> {
    await this.send(LOGIN);
    return this.send(LOGIN, { memberId, password, csrfToken: this.csrfToken });
  }

  write(path: string, form: Record<string, string>, headers: Record<string, string> = {}): Promise<Reply> {
    return this.send(path, { csrfToken: this.csrfToken, ...form }, headers);
  }
}

const MEMBERS = [
  { memberId: 'mom', displayName: '媽媽 <b>', householdId: 'home-a', role: 'editor', active: true },
  { memberId: 'kid', displayName: '小孩', householdId: 'home-a', role: 'viewer', active: true },
  { memberId: 'neighbor', displayName: '鄰居', householdId: 'home-b', role: 'editor', active: true },
  { memberId: 'former', displayName: '停用的人', householdId: 'home-a', role: 'editor', active: false },
] as const satisfies ReadonlyArray<Omit<FamilyMember, 'passwordHash'>>;

type MemberId = typeof MEMBERS[number]['memberId'];

const createMembers = async (directory: string) => {
  const membersFilePath = join(directory, 'members.json');
  const passwords = {} as Record<MemberId, string>;
  for (const member of MEMBERS) {
    passwords[member.memberId] = newPassword();
    addFamilyMember(membersFilePath, {
      ...member, passwordHash: await createMemberPasswordHash(passwords[member.memberId]),
    });
  }
  return { membersFilePath, passwords };
};

const temporaryDirectory = (t: TestContext): string => {
  const directory = mkdtempSync(join(tmpdir(), 'family-login-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};

const startFamily = async (t: TestContext, options: Partial<InventoryShoppingServerOptions> = {}) => {
  const directory = temporaryDirectory(t);
  const { membersFilePath, passwords } = await createMembers(directory);
  const auditLogFilePath = join(directory, 'logs', 'audit.jsonl');
  const repository = new SqliteInventoryShoppingRepository(':memory:');
  const service = createInventoryShoppingService({ repository });
  const items = Object.fromEntries(['home-a', 'home-b'].map(householdId => [householdId, {
    rice: service.createInventoryItem({
      householdId, name: `Rice ${householdId}`, unit: 'bags', onHand: 5, lowStockAt: 1, restockTo: 6,
    }).itemId,
    soap: service.createManualShoppingItem({ householdId, name: `Soap ${householdId}`, unit: 'bars', quantity: 1 }).itemId,
  }])) as Record<'home-a' | 'home-b', { rice: string; soap: string }>;
  const clock = { time: Date.UTC(2026, 11, 26), now(): number { return this.time; } };
  const app = await startInventoryShoppingServer({
    port: 0,
    repository,
    clock,
    familyLogin: { membersFilePath, auditLogFilePath, sessionTtlMs: SESSION_TTL_MS },
    ...options,
  });
  t.after(() => app.close());
  return {
    app,
    directory,
    membersFilePath,
    passwords,
    items,
    clock,
    auditLogFilePath,
    browser: () => new Browser(app.baseUrl),
    audit: () => readFileSync(auditLogFilePath, 'utf8').trim().split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as Record<string, unknown>),
    snapshot: () => JSON.stringify(repository.transaction(tx => ['home-a', 'home-b'].map(householdId => [
      tx.listInventoryItems(householdId), tx.listShoppingItems(householdId),
    ]))),
  };
};

type Family = Awaited<ReturnType<typeof startFamily>>;

const SOAP = { name: 'Towels', unit: 'rolls', quantity: '1' };

const withoutToken = (body: string): string => body.replace(/name="csrfToken" value="[^"]+"/, '');

test('sign-in: the right password works and every wrong combination gets the same answer', async t => {
  const family = await startFamily(t);
  const { passwords } = family;
  const accented = `${newPassword()}-ä長`;
  updateFamilyMember(family.membersFilePath, 'neighbor', {
    passwordHash: await createMemberPasswordHash(accented.normalize('NFC')),
  });
  const accepted: Array<[string, string, string]> = [
    ['exact', 'mom', passwords.mom],
    ['phone keyboard capitalised the account', ' Mom ', passwords.mom],
    ['viewer', 'kid', passwords.kid],
    ['password typed in another Unicode form', 'neighbor', accented.normalize('NFD')],
  ];
  for (const [name, memberId, password] of accepted) {
    const browser = family.browser();
    const reply = await browser.signIn(memberId, password);
    assert.equal(reply.status, 303, name);
    assert.equal(reply.headers.location, PAGE, name);
    const session = browser.setCookies.find(line => line.startsWith('inventory_shopping_session='));
    assert.match(session ?? '', /^inventory_shopping_session=[\w-]{43}; Path=\/inventory-shopping; Max-Age=3600; HttpOnly; SameSite=Strict$/, name);
    assert.equal((await browser.send(PAGE)).status, 200, name);
  }

  const refused: Array<[string, string, string]> = [
    ['wrong password', 'mom', newPassword()],
    ['unknown account', 'nobody', newPassword()],
    ['disabled member with the right password', 'former', passwords.former],
    ['disabled member with a wrong password', 'former', newPassword()],
    ["another member's password", 'mom', passwords.kid],
    ['empty password', 'mom', ''],
    ['empty account', '', passwords.mom],
    ['oversized password', 'mom', 'x'.repeat(2_000)],
    ['prototype name as account', '__proto__', passwords.mom],
  ];
  const answers = new Set<string>();
  for (const [name, memberId, password] of refused) {
    const browser = family.browser();
    const reply = await browser.signIn(memberId, password);
    assert.equal(reply.status, 401, name);
    assert.equal(browser.cookies.has('inventory_shopping_session'), false, name);
    assert.equal((await browser.send(PAGE)).headers.location, LOGIN, name);
    answers.add(withoutToken(reply.body));
  }
  assert.equal(answers.size, 1, 'the page must not reveal which part was wrong');
  assert.match([...answers][0]!, /帳號或密碼不正確/);
});

test('a session stops working the moment its reason to exist is gone, without a restart', async t => {
  const cases: Array<[string, (family: Family, browser: Browser) => unknown]> = [
    ['expired', family => { family.clock.time += SESSION_TTL_MS; }],
    ['signed out, old cookie replayed', async (_family, browser) => {
      const cookies = new Map(browser.cookies);
      assert.equal((await browser.write(LOGOUT, {})).headers.location, `${LOGIN}?signed-out=1`);
      assert.equal(browser.cookies.has('inventory_shopping_session'), false);
      for (const [name, value] of cookies) browser.cookies.set(name, value);
    }],
    ['signed in again on the same device, old cookie replayed', async (family, browser) => {
      const cookies = new Map(browser.cookies);
      const again = new Browser(browser.baseUrl);
      again.cookies.set('inventory_shopping_session', cookies.get('inventory_shopping_session')!);
      family.clock.time += 1;
      const page = await again.send(LOGIN);
      assert.equal(page.headers.location, PAGE, 'already signed in');
      const other = new Browser(browser.baseUrl);
      await other.send(LOGIN);
      other.cookies.set('inventory_shopping_session', cookies.get('inventory_shopping_session')!);
      assert.equal((await other.send(LOGIN, {
        memberId: 'mom', password: family.passwords.mom, csrfToken: other.csrfToken,
      })).status, 303);
    }],
    ['password reset', async family => updateFamilyMember(family.membersFilePath, 'mom', {
      passwordHash: await createMemberPasswordHash(newPassword()),
    })],
    ['reset to the same password', async family => updateFamilyMember(family.membersFilePath, 'mom', {
      passwordHash: await createMemberPasswordHash(family.passwords.mom),
    })],
    ['disabled', family => updateFamilyMember(family.membersFilePath, 'mom', { active: false })],
    ['disabled, then enabled with a new password', async family => {
      updateFamilyMember(family.membersFilePath, 'mom', { active: false });
      updateFamilyMember(family.membersFilePath, 'mom', {
        active: true, passwordHash: await createMemberPasswordHash(newPassword()),
      });
    }],
    ['members file deleted', family => unlinkSync(family.membersFilePath)],
    ['members file made readable by others', family => chmodSync(family.membersFilePath, 0o644)],
    ['members file corrupted', family => writeFileSync(family.membersFilePath, '{')],
    ['forged cookie', (_family, browser) => {
      browser.cookies.set('inventory_shopping_session', randomBytes(32).toString('base64url'));
    }],
    ['malformed cookie', (_family, browser) => { browser.cookies.set('inventory_shopping_session', 'mom'); }],
    ['second session cookie planted beside the real one', (_family, browser) => {
      browser.cookies.set('inventory_shopping_session',
        `${browser.cookies.get('inventory_shopping_session')}; inventory_shopping_session=${randomBytes(32).toString('base64url')}`);
    }],
  ];
  for (const [name, invalidate] of cases) {
    await t.test(name, async t => {
      const family = await startFamily(t);
      const browser = family.browser();
      await browser.signIn('mom', family.passwords.mom);
      assert.equal((await browser.send(PAGE)).status, 200);
      const before = family.snapshot();
      await invalidate(family, browser);
      const cookies = new Map(browser.cookies);

      const write = await browser.write(`${PAGE}/items`, SOAP);
      assert.equal(write.status, 401);
      assert.equal(family.snapshot(), before);
      assert.deepEqual(
        family.audit().at(-1),
        {
          at: new Date(family.clock.time).toISOString(),
          subjectId: null, householdId: null, role: null,
          action: 'shopping.create', outcome: 'denied', reason: 'no_session', address: '127.0.0.1',
        },
      );

      for (const [cookie, value] of cookies) browser.cookies.set(cookie, value);
      const read = await browser.send(PAGE);
      assert.equal(read.status, 303);
      assert.equal(read.headers.location, LOGIN);
      assert.doesNotMatch(read.body, /Rice/);
    });
  }
});

test('changing a role takes effect on the next request', async t => {
  const family = await startFamily(t);
  const browser = family.browser();
  await browser.signIn('mom', family.passwords.mom);
  await browser.send(PAGE);
  const stored = readFileSync(family.membersFilePath, 'utf8');
  writeFileSync(family.membersFilePath, stored.replace('"role": "editor"', '"role": "viewer"'));
  assert.equal((await browser.write(`${PAGE}/items`, SOAP)).status, 403);
});

test('too many failures lock the account for 15 minutes, whether or not it exists', async t => {
  for (const memberId of ['mom', 'nobody', 'former'] as const) {
    await t.test(memberId, async t => {
      const family = await startFamily(t);
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 5; attempt += 1) {
        statuses.push((await family.browser().signIn(memberId, newPassword())).status);
      }
      assert.deepEqual(statuses, [401, 401, 401, 401, 429]);
      const locked = await family.browser().signIn(memberId, family.passwords.mom);
      assert.equal(locked.status, 429, 'the right password is refused during the lockout');
      assert.match(locked.body, /登入失敗太多次，請 15 分鐘後再試。/);
      assert.equal((await family.browser().signIn('kid', family.passwords.kid)).status, 303, 'others can still sign in');

      family.clock.time += 15 * MINUTE;
      assert.equal((await family.browser().signIn(memberId, family.passwords.mom)).status, memberId === 'mom' ? 303 : 401);
    });
  }
});

test('attempt limits also hold for parallel guesses and for one device trying many accounts', async t => {
  const { membersFilePath, passwords } = await createMembers(temporaryDirectory(t));
  const parallel = new FamilyLogin({ membersFilePath }, () => 0);
  const guesses = await Promise.all(Array.from({ length: 10 }, (_, index) =>
    parallel.login('mom', index === 9 ? passwords.mom : newPassword(), `device-${index}`)));
  assert.deepEqual(
    guesses.map(guess => guess.ok ? 'ok' : guess.reason),
    [...Array<string>(4).fill('invalid_credentials'), ...Array<string>(6).fill('rate_limited')],
  );

  const spraying = new FamilyLogin({ membersFilePath }, () => 0);
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const result = await spraying.login(`guess-${attempt}`, newPassword(), 'device');
    assert.equal(!result.ok && result.reason, attempt < 20 ? 'invalid_credentials' : 'rate_limited');
  }
  assert.equal((await spraying.login('mom', passwords.mom, 'device')).ok, false);
  assert.equal((await spraying.login('mom', passwords.mom, 'another-device')).ok, true);

  // Signing in to one's own account must not reset the count for someone else's.
  const insider = new FamilyLogin({ membersFilePath }, () => 0);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await insider.login('mom', newPassword(), 'kid-phone');
    assert.equal((await insider.login('kid', passwords.kid, 'kid-phone')).ok, true);
  }
  assert.equal((await insider.login('mom', passwords.mom, 'kid-phone')).ok, false);
});

test('writes: viewer, other household, and forged forms are refused, unchanged, and logged', async t => {
  const family = await startFamily(t);
  const signedIn = async (memberId: MemberId): Promise<Browser> => {
    const browser = family.browser();
    assert.equal((await browser.signIn(memberId, family.passwords[memberId])).status, 303);
    await browser.send(PAGE);
    return browser;
  };
  const [mom, kid, neighbor] = [await signedIn('mom'), await signedIn('kid'), await signedIn('neighbor')];
  const before = family.snapshot();
  const home = family.items['home-a'];
  const inventoryForm = { name: 'X', unit: 'x', onHand: '1', lowStockAt: '1', restockTo: '3' };
  const viewerRoutes: Array<[string, Record<string, string>, string]> = [
    ['/inventory', inventoryForm, 'inventory.create'],
    [`/inventory/${home.rice}`, inventoryForm, 'inventory.update'],
    [`/inventory/${home.rice}/consume`, { quantity: '1' }, 'inventory.consume'],
    ['/items', SOAP, 'shopping.create'],
    ['/items/from-inventory', { inventoryItemId: home.rice, quantity: '1' }, 'shopping.select'],
    [`/items/${home.soap}`, SOAP, 'shopping.update'],
    [`/items/${home.soap}/purchase`, {}, 'shopping.purchase'],
    [`/items/${home.soap}/remove`, {}, 'shopping.remove'],
  ];
  const cases: Array<[string, MemberId, string, string, () => Promise<Reply>]> = [
    ...viewerRoutes.map(([route, form, action]): [string, MemberId, string, string, () => Promise<Reply>] =>
      [`viewer ${route}`, 'kid', action, 'insufficient_role', () => kid.write(`${PAGE}${route}`, form)]),
    ['household in the form', 'neighbor', 'shopping.create', 'cross_household',
      () => neighbor.write(`${PAGE}/items`, { ...SOAP, householdId: 'home-a' })],
    ['household in the address', 'neighbor', 'workspace.read', 'cross_household',
      () => neighbor.send(`${PAGE}?household=home-a`)],
    ['no CSRF field', 'mom', 'shopping.create', 'csrf', () => mom.send(`${PAGE}/items`, SOAP)],
    ['no CSRF cookie', 'mom', 'shopping.create', 'csrf', () => {
      const copy = family.browser();
      copy.cookies.set('inventory_shopping_session', mom.cookies.get('inventory_shopping_session')!);
      return copy.write(`${PAGE}/items`, { ...SOAP, csrfToken: mom.csrfToken });
    }],
    ["another member's CSRF token", 'mom', 'shopping.create', 'csrf', () => {
      const copy = family.browser();
      copy.cookies.set('inventory_shopping_session', mom.cookies.get('inventory_shopping_session')!);
      copy.cookies.set('inventory_shopping_csrf', kid.csrfToken);
      return copy.write(`${PAGE}/items`, { ...SOAP, csrfToken: kid.csrfToken });
    }],
    ['form on another site', 'mom', 'shopping.create', 'csrf',
      () => mom.write(`${PAGE}/items`, SOAP, { 'sec-fetch-site': 'cross-site' })],
    ['form on another origin', 'mom', 'shopping.create', 'csrf',
      () => mom.write(`${PAGE}/items`, SOAP, { origin: 'http://attacker.invalid' })],
    ['sign-out without CSRF field', 'mom', 'session.logout', 'csrf', () => mom.send(LOGOUT, {})],
  ];
  for (const [name, memberId, action, reason, run] of cases) {
    const reply = await run();
    assert.equal(reply.status, 403, name);
    assert.doesNotMatch(reply.body, /Rice home-a|Soap home-a/, name);
    assert.equal(family.snapshot(), before, name);
    const { subjectId, action: loggedAction, outcome, reason: loggedReason } = family.audit().at(-1)!;
    assert.deepEqual([subjectId, loggedAction, outcome, loggedReason], [memberId, action, 'denied', reason], name);
  }

  // Asking for another household's item by id is a 404, not a leak.
  const foreign = await neighbor.write(`${PAGE}/inventory/${home.rice}/consume`, { quantity: '1' });
  assert.equal(foreign.status, 404);
  assert.equal(family.snapshot(), before);

  assert.equal((await mom.write(`${PAGE}/inventory/${home.rice}/consume`, { quantity: '1' })).status, 303);
  assert.notEqual(family.snapshot(), before);
  const { subjectId, householdId, action, outcome, itemId } = family.audit().at(-1)!;
  assert.deepEqual([subjectId, householdId, action, outcome, itemId],
    ['mom', 'home-a', 'inventory.consume', 'allowed', home.rice]);
});

test('sign-in form needs its own CSRF token and origin, and a token works once', async t => {
  const family = await startFamily(t);
  const credentials = { memberId: 'mom', password: family.passwords.mom };
  const cases: Array<[string, (browser: Browser) => Promise<Reply>]> = [
    ['no token', browser => browser.send(LOGIN, credentials)],
    ['token without cookie', browser => {
      browser.cookies.clear();
      return browser.write(LOGIN, credentials);
    }],
    ['invented token in both places', browser => {
      const token = randomBytes(32).toString('base64url');
      browser.cookies.set('inventory_shopping_login_csrf', token);
      return browser.write(LOGIN, { ...credentials, csrfToken: token });
    }],
    ['expired token', browser => {
      family.clock.time += 5 * MINUTE;
      return browser.write(LOGIN, credentials);
    }],
    ['used token', async browser => {
      const { csrfToken } = browser;
      await browser.write(LOGIN, { memberId: 'mom', password: newPassword() });
      browser.cookies.set('inventory_shopping_login_csrf', csrfToken);
      return browser.write(LOGIN, { ...credentials, csrfToken });
    }],
    ['another origin', browser => browser.write(LOGIN, credentials, { origin: 'http://attacker.invalid' })],
    ['origin hidden by the sender', browser => browser.write(LOGIN, credentials, { origin: 'null' })],
  ];
  for (const [name, run] of cases) {
    const browser = family.browser();
    await browser.send(LOGIN);
    const reply = await run(browser);
    assert.equal(reply.status, 403, name);
    assert.equal(browser.cookies.has('inventory_shopping_session'), false, name);
    assert.match(reply.body, /data-testid="login-form"/, `${name}: a fresh form is offered`);
    assert.equal((await browser.write(LOGIN, credentials)).status, 303, `${name}: the fresh form works`);
  }
});

test('pages: who is signed in is shown, and a viewer gets no control that changes data', async t => {
  const family = await startFamily(t);
  const pages: Record<string, string> = {};
  for (const memberId of ['mom', 'kid'] as const) {
    const browser = family.browser();
    const login = await browser.send(LOGIN);
    assert.match(login.body, /<html lang="zh-Hant">/);
    assert.equal(login.headers['referrer-policy'], 'same-origin', 'no-referrer makes browsers send Origin: null');
    await browser.signIn(memberId, family.passwords[memberId]);
    pages[memberId] = (await browser.send(`${PAGE}?edit=${family.items['home-a'].soap}`)).body;
  }
  const postTargets = (page: string): string[] =>
    [...page.matchAll(/<form method="post" action="([^"?]+)/g)].map(match => match[1]!);

  assert.match(pages.mom!, /data-testid="signed-in-name">媽媽 &lt;b&gt;<\/strong><\/span>/);
  assert.match(pages.mom!, /data-testid="consume-one"/);
  assert.ok(postTargets(pages.mom!).length > 5);

  assert.match(pages.kid!, /data-testid="signed-in-name">小孩<\/strong>（只能查看）/);
  assert.match(pages.kid!, /Rice home-a/);
  assert.match(pages.kid!, /Soap home-a/);
  assert.deepEqual(postTargets(pages.kid!), [LOGOUT]);
  assert.doesNotMatch(pages.kid!, /編輯庫存|新增庫存品項|買到了|>移除<|>編輯<|用掉/);
});

test('audit file: private, one line per event, never a password, cookie, or CSRF token', async t => {
  const family = await startFamily(t);
  const { passwords } = family;
  const secrets = new Set<string>(Object.values(passwords));
  const wrong = newPassword();
  secrets.add(wrong);
  const browser = family.browser();
  const remember = (): void => {
    for (const value of browser.cookies.values()) secrets.add(value);
    secrets.add(browser.csrfToken);
  };
  await browser.signIn('mom', wrong);
  remember();
  // A password typed into the account box is the classic way secrets reach a log.
  await browser.signIn(passwords.mom, wrong);
  remember();
  await browser.signIn('mom', passwords.mom);
  await browser.send(PAGE);
  remember();
  await browser.write(`${PAGE}/items`, SOAP);
  await browser.send(`${PAGE}/items`, SOAP);
  await browser.write(LOGOUT, {});
  remember();

  const text = readFileSync(family.auditLogFilePath, 'utf8');
  for (const secret of secrets) assert.equal(text.includes(secret), false, 'a secret reached the audit file');
  assert.doesNotMatch(text, /password|cookie|scrypt/i);
  assert.equal(statSync(family.auditLogFilePath).mode & 0o777, 0o600);
  assert.deepEqual(
    family.audit().map(({ at, subjectId, action, outcome, reason }) => [at, subjectId, action, outcome, reason]),
    [
      ['mom', 'session.login', 'denied', 'invalid_credentials'],
      [null, 'session.login', 'denied', 'invalid_credentials'],
      ['mom', 'session.login', 'allowed', undefined],
      ['mom', 'shopping.create', 'allowed', undefined],
      ['mom', 'shopping.create', 'denied', 'csrf'],
      ['mom', 'session.logout', 'allowed', undefined],
    ].map(expected => [new Date(family.clock.time).toISOString(), ...expected]),
  );
});

/** Self-signed certificate for this run only; a config file keeps LibreSSL (macOS) working too. */
const createCertificate = (directory: string, name: string) => {
  const config = join(directory, `${name}.cnf`);
  const files = { certFilePath: join(directory, `${name}.pem`), keyFilePath: join(directory, `${name}-key.pem`) };
  writeFileSync(config, [
    '[req]', 'distinguished_name=dn', 'x509_extensions=ext', 'prompt=no',
    '[dn]', 'CN=family-login-test',
    '[ext]', 'subjectAltName=IP:127.0.0.1',
  ].join('\n'));
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-config', config,
    '-keyout', files.keyFilePath, '-out', files.certFilePath,
  ], { stdio: 'ignore' });
  chmodSync(files.keyFilePath, 0o600);
  return files;
};

test('0.0.0.0 with members and a certificate: starts, signs in over HTTPS, and marks cookies Secure', async t => {
  const tls = createCertificate(temporaryDirectory(t), 'lan');
  const family = await startFamily(t, { host: '0.0.0.0', tls });
  const { port } = new URL(family.app.baseUrl);
  assert.equal(family.app.baseUrl, `https://0.0.0.0:${port}`);
  assert.ok(phoneUrls(family.app.server).every(url => /^https:\/\/\d+(\.\d+){3}:\d+$/.test(url) && url.endsWith(`:${port}`)));

  const browser = new Browser(`https://127.0.0.1:${port}`, readFileSync(tls.certFilePath));
  assert.equal((await browser.signIn('mom', family.passwords.mom)).status, 303);
  assert.equal((await browser.send(PAGE)).status, 200);
  assert.equal((await browser.write(`${PAGE}/items`, SOAP)).status, 303, 'an https:// origin is this server');
  await browser.send(PAGE);
  assert.equal((await browser.write(`${PAGE}/items`, SOAP, { origin: `http://127.0.0.1:${port}` })).status, 403);
  await browser.write(LOGOUT, {});
  assert.ok(browser.setCookies.length >= 6);
  for (const line of browser.setCookies) assert.match(line, /; HttpOnly; SameSite=Strict; Secure$/);

  await assert.rejects(new Browser(`http://127.0.0.1:${port}`).send(LOGIN), 'plain HTTP is not served');
});

test('start-up refuses an unusable members file or certificate and says what to fix', async t => {
  const directory = temporaryDirectory(t);
  const good = await createMembers(directory);
  const valid = readFileSync(good.membersFilePath, 'utf8');
  const [first, second] = [createCertificate(directory, 'first'), createCertificate(directory, 'second')];
  const document = JSON.parse(valid) as { members: Array<Record<string, unknown>> };
  const withMembers = (members: unknown): string => JSON.stringify({ ...document, members });
  const looseKey = join(directory, 'loose-key.pem');
  writeFileSync(looseKey, readFileSync(first.keyFilePath), { mode: 0o644 });
  chmodSync(looseKey, 0o644);

  const file = (name: string, text: string, mode = 0o600): string => {
    const path = join(directory, `${name}.json`);
    writeFileSync(path, text, { mode });
    chmodSync(path, mode);
    return path;
  };
  const link = join(directory, 'link.json');
  symlinkSync(good.membersFilePath, link);
  const cases: Array<[string, { members?: string; tls?: InventoryShoppingServerOptions['tls'] }, RegExp]> = [
    ['group can read', { members: file('group', valid, 0o640) }, /0640，必須是 0600/],
    ['everyone can read', { members: file('world', valid, 0o644) }, /0644，必須是 0600/],
    ['owner can execute', { members: file('exec', valid, 0o700) }, /0700，必須是 0600/],
    ['read-only', { members: file('readonly', valid, 0o400) }, /0400，必須是 0600/],
    ['symbolic link', { members: link }, /不可以是符號連結/],
    ['directory', { members: directory }, /不是一般檔案/],
    ['missing', { members: join(directory, 'absent.json') }, /找不到成員設定檔/],
    ['not JSON', { members: file('text', 'hello') }, /不是有效的 JSON/],
    ['no members', { members: file('empty', withMembers([])) }, /沒有啟用中的成員/],
    ['only disabled members', {
      members: file('disabled', withMembers(document.members.map(member => ({ ...member, active: false })))),
    }, /沒有啟用中的成員/],
    ['same account twice', { members: file('twice', withMembers([document.members[0], document.members[0]])) }, /格式不正確/],
    ['unknown role', { members: file('role', withMembers([{ ...document.members[0], role: 'admin' }])) }, /格式不正確/],
    ['plaintext password field', {
      members: file('plain', withMembers([{ ...document.members[0], password: newPassword() }])),
    }, /格式不正確/],
    ['weakened hash', {
      members: file('weak', valid.replaceAll('"N": 16384', '"N": 2')),
    }, /格式不正確/],
    ['unknown version', { members: file('version', valid.replace('"version": 1', '"version": 2')) }, /格式不正確/],
    ['certificate and key from different pairs', { tls: { ...first, keyFilePath: second.keyFilePath } }, /不是同一組/],
    ['key readable by others', { tls: { ...first, keyFilePath: looseKey } }, /chmod 600/],
    ['missing certificate', { tls: { ...first, certFilePath: join(directory, 'none.pem') } }, /無法讀取 TLS 憑證/],
    ['not a certificate', { tls: { ...first, certFilePath: good.membersFilePath } }, /不是有效的 PEM 檔/],
  ];
  for (const [name, { members, tls }, message] of cases) {
    await assert.rejects(startInventoryShoppingServer({
      host: '0.0.0.0',
      port: 0,
      repository: new SqliteInventoryShoppingRepository(':memory:'),
      familyLogin: { membersFilePath: members ?? good.membersFilePath, auditLogFilePath: join(directory, 'audit.jsonl') },
      tls: tls ?? first,
    }), (error: Error) => {
      assert.match(error.message, message, name);
      assert.doesNotMatch(error.message, /scrypt|PRIVATE KEY/, name);
      return true;
    }, name);
  }
});

const lockOut = async (family: Family, memberId: string): Promise<void> => {
  for (let attempt = 0; attempt < 5; attempt += 1) await family.browser().signIn(memberId, newPassword());
  assert.equal((await family.browser().signIn(memberId, newPassword())).status, 429, `${memberId} is locked out`);
};

const unlockPath = (memberId: string): string => `${PAGE}/members/${memberId}/unlock`;

const signedInAs = async (family: Family, memberId: MemberId): Promise<Browser> => {
  const browser = family.browser();
  assert.equal((await browser.signIn(memberId, family.passwords[memberId])).status, 303, memberId);
  await browser.send(PAGE);
  return browser;
};

const lockedOnPage = (page: Reply): string[][] =>
  [...page.body.matchAll(/data-testid="locked-member" data-member-id="([^"]+)"[\s\S]*?data-testid="locked-remaining">([^<]+)</g)]
    .map(match => [match[1]!, match[2]!]);

test('unlocking on the page: an editor sees who is locked and for how long, and only that member gets back in', async t => {
  const family = await startFamily(t);
  const { mom, kid, neighbor } = {
    mom: await signedInAs(family, 'mom'), kid: await signedInAs(family, 'kid'), neighbor: await signedInAs(family, 'neighbor'),
  };
  assert.doesNotMatch((await mom.send(PAGE)).body, /data-testid="locked-members"/, 'nothing to show, nothing shown');
  await lockOut(family, 'mom');
  await lockOut(family, 'kid');
  await lockOut(family, 'neighbor');
  family.clock.time += 5 * MINUTE + 1;

  assert.deepEqual(lockedOnPage(await mom.send(PAGE)), [['mom', '還要等 10 分鐘'], ['kid', '還要等 10 分鐘']]);
  assert.deepEqual(lockedOnPage(await neighbor.send(PAGE)), [['neighbor', '還要等 10 分鐘']], 'own household only');
  assert.doesNotMatch((await kid.send(PAGE)).body, /被鎖住|解除鎖定/, 'a viewer is not told');

  await mom.send(`${PAGE}?location=x`);
  const reply = await mom.write(`${unlockPath('kid')}?location=x`, {});
  assert.equal(reply.status, 303);
  assert.equal(reply.headers.location, `${PAGE}?location=x&notice=member-unlocked`);
  assert.match((await mom.send(reply.headers.location!)).body, /已解除鎖定/);
  assert.deepEqual(family.audit().at(-1), {
    at: new Date(family.clock.time).toISOString(),
    subjectId: 'mom', householdId: 'home-a', role: 'editor', action: 'member.unlock', outcome: 'allowed', targetMemberId: 'kid',
  });

  assert.equal((await family.browser().signIn('kid', family.passwords.kid)).status, 303, 'at once');
  assert.equal((await family.browser().signIn('mom', family.passwords.mom)).status, 429, 'same household, still locked');
  assert.equal((await family.browser().signIn('neighbor', family.passwords.neighbor)).status, 429, 'other household, still locked');
  assert.deepEqual(lockedOnPage(await mom.send(PAGE)), [['mom', '還要等 10 分鐘']]);

  family.clock.time += 10 * MINUTE;
  assert.deepEqual(lockedOnPage(await mom.send(PAGE)), [], 'gone when the time is up');
});

test('unlocking is refused to everyone else, changes nothing, and is logged', async t => {
  const family = await startFamily(t);
  const { mom, kid, neighbor } = {
    mom: await signedInAs(family, 'mom'), kid: await signedInAs(family, 'kid'), neighbor: await signedInAs(family, 'neighbor'),
  };
  await lockOut(family, 'kid');
  const path = unlockPath('kid');
  const answers: Record<string, string> = {};
  type Case = [name: string, status: number, run: () => Promise<Reply>, subjectId: string | null, reason: string, target?: string];
  const cases: Case[] = [
    ['viewer', 403, () => kid.write(path, {}), 'kid', 'insufficient_role'],
    ['other household', 404, () => neighbor.write(path, {}), 'neighbor', 'cross_household', 'kid'],
    ['account that does not exist', 404, () => neighbor.write(unlockPath('nobody'), {}), 'neighbor', 'not_found'],
    ['other household named in the form', 403, () => neighbor.write(path, { householdId: 'home-a' }), 'neighbor', 'cross_household'],
    ['no CSRF field', 403, () => mom.send(path, {}), 'mom', 'csrf'],
    ["another member's CSRF token", 403, () => mom.send(path, { csrfToken: neighbor.csrfToken }), 'mom', 'csrf'],
    ['form on another site', 403, () => mom.write(path, {}, { 'sec-fetch-site': 'cross-site' }), 'mom', 'csrf'],
    ['form on another origin', 403, () => mom.write(path, {}, { origin: 'http://attacker.invalid' }), 'mom', 'csrf'],
    ['not signed in, locked account', 401, () => family.browser().write(path, {}), null, 'no_session'],
    ['not signed in, no such account', 401, () => family.browser().write(unlockPath('nobody'), {}), null, 'no_session'],
    ['disabled member', 404, () => mom.write(unlockPath('former'), {}), 'mom', 'not_found'],
    ['member who is not locked', 409, () => mom.write(unlockPath('mom'), {}), 'mom', 'not_locked', 'mom'],
  ];
  for (const [name, status, run, subjectId, reason, target] of cases) {
    const reply = await run();
    assert.equal(reply.status, status, name);
    answers[name] = reply.body;
    const logged = family.audit().at(-1)!;
    assert.deepEqual(
      [logged.subjectId, logged.action, logged.outcome, logged.reason, logged.targetMemberId],
      [subjectId, 'member.unlock', 'denied', reason, target], name,
    );
    assert.deepEqual(lockedOnPage(await mom.send(PAGE)).map(([memberId]) => memberId), ['kid'], name);
  }
  assert.equal(answers['other household'], answers['account that does not exist'], 'no hint that the account exists');
  assert.equal(answers['not signed in, locked account'], answers['not signed in, no such account']);
  assert.equal((await mom.send(path)).status, 404, 'a link cannot unlock');
  assert.equal((await family.browser().signIn('kid', family.passwords.kid)).status, 429);
  assert.equal((await mom.write(path, {})).status, 303, 'the lockout was real');

  // Someone who is not signed in learns nothing from the sign-in page either.
  await lockOut(family, 'nobody');
  const pages = [];
  for (const memberId of ['mom', 'nobody']) {
    for (let attempt = 0; attempt < 4; attempt += 1) await family.browser().signIn(memberId, newPassword());
    pages.push(withoutToken((await family.browser().signIn(memberId, newPassword())).body));
  }
  assert.match(pages[0]!, /登入失敗太多次/);
  assert.equal(pages[0], pages[1]);
});

test('unlocking does not loosen the limits: a guess in flight still counts and the device limit stays', async t => {
  const { membersFilePath, passwords } = await createMembers(temporaryDirectory(t));
  const login = new FamilyLogin({ membersFilePath }, () => 0);
  const outcomes: string[] = [];
  for (let round = 0; round < 5; round += 1) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const result = await login.login('mom', newPassword(), 'device');
      outcomes.push(result.ok ? 'ok' : result.reason);
    }
    await login.unlock('mom', 'home-a');
  }
  const round = [...Array<string>(4).fill('invalid_credentials'), 'rate_limited'];
  assert.deepEqual(outcomes, [...round, ...round, ...round, ...round, ...Array<string>(5).fill('rate_limited')]);
  assert.equal((await login.login('mom', passwords.mom, 'device')).ok, false, 'twenty failures block the device');
  assert.equal((await login.login('mom', passwords.mom, 'another-device')).ok, true);

  const racing = new FamilyLogin({ membersFilePath }, () => 0);
  const guesses = Array.from({ length: 5 }, () => racing.login('mom', newPassword(), 'device'));
  const unlocked = racing.unlock('mom', 'home-a');
  const after = Array.from({ length: 5 }, () => racing.login('mom', newPassword(), 'device'));
  await Promise.all(guesses);
  assert.equal((await unlocked).ok, true);
  assert.deepEqual((await Promise.all(after)).map(result => !result.ok && result.reason), round);
});

test('members command: shows and ends lockouts in the running server, and only there', async t => {
  const family = await startFamily(t);
  const controlFilePath = lockoutControlFilePath(family.membersFilePath);
  const run = async (args: string[], expected: number): Promise<string> => {
    const { terminal, shown } = scriptedTerminal([], false);
    assert.equal(await runMembersCli([...args, '--members-file', family.membersFilePath], terminal), expected, args.join(' '));
    return shown.join('\n');
  };
  assert.match(await run(['locked'], 0), /目前沒有帳號被鎖住/);
  await lockOut(family, 'kid');
  await lockOut(family, 'neighbor');
  family.clock.time += MINUTE;
  assert.equal(await run(['locked'], 0), 'kid\t小孩\t還要等 14 分鐘\nneighbor\t鄰居\t還要等 14 分鐘');
  assert.match(await run(['unlock', ' Kid '], 0), /已解除 小孩（kid）的鎖定，現在就可以登入/);
  assert.deepEqual(family.audit().at(-1), {
    at: new Date(family.clock.time).toISOString(),
    subjectId: null, householdId: 'home-a', role: null, action: 'member.unlock', outcome: 'allowed',
    targetMemberId: 'kid', address: 'members-command',
  });
  assert.equal((await family.browser().signIn('kid', family.passwords.kid)).status, 303, 'at once');
  assert.equal((await family.browser().signIn('neighbor', family.passwords.neighbor)).status, 429, 'others stay locked');
  assert.match(await run(['unlock', 'kid'], 0), /現在沒有被鎖住/);
  assert.match(await run(['unlock', 'nobody'], 1), /沒有這個帳號/);
  assert.match(await run(['unlock', 'former'], 1), /停用狀態/);
  assert.match(await run(['unlock'], 2), /用法/);
  assert.match(await run(['locked', 'kid'], 2), /用法/);

  // The control port answers only to the token in the private file.
  assert.equal(statSync(controlFilePath).mode & 0o777, 0o600);
  const stored = readFileSync(controlFilePath, 'utf8');
  const { port, token } = JSON.parse(stored) as { port: number; token: string };
  const control = new Browser(`http://127.0.0.1:${port}`);
  const authorized = { authorization: `Bearer ${token}` };
  const requests: Array<[string, number, () => Promise<Reply>]> = [
    ['no token', 403, () => control.send('/lockouts')],
    ['wrong token', 403, () => control.send('/lockouts', undefined, { authorization: `Bearer ${randomBytes(32).toString('base64url')}` })],
    ['unlock without a token', 403, () => control.send('/unlock/neighbor', {})],
    ['unlock by GET', 404, () => control.send('/unlock/neighbor', undefined, authorized)],
    ['anything else', 404, () => control.send('/', undefined, authorized)],
    ['right token', 200, () => control.send('/lockouts', undefined, authorized)],
  ];
  for (const [name, status, send] of requests) {
    const reply = await send();
    assert.equal(reply.status, status, name);
    if (status !== 200) assert.doesNotMatch(reply.body, /neighbor/, name);
  }
  assert.match(await run(['locked'], 0), /^neighbor\t/);

  // A file others can read is not trusted.
  chmodSync(controlFilePath, 0o644);
  assert.match(await run(['locked'], 1), /連不到/);
  chmodSync(controlFilePath, 0o600);
});

test('members command: says so when no server is running, also after one was killed', async t => {
  const directory = temporaryDirectory(t);
  const { membersFilePath } = await createMembers(directory);
  const controlFilePath = lockoutControlFilePath(membersFilePath);
  const refused = async (when: string): Promise<void> => {
    for (const args of [['locked'], ['unlock', 'kid']]) {
      const { terminal, shown } = scriptedTerminal([], false);
      assert.equal(await runMembersCli([...args, '--members-file', membersFilePath], terminal), 1, when);
      assert.match(shown.join('\n'), /連不到使用這個成員設定檔的伺服器/, when);
    }
  };
  await refused('never started');
  const app = await startInventoryShoppingServer({
    port: 0,
    repository: new SqliteInventoryShoppingRepository(':memory:'),
    familyLogin: { membersFilePath, auditLogFilePath: join(directory, 'audit.jsonl') },
  });
  const stored = readFileSync(controlFilePath, 'utf8');
  await app.close();
  assert.equal(statSync(controlFilePath, { throwIfNoEntry: false }), undefined, 'removed with the server');
  await refused('stopped');
  writeFileSync(controlFilePath, stored, { mode: 0o600 });
  await refused('killed, control file left behind');
  writeFileSync(controlFilePath, '{', { mode: 0o600 });
  await refused('control file cut short');
});

test('a members folder that cannot take the control file: the server starts and the page still unlocks', async t => {
  const errors = t.mock.method(console, 'error', () => {});
  const directory = temporaryDirectory(t);
  const { membersFilePath, passwords } = await createMembers(directory);
  // A directory in its place fails for root too, unlike a read-only folder.
  mkdirSync(join(lockoutControlFilePath(membersFilePath), 'occupied'), { recursive: true });
  const app = await startInventoryShoppingServer({
    port: 0,
    repository: new SqliteInventoryShoppingRepository(':memory:'),
    familyLogin: { membersFilePath, auditLogFilePath: join(directory, 'audit.jsonl') },
  });
  t.after(() => app.close());
  assert.equal(errors.mock.callCount(), 1);
  const mom = new Browser(app.baseUrl);
  assert.equal((await mom.signIn('mom', passwords.mom)).status, 303);
  await mom.send(PAGE);
  for (let attempt = 0; attempt < 5; attempt += 1) await new Browser(app.baseUrl).signIn('kid', newPassword());
  assert.equal((await mom.write(unlockPath('kid'), {})).status, 303);
  assert.equal((await new Browser(app.baseUrl).signIn('kid', passwords.kid)).status, 303);
  assert.deepEqual(readdirSync(directory).filter(name => name.endsWith('.tmp')), []);
});

test('the audit file limits reach the running server', async t => {
  const directory = temporaryDirectory(t);
  const { membersFilePath } = await createMembers(directory);
  const auditLogFilePath = join(directory, 'logs', 'audit.jsonl');
  const family = await startFamily(t, {
    familyLogin: { membersFilePath, auditLogFilePath, auditLogLimits: { maxFileBytes: 1, keptFiles: 2 } },
  });
  for (let attempt = 0; attempt < 5; attempt += 1) await family.browser().signIn('nobody', newPassword());
  assert.equal(readdirSync(join(directory, 'logs')).length, 3);
});

test('launch options: no option keeps the demo, and a mistyped one never falls back to it', () => {
  assert.deepEqual(parseLaunchOptions([]), { port: 4174 });
  assert.deepEqual(parseLaunchOptions(['--port', '0']), { port: 0 });
  const full = parseLaunchOptions([
    '--host', '0.0.0.0', '--members-file', '/m.json', '--tls-cert', '/c.pem', '--tls-key', '/k.pem', '--audit-log', '/a.jsonl',
  ]);
  assert.deepEqual(full, {
    port: 4174,
    host: '0.0.0.0',
    tls: { certFilePath: '/c.pem', keyFilePath: '/k.pem' },
    familyLogin: { membersFilePath: '/m.json', auditLogFilePath: '/a.jsonl' },
  });
  const limited = parseLaunchOptions(['--members-file', '/m.json', '--audit-max-mb', '2', '--audit-keep', '9']);
  assert.deepEqual(limited.familyLogin?.auditLogLimits, { maxFileBytes: 2 * 1024 * 1024, keptFiles: 9 });
  const refused: Array<[string[], RegExp]> = [
    [['--member-file', '/m.json'], /啟動選項不正確/],
    [['--members-file'], /啟動選項不正確/],
    [['--members-file', ''], /不可以是空白/],
    [['--host='], /不可以是空白/],
    [['stray'], /啟動選項不正確/],
    [['--tls-cert', '/c.pem'], /必須一起指定/],
    [['--tls-key', '/k.pem'], /必須一起指定/],
    [['--audit-log', '/a.jsonl'], /要和 --members-file 一起使用/],
    [['--audit-max-mb', '2'], /--audit-max-mb 要和 --members-file 一起使用/],
    [['--audit-keep', '2'], /--audit-keep 要和 --members-file 一起使用/],
    ...['0', '1025', '1.5', '-1', '1e2', 'abc'].map((value): [string[], RegExp] =>
      [['--members-file', '/m.json', `--audit-max-mb=${value}`], /--audit-max-mb 必須是 1 到 1024 的整數/]),
    ...['0', '101', '2.5'].map((value): [string[], RegExp] =>
      [['--members-file', '/m.json', `--audit-keep=${value}`], /--audit-keep 必須是 1 到 100 的整數/]),
    [['--port', 'abc'], /--port/],
    [['--port', '70000'], /--port/],
  ];
  for (const [args, message] of refused) assert.throws(() => parseLaunchOptions(args), message, args.join(' '));
});

/** Answers prompts in order and records everything shown on screen. */
const scriptedTerminal = (answers: string[], interactive = true) => {
  const shown: string[] = [];
  const answer = async (label: string): Promise<string> => {
    shown.push(label);
    const next = answers.shift();
    assert.ok(next !== undefined, `unexpected prompt: ${label}`);
    return next;
  };
  const terminal: Terminal = { interactive, ask: answer, askHidden: answer, print: text => { shown.push(text); } };
  return { terminal, shown, remaining: answers };
};

test('members command: add, reset, disable, and enable are what the login then obeys', async t => {
  const membersFilePath = join(temporaryDirectory(t), 'private', 'members.json');
  const [first, second, third] = [newPassword(), newPassword(), newPassword()];
  const canSignIn = async (password: string): Promise<boolean> =>
    (await new FamilyLogin({ membersFilePath }, Date.now).login('dad', password, 'device')).ok;
  const run = async (args: string[], answers: string[], expected: number, message: RegExp): Promise<void> => {
    const { terminal, shown, remaining } = scriptedTerminal(answers);
    const secrets = [first, second, third];
    const before = statSync(membersFilePath, { throwIfNoEntry: false })?.mtimeMs;
    assert.equal(await runMembersCli([...args, '--members-file', membersFilePath], terminal), expected, args.join(' '));
    assert.deepEqual(remaining, [], args.join(' '));
    assert.match(shown.join('\n'), message, args.join(' '));
    for (const secret of secrets) assert.equal(shown.join('\n').includes(secret), false, 'a password was shown');
    if (expected !== 0) assert.equal(statSync(membersFilePath, { throwIfNoEntry: false })?.mtimeMs, before);
  };

  await run(['list'], [], 1, /找不到成員設定檔/);
  await run(['add'], ['Bad Name!'], 1, /帳號格式不正確/);
  await run(['add'], ['dad', '爸爸', '', 'admin'], 1, /只能是 editor 或 viewer/);
  await run(['add'], ['dad', '爸爸', '', 'editor', 'short', 'short'], 1, /至少要 8 個字/);
  await run(['add'], ['dad', '爸爸', '', 'editor', first, second], 1, /兩次輸入的密碼不一樣/);
  await run(['add'], ['Dad', '爸爸', '', 'editor', first, first], 0, /已新增 爸爸（dad）/);
  assert.equal(statSync(membersFilePath).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(join(membersFilePath, '..')), ['members.json'], 'no temporary file is left');
  assert.equal(readFileSync(membersFilePath, 'utf8').includes(first), false);
  assert.equal(readFamilyMembers(membersFilePath)[0]?.householdId, 'local-household');
  assert.equal(await canSignIn(first), true);
  await run(['add'], ['dad'], 1, /已經存在/);

  await run(['reset-password', 'dad'], [second, second], 0, /舊的登入已失效/);
  assert.deepEqual([await canSignIn(first), await canSignIn(second)], [false, true]);
  await run(['disable', 'dad'], [], 0, /已停用/);
  assert.throws(() => new FamilyLogin({ membersFilePath }, Date.now), /沒有啟用中的成員/);
  await run(['reset-password', 'dad'], [first, first], 0, /仍是停用狀態/);
  assert.throws(() => new FamilyLogin({ membersFilePath }, Date.now), /沒有啟用中的成員/);
  await run(['enable', 'dad'], [third, third], 0, /已啟用/);
  assert.deepEqual([await canSignIn(first), await canSignIn(third)], [false, true]);
  await run(['list'], [], 0, /dad\t爸爸\tlocal-household\teditor\t啟用/);

  await run(['disable', 'nobody'], [], 1, /沒有這個帳號/);
  await run(['reset-password', 'dad', first], [], 2, /用法/);
  await run(['add', '--password', first], [], 2, /用法/);
  await run(['remove', 'dad'], [], 2, /用法/);
});

test('members command: passwords come only from a terminal, and typing is never echoed', async t => {
  const membersFilePath = join(temporaryDirectory(t), 'members.json');
  const piped = spawnSync(process.execPath, [
    '--import', 'tsx', fileURLToPath(new URL('../src/members-cli.ts', import.meta.url)),
    'add', '--members-file', membersFilePath,
  ], { input: 'dad\nDad\n\neditor\n', encoding: 'utf8' });
  assert.equal(piped.status, 1);
  assert.match(piped.stdout, /密碼只能在終端機輸入/);
  assert.equal(statSync(membersFilePath, { throwIfNoEntry: false }), undefined);

  const typed: Array<[string, string[], string | RegExp]> = [
    ['plain', ['typed-1\r'], 'typed-1'],
    ['split across chunks, including one character', ['密', '\r'], '密'],
    ['backspace', ['abX\u007fc\n'], 'abc'],
    ['arrow keys and bracketed paste', ['\u001b[200~pasted\u001b[201~\u001b[D\r'], 'pasted'],
    ['clear line', ['oops\u0015good\r'], 'good'],
    ['Ctrl-C', ['half\u0003'], /已取消/],
    ['Ctrl-D', ['\u0004'], /已取消/],
  ];
  for (const [name, chunks, expected] of typed) {
    const rawModes: boolean[] = [];
    let screen = '';
    const input = Object.assign(new PassThrough(), {
      isTTY: true, setRawMode: (enabled: boolean) => rawModes.push(enabled),
    }) as TerminalInput & PassThrough;
    const output = new Writable({ write: (chunk: Buffer, _encoding, done) => { screen += chunk.toString('utf8'); done(); } });
    const answer = createProcessTerminal(input, output).askHidden('密碼：');
    for (const chunk of chunks) {
      const bytes = Buffer.from(chunk, 'utf8');
      input.write(bytes.subarray(0, 1));
      input.write(bytes.subarray(1));
    }
    if (typeof expected === 'string') assert.equal(await answer, expected, name);
    else await assert.rejects(answer, expected, name);
    assert.equal(screen, '密碼：\n', `${name}: nothing typed is shown`);
    assert.deepEqual(rawModes, [true, false], `${name}: the terminal is restored`);
  }
});
