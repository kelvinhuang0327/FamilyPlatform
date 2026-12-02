import { constants as fsConstants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join, parse, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  startMissionServer,
  MISSION_PATH,
  type MissionServerChild,
  type MissionServerHousehold,
} from './mission-server.js';
import {
  createLocalParentVerifier,
  type LocalParentCredentialConfig,
} from './local-parent-verifier.js';

const MAX_CONFIG_BYTES = 1024 * 1024;
const DEFAULT_PORT = 4173;
const PRIVATE_CONFIG_ERROR = 'Cannot read a private Mission Host config file.';
const INVALID_DATABASE_PATH_ERROR = 'SQLite database path is unavailable or unsafe.';
const INVALID_CONFIG_ERROR = 'Mission Host config does not match the required trusted format.';
const INVALID_CREDENTIAL_ERROR = 'Mission Host parent credential record is invalid.';

interface MissionLocalHostConfig {
  readonly householdId: string;
  readonly familyTimeZone: string;
  readonly households: readonly MissionServerHousehold[];
  readonly children: readonly MissionServerChild[];
  readonly localParentCredentialConfig: LocalParentCredentialConfig;
}

type ParsedArguments =
  | Readonly<{ help: true }>
  | Readonly<{ help: false; configFile: string; databaseFile: string; port: number }>;

class LauncherError extends Error {}

const HELP_TEXT = [
  'Start the trusted local Mission Server on 127.0.0.1.',
  '',
  'From the repository root, copy this command and replace both absolute paths:',
  'node_modules/.bin/tsx packages/migration/src/mission-flow/mission-local-launcher.ts --config-file /absolute/private/path/mission-host.json --database-file /absolute/private/path/mission.sqlite --port 4173',
  '',
  'Options:',
  '  --config-file <path>    Required private trusted Host JSON file (owner-only permissions).',
  '  --database-file <path>  Required SQLite file path; there is no default database.',
  '  --port <number>         Optional loopback port from 0 to 65535 (default: 4173).',
  '  --help                  Show this message.',
  '',
  'The Host JSON contains householdId, familyTimeZone, households, children, and localParentCredentialConfig.',
  'The credential object follows LocalParentCredentialConfig and stores a scrypt password hash record.',
  'Generate that record with createLocalParentPasswordHash in local trusted setup code; never pass a password here.',
  'The JSON shape is strict; request bodies cannot replace household, child ownership, reviewer, or credential values.',
  'The SQLite parent directory must already exist. The launcher never selects a database path for you.',
  'No host override is supported. Demo-only review is disabled.',
].join('\n');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

const hasExactKeys = (value: Record<string, unknown>, expected: readonly string[]): boolean => {
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length
    && keys.every((key) => typeof key === 'string' && expected.includes(key));
};

const isBoundedNonblankString = (value: unknown, maximumBytes = 256): value is string =>
  typeof value === 'string'
  && value.trim().length > 0
  && Buffer.byteLength(value, 'utf8') <= maximumBytes;

const hasBroadPermissions = (mode: number | bigint): boolean =>
  (Number(mode) & 0o077) !== 0;

const isValidTimeZone = (value: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
};

const isMissionChild = (value: unknown): value is MissionServerChild =>
  isRecord(value)
  && hasExactKeys(value, ['id', 'name', 'householdId'])
  && isBoundedNonblankString(value.id)
  && isBoundedNonblankString(value.name)
  && isBoundedNonblankString(value.householdId);

const isMissionHousehold = (value: unknown): value is MissionServerHousehold =>
  isRecord(value)
  && hasExactKeys(value, ['householdId', 'familyTimeZone'])
  && isBoundedNonblankString(value.householdId)
  && isBoundedNonblankString(value.familyTimeZone, 128)
  && isValidTimeZone(value.familyTimeZone);

