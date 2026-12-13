import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// `npm test` runs each workspace's `tsx --test <globs>`. A test file the
// globs do not match (a subfolder, a new package without a test script)
// never runs and CI stays green, so every committed test must be reached.

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const testFileGlob = '**/*.{test,spec}.{ts,mts,cts,tsx,js,mjs,cjs}';

type PackageJson = { workspaces?: string[]; scripts?: Record<string, string> };

function readPackageJson(directory: string): PackageJson {
  return JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as PackageJson;
}

function scriptGlobs(script: string | undefined): string[] {
  return (script ?? '').split(/\s+/).filter((token) => !token.startsWith('-') && /[*?]|\.test\./.test(token));
}

const workspaces = (readPackageJson(repositoryRoot).workspaces ?? [])
  .flatMap((pattern) => globSync(pattern, { cwd: repositoryRoot }))
  .sort();

test('the repository has workspaces to check', () => {
  assert.ok(workspaces.length > 0);
});

for (const workspace of workspaces) {
  test(`every test file in ${workspace} is run by its test script`, () => {
    const directory = join(repositoryRoot, workspace);
    const collected = new Set(
      scriptGlobs(readPackageJson(directory).scripts?.test).flatMap((pattern) => globSync(pattern, { cwd: directory })),
    );
    const committed = globSync(testFileGlob, {
      cwd: directory,
      exclude: (path) => path.split(/[\\/]/).includes('node_modules'),
    });

    assert.deepEqual(
      committed.filter((file) => !collected.has(file)).map((file) => relative(repositoryRoot, join(directory, file))),
      [],
    );
  });
}
