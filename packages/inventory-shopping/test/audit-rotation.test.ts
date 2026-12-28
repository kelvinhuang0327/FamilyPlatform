import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { listFullAuditFiles, openAuditFile, type AuditFileLimits } from '../src/audit-file.js';

// FP-I5: the audit log stays bounded and loses nothing on the way.

const AUDIT_MODULE = new URL('../src/audit-file.ts', import.meta.url).href;

const auditLog = (t: TestContext) => {
  const directory = fs.mkdtempSync(join(tmpdir(), 'audit-rotation-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'audit.jsonl');
  const complete = (path: string): number[] => fs.readFileSync(path, 'utf8').split('\n').flatMap(line => {
    try {
      return [(JSON.parse(line) as { n: number }).n];
    } catch {
      return [];
    }
  });
  return {
    directory,
    filePath,
    open: (limits?: AuditFileLimits) => {
      const file = openAuditFile(filePath, limits);
      t.after(() => { try { file.close(); } catch { /* Closed by the test. */ } });
      return file;
    },
    /** Records per file, oldest file first, the current file last. */
    files: () => [...listFullAuditFiles(filePath), ...(fs.existsSync(filePath) ? [filePath] : [])].map(complete),
  };
};

const record = (n: number) => ({ at: 0, n });
/** `record(0)` to `record(9)` all take this many bytes. */
const LINE = Buffer.byteLength(`${JSON.stringify({ at: new Date(0).toISOString(), n: 0 })}\n`);

/** Replaces one node:fs function for every module, including the one under test. */
const patchFs = <Name extends 'renameSync' | 'openSync' | 'writeSync' | 'rmSync'>(
  t: TestContext, name: Name, implementation: typeof fs[Name],
): (() => void) => {
  const mocked = t.mock.method(fs, name, implementation as never);
  syncBuiltinESMExports();
  const restore = (): void => { mocked.mock.restore(); syncBuiltinESMExports(); };
  t.after(restore);
  return restore;
};

const diskError = (code: string): Error => Object.assign(new Error(code), { code });

test('a new file starts only when the next record would not fit, and only the oldest files go', async t => {
  const cases: Array<[name: string, limits: AuditFileLimits, count: number, expected: number[][]]> = [
    ['one byte below what three records need', { maxFileBytes: 3 * LINE - 1 }, 3, [[0, 1], [2]]],
    ['exactly full', { maxFileBytes: 3 * LINE }, 3, [[0, 1, 2]]],
    ['one record past full', { maxFileBytes: 3 * LINE }, 4, [[0, 1, 2], [3]]],
    ['room for a part of the next record only', { maxFileBytes: 3 * LINE + 1 }, 4, [[0, 1, 2], [3]]],
    ['every record larger than the limit', { maxFileBytes: 1 }, 3, [[0], [1], [2]]],
    ['kept files exactly full', { maxFileBytes: LINE, keptFiles: 2 }, 3, [[0], [1], [2]]],
    ['kept files full, one more', { maxFileBytes: LINE, keptFiles: 2 }, 4, [[1], [2], [3]]],
    ['kept files full many times over', { maxFileBytes: 2 * LINE, keptFiles: 1 }, 10, [[6, 7], [8, 9]]],
  ];
  for (const [name, limits, count, expected] of cases) {
    await t.test(name, t => {
      const log = auditLog(t);
      const file = log.open(limits);
      for (let n = 0; n < count; n += 1) file.append(record(n));
      assert.deepEqual(log.files(), expected);
      if ((limits.maxFileBytes ?? 0) >= LINE) {
        for (const path of fs.readdirSync(log.directory)) {
          assert.ok(fs.statSync(join(log.directory, path)).size <= limits.maxFileBytes!);
        }
      }
    });
  }
  assert.throws(() => openAuditFile('/unused', { keptFiles: 0 }), RangeError);
  assert.throws(() => openAuditFile('/unused', { maxFileBytes: Number.NaN }), RangeError);
});

test('restarting continues the same files, and a lower limit removes only files this log made', t => {
  const log = auditLog(t);
  // A file someone set aside by hand must never be counted or deleted.
  const mine = [`${log.filePath}.1`, `${log.filePath}.20261226`, `${log.filePath}.000000-backup`, join(log.directory, 'other.jsonl.000001-abcdef')];
  for (const path of mine) fs.writeFileSync(path, 'keep me');
  for (let n = 0; n < 6; n += 1) {
    const file = log.open({ maxFileBytes: LINE, keptFiles: 4 });
    file.append(record(n));
    file.close();
  }
  assert.deepEqual(log.files(), [[1], [2], [3], [4], [5]]);
  const file = log.open({ maxFileBytes: LINE, keptFiles: 1 });
  assert.deepEqual(log.files(), [[4], [5]]);
  file.append(record(6));
  assert.deepEqual(log.files(), [[5], [6]]);
  for (const path of mine) assert.equal(fs.readFileSync(path, 'utf8'), 'keep me');
});

test('files stay private: the new file and the full ones are 0600 whatever the umask was', t => {
  const log = auditLog(t);
  fs.writeFileSync(log.filePath, `${JSON.stringify(record(0))}\n`);
  fs.chmodSync(log.filePath, 0o644);
  const umask = process.umask(0);
  t.after(() => process.umask(umask));
  const file = log.open({ maxFileBytes: LINE });
  for (let n = 1; n < 4; n += 1) file.append(record(n));
  const names = fs.readdirSync(log.directory);
  assert.equal(names.length, 4);
  for (const name of names) assert.equal(fs.statSync(join(log.directory, name)).mode & 0o777, 0o600, name);
});

test('a failing disk never costs a record that was already written, and rotation recovers by itself', async t => {
  const real = { renameSync: fs.renameSync, openSync: fs.openSync, writeSync: fs.writeSync, rmSync: fs.rmSync };
  const cases: Array<[string, (t: TestContext) => () => void, during: number[][], after: number[][]]> = [
    ['renaming the full file fails', t => patchFs(t, 'renameSync', () => { throw diskError('ENOSPC'); }),
      [[0, 1, 2, 3]], [[0, 1, 2, 3], [4, 5]]],
    ['opening the new file fails', t => patchFs(t, 'openSync', () => { throw diskError('EMFILE'); }),
      [[0, 1, 2, 3]], [[0, 1, 2, 3], [4, 5]]],
    ['deleting the oldest file fails', t => patchFs(t, 'rmSync', () => { throw diskError('EACCES'); }),
      [[0, 1], [2, 3]], [[0, 1], [2, 3], [4, 5]]],
  ];
  for (const [name, fail, during, after] of cases) {
    await t.test(name, t => {
      const errors = t.mock.method(console, 'error', () => {});
      const log = auditLog(t);
      const file = log.open({ maxFileBytes: 2 * LINE });
      file.append(record(0));
      file.append(record(1));
      const recover = fail(t);
      file.append(record(2));
      file.append(record(3));
      recover();
      assert.deepEqual(log.files(), during);
      assert.equal(errors.mock.callCount(), name.startsWith('deleting') ? 0 : 1, 'said once, not per record');
      file.append(record(4));
      file.append(record(5));
      assert.deepEqual(log.files(), after);
    });
  }

  await t.test('deleting fails while over the limit, then works', t => {
    t.mock.method(console, 'error', () => {});
    const log = auditLog(t);
    const file = log.open({ maxFileBytes: LINE, keptFiles: 1 });
    file.append(record(0));
    file.append(record(1));
    const recover = patchFs(t, 'rmSync', () => { throw diskError('EACCES'); });
    file.append(record(2));
    recover();
    assert.deepEqual(log.files(), [[0], [1], [2]]);
    file.append(record(3));
    assert.deepEqual(log.files(), [[2], [3]]);
  });

  await t.test('the disk fills up in the middle of a record', t => {
    const log = auditLog(t);
    const file = log.open();
    file.append(record(0));
    const { writeSync } = real;
    let calls = 0;
    const recover = patchFs(t, 'writeSync', ((descriptor: number, bytes: Buffer) => {
      calls += 1;
      if (calls > 1) throw diskError('ENOSPC');
      return writeSync(descriptor, bytes, 0, 10);
    }) as typeof fs.writeSync);
    assert.throws(() => file.append(record(1)), /ENOSPC/);
    recover();
    file.append(record(2));
    assert.deepEqual(log.files(), [[0, 2]], 'the cut-off record does not swallow the next one');
  });
});

/** Runs code in another process with the audit module loaded; resolves with its exit signal and output. */
const runProcess = (t: TestContext, code: string, onOutput?: (text: string, kill: () => void) => void) =>
  new Promise<{ signal: string | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const { openAuditFile } = await import(${JSON.stringify(AUDIT_MODULE)});
      const die = () => { process.kill(process.pid, 'SIGKILL'); for (;;); };
      ${code}`], { stdio: ['ignore', 'pipe', 'inherit'] });
    t.after(() => { child.kill('SIGKILL'); });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      output += text;
      onOutput?.(output, () => { child.kill('SIGKILL'); });
    });
    child.once('error', reject);
    child.once('close', (_code, signal) => resolve({ signal, output }));
  });

test('killed at any step of starting a new file: reopening finds every record and carries on', async t => {
  const cases: Array<[string, string, number[][]]> = [
    ['before the rename', 'fs.renameSync = die;', [[1, 2], [3]]],
    ['between the rename and the new file',
      'const rename = fs.renameSync; fs.renameSync = (...args) => { rename(...args); die(); };', [[1, 2], [3]]],
    ['before deleting the oldest', 'fs.rmSync = die;', [[1, 2], [3]]],
  ];
  await Promise.all(cases.map(([name, patch, expected]) => t.test(name, async t => {
    const log = auditLog(t);
    const limits = { maxFileBytes: 2 * LINE, keptFiles: 1 };
    const { signal } = await runProcess(t, `
      const file = openAuditFile(${JSON.stringify(log.filePath)}, ${JSON.stringify(limits)});
      fs.writeFileSync(${JSON.stringify(`${log.filePath}.000001-aaaaaa`)}, ${JSON.stringify(`${JSON.stringify(record(0))}\n`)});
      file.append({ at: 0, n: 1 });
      file.append({ at: 0, n: 2 });
      ${patch}
      syncBuiltinESMExports();
      file.append({ at: 0, n: 3 });`);
    assert.equal(signal, 'SIGKILL');
    assert.deepEqual(log.files().flat(), [0, 1, 2], 'nothing written before the crash is gone');
    log.open(limits).append(record(3));
    assert.deepEqual(log.files(), expected);
  })));

  await t.test('killed at an arbitrary moment while writing', async t => {
    const log = auditLog(t);
    const { signal, output } = await runProcess(t, `
      const file = openAuditFile(${JSON.stringify(log.filePath)}, { maxFileBytes: 200, keptFiles: 1_000_000 });
      for (let n = 0; ; n += 1) { file.append({ at: 0, n }); fs.writeSync(1, n + '\\n'); }`,
    (text, kill) => { if (text.split('\n').length > 300) kill(); });
    assert.equal(signal, 'SIGKILL');
    const acknowledged = output.split('\n').slice(0, -1).map(Number);
    const written = log.files().flat();
    assert.ok(acknowledged.length >= 300);
    assert.deepEqual(written, Array.from({ length: written.length }, (_, n) => n), 'in order, none missing or repeated');
    assert.ok(written.length >= acknowledged.length);
  });
});

test('a server that was idle while another one started new files writes to the current file', t => {
  const log = auditLog(t);
  const limits = { maxFileBytes: 4 * LINE, keptFiles: 1 };
  const idle = log.open(limits);
  const busy = log.open(limits);
  // Two long records never fit in one file, but a short one would still fit after a long one.
  for (const n of [1, 2, 3]) busy.append({ ...record(n), padding: 'x'.repeat(LINE + LINE / 2) });
  assert.deepEqual(log.files(), [[2], [3]], 'the file the idle server had open is deleted');
  idle.append(record(4));
  assert.deepEqual(log.files(), [[2], [3, 4]]);
});

test('several servers writing to one log at the same time keep every record exactly once', async t => {
  const log = auditLog(t);
  const [writers, each] = [3, 400];
  const ends = await Promise.all(Array.from({ length: writers }, (_, writer) => runProcess(t, `
    const file = openAuditFile(${JSON.stringify(log.filePath)}, { maxFileBytes: 500, keptFiles: 1_000_000 });
    for (let n = 0; n < ${each}; n += 1) file.append({ at: 0, n: ${writer * each} + n });`)));
  assert.deepEqual(ends.map(({ signal }) => signal), [null, null, null]);
  const files = log.files();
  assert.ok(files.length > 100, `only ${files.length} files`);
  assert.deepEqual(files.flat().sort((left, right) => left - right), Array.from({ length: writers * each }, (_, n) => n));
});