const validateHostConfig = (value: unknown): MissionLocalHostConfig => {
  if (!isRecord(value)
    || !hasExactKeys(value, [
      'householdId',
      'familyTimeZone',
      'households',
      'children',
      'localParentCredentialConfig',
    ])
    || !isBoundedNonblankString(value.householdId)
    || !isBoundedNonblankString(value.familyTimeZone, 128)
    || !isValidTimeZone(value.familyTimeZone)
    || !Array.isArray(value.households)
    || value.households.length === 0
    || !value.households.every(isMissionHousehold)
    || !Array.isArray(value.children)
    || value.children.length === 0
    || !value.children.every(isMissionChild)) {
    throw new LauncherError(INVALID_CONFIG_ERROR);
  }

  const households = value.households as MissionServerHousehold[];
  const children = value.children as MissionServerChild[];
  const householdIds = new Set(households.map((household) => household.householdId));
  const childIds = new Set(children.map((child) => child.id));
  if (householdIds.size !== households.length
    || childIds.size !== children.length
    || !householdIds.has(value.householdId)
    || households.find(({ householdId }) => householdId === value.householdId)?.familyTimeZone
      !== value.familyTimeZone
    || children.some((child) => !householdIds.has(child.householdId))
    || [...householdIds].some((householdId) =>
      !children.some((child) => child.householdId === householdId))) {
    throw new LauncherError(INVALID_CONFIG_ERROR);
  }

  const credential = value.localParentCredentialConfig;
  if (!isRecord(credential)
    || !hasExactKeys(credential, ['parentId', 'householdId', 'passwordHash'])
    || !isBoundedNonblankString(credential.parentId)
    || !isBoundedNonblankString(credential.householdId)
    || !householdIds.has(credential.householdId)
    || createLocalParentVerifier(credential as unknown as LocalParentCredentialConfig) === undefined) {
    throw new LauncherError(INVALID_CREDENTIAL_ERROR);
  }

  return {
    householdId: value.householdId,
    familyTimeZone: value.familyTimeZone,
    households,
    children,
    localParentCredentialConfig: credential as unknown as LocalParentCredentialConfig,
  };
};

const inspectPathWithoutSymlinks = async (
  absolutePath: string,
  allowMissingFinal: boolean,
  failureMessage = PRIVATE_CONFIG_ERROR,
): Promise<Awaited<ReturnType<typeof lstat>> | null> => {
  const root = parse(absolutePath).root;
  const parts = absolutePath.slice(root.length).split(sep).filter(Boolean);
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(current);
    } catch (error) {
      if (allowMissingFinal && index === parts.length - 1
        && typeof error === 'object' && error !== null && 'code' in error
        && error.code === 'ENOENT') return null;
      throw new LauncherError(failureMessage);
    }
    if (info.isSymbolicLink()) throw new LauncherError(failureMessage);
    if (index < parts.length - 1 && !info.isDirectory()) {
      throw new LauncherError(failureMessage);
    }
    if (index === parts.length - 1) return info;
  }
  throw new LauncherError(failureMessage);
};

const readPrivateHostConfig = async (configFile: string): Promise<MissionLocalHostConfig> => {
  const absolutePath = resolve(configFile);
  const pathInfo = await inspectPathWithoutSymlinks(absolutePath, false);
  if (pathInfo === null || !pathInfo.isFile()
    || hasBroadPermissions(pathInfo.mode)
    || (typeof process.getuid === 'function' && pathInfo.uid !== process.getuid())) {
    throw new LauncherError(PRIVATE_CONFIG_ERROR);
  }

  let file;
  try {
    const noFollow = fsConstants.O_NOFOLLOW ?? 0;
    file = await open(absolutePath, fsConstants.O_RDONLY | noFollow);
  } catch {
    throw new LauncherError(PRIVATE_CONFIG_ERROR);
  }

  let text: string;
  try {
    const openedInfo = await file.stat();
    const currentPathInfo = await lstat(absolutePath);
    if (!openedInfo.isFile()
      || currentPathInfo.isSymbolicLink()
      || openedInfo.dev !== pathInfo.dev
      || openedInfo.ino !== pathInfo.ino
      || hasBroadPermissions(openedInfo.mode)
      || openedInfo.size > MAX_CONFIG_BYTES) {
      throw new LauncherError(PRIVATE_CONFIG_ERROR);
    }
    const bytes = await file.readFile();
    if (bytes.length > MAX_CONFIG_BYTES) throw new LauncherError(PRIVATE_CONFIG_ERROR);
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new LauncherError('Mission Host config must be UTF-8 JSON.');
    }
  } catch (error) {
    if (error instanceof LauncherError) throw error;
    throw new LauncherError(PRIVATE_CONFIG_ERROR);
  } finally {
    await file.close();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new LauncherError('Mission Host config must be valid JSON.');
  }
  return validateHostConfig(parsed);
};

const parseArguments = (args: readonly string[]): ParsedArguments => {
  if (args.includes('--help') || args.includes('-h')) {
    if (args.length !== 1) throw new LauncherError('Use --help by itself.');
    return { help: true };
  }

  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    if (option !== '--config-file' && option !== '--database-file' && option !== '--port') {
      throw new LauncherError('Unsupported launcher option. Use --help for supported options.');
    }
    const value = args[index + 1];
    if (value === undefined || value.length === 0 || value.startsWith('--') || values.has(option)) {
      throw new LauncherError('Launcher option is missing a value or was repeated.');
    }
    values.set(option, value);
    index += 1;
  }

  const configFile = values.get('--config-file');
  const databaseFile = values.get('--database-file');
  if (configFile === undefined || databaseFile === undefined) {
    throw new LauncherError('Both --config-file and --database-file are required.');
  }
  if (databaseFile === ':memory:' || /^file:/i.test(databaseFile)) {
    throw new LauncherError('An explicit SQLite file path is required.');
  }

  const portValue = values.get('--port');
  let port = DEFAULT_PORT;
  if (portValue !== undefined) {
    if (!/^(?:0|[1-9]\d{0,4})$/.test(portValue)) {
      throw new LauncherError('Port must be an integer from 0 to 65535.');
    }
    port = Number(portValue);
    if (port > 65535) throw new LauncherError('Port must be an integer from 0 to 65535.');
  }

  return { help: false, configFile, databaseFile, port };
};

const validateDatabaseTarget = async (configFile: string, databaseFile: string): Promise<string> => {
  const absoluteConfig = resolve(configFile);
  const absoluteDatabase = resolve(databaseFile);
  if (absoluteConfig === absoluteDatabase) {
    throw new LauncherError('Host config and SQLite database paths must be different.');
  }
  const info = await inspectPathWithoutSymlinks(absoluteDatabase, true, INVALID_DATABASE_PATH_ERROR);
  if (info !== null && !info.isFile()) {
    throw new LauncherError('SQLite database path must be a regular file path.');
  }
  return absoluteDatabase;
};

const start = async (args: readonly string[]): Promise<void> => {
  const options = parseArguments(args);
  if (options.help) {
    console.log(HELP_TEXT);
    return;
  }

  const configFile = options.configFile;
  const databaseFile = await validateDatabaseTarget(configFile, options.databaseFile);
  const hostConfig = await readPrivateHostConfig(configFile);

  const previousUmask = process.umask(0o077);
  let started: Awaited<ReturnType<typeof startMissionServer>>;
  try {
    started = await startMissionServer({
      host: '127.0.0.1',
      port: options.port,
      enableDemoOnlyMode: false,
      databaseFilePath: databaseFile,
      householdId: hostConfig.householdId,
      familyTimeZone: hostConfig.familyTimeZone,
      households: hostConfig.households,
      children: hostConfig.children,
      localParentCredentialConfig: hostConfig.localParentCredentialConfig,
    });
  } finally {
    process.umask(previousUmask);
  }

  console.log('Mission local server ready at ' + started.baseUrl + MISSION_PATH + ' | persistence: SQLite');

  let stopping = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (stopping) return;
    stopping = true;
    started.server.close((error) => {
      console.log(error === undefined
        ? 'Mission local server stopped normally after ' + signal + '.'
        : 'Mission local server shutdown failed.');
      process.exitCode = error === undefined ? 0 : 1;
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
};

const main = async (): Promise<void> => {
  try {
    await start(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof LauncherError
      ? error.message
      : 'Mission local launcher could not start safely.';
    console.error('Mission local launcher error: ' + message);
    process.exitCode = 1;
  }
};

if (process.argv[1] !== undefined
  && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  void main();
}
