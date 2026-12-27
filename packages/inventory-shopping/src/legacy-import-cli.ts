import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  DEFAULT_TARGET_HOUSEHOLD_ID,
  SAME_NAME_CHOICES,
  applyLegacyImport,
  previewLegacyImport,
  type LegacyImportAction,
  type LegacyImportOptions,
  type LegacyImportPreview,
  type LegacyImportResult,
  type SameNameChoice,
} from './legacy-import.js';
import {
  LEGACY_SOURCE_LABELS,
  LegacyImportError,
  MAX_UNIT_LENGTH,
  type LegacySourceKind,
} from './legacy-import-sources.js';
import { resolveUserPath } from './launch-options.js';

const REPOSITORY_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DEFAULT_UNIT = '個';

const SOURCE_OPTIONS = {
  inventory: 'inventory-db',
  'shopping-list': 'shopping-db',
  'main-page': 'main-page-db',
} as const satisfies Record<LegacySourceKind, string>;

/** Where each old page keeps its file, below the directory its server was started in. */
const DEFAULT_SOURCE_FILES = {
  inventory: join('.runtime', 'fp2-b096-household-inventory', 'household-inventory.sqlite'),
  'shopping-list': join('.runtime', 'fp2-b097-household-shopping-list', 'household-shopping-list.sqlite'),
} as const;

const USAGE = [
  '用法：npm run import:legacy-inventory -- [選項]',
  '  不加 --apply 只會預覽，不寫入任何東西。預覽最後會印出執行指令。',
  '  --inventory-db <路徑>   舊庫存頁 /inventory 的資料庫，不寫就自動找預設位置',
  '  --shopping-db <路徑>    舊採購清單 /shopping-list 的資料庫，不寫就自動找預設位置',
  '  --main-page-db <路徑>   另一份主頁資料庫，例如另一個資料夾的主頁或備份檔',
  '  --db <路徑>             要搬進去的主頁資料庫，預設 .runtime/inventory-shopping/inventory-shopping.sqlite',
  `  --unit <單位>           舊頁沒有單位，搬進來一律用這個，預設「${DEFAULT_UNIT}」`,
  '  --same-name <做法>      主頁已有同名同單位時：skip 只留主頁的、merge 數量加進主頁那筆、both 兩筆都留',
  '  --item <編號>=<做法>    單獨決定某一筆，可以寫很多次，比 --same-name 優先',
  '  --household <代號>      搬進主頁的哪個家庭，主頁資料庫有好幾個家庭時才需要',
  '  --from-household <代號> 搬舊資料的哪個家庭，舊資料庫有好幾個家庭時才需要',
  '  --apply <預覽代碼>      真的寫入；代碼由預覽印出，資料變了就會拒絕',
].join('\n');

class UsageError extends Error {}

const ACTION_TITLES: Readonly<Record<LegacyImportAction, string>> = {
  add: '會新增',
  merge: '會合併',
  skip: '會略過',
  undecided: '要你決定（主頁已有同名同單位的，現在不會搬）',
};
const DONE_TITLES: Readonly<Record<LegacyImportAction, string>> = {
  add: '已新增',
  merge: '已合併',
  skip: '已略過',
  undecided: '還沒搬，要你決定（主頁已有同名同單位的）',
};
const ACTIONS: readonly LegacyImportAction[] = ['add', 'merge', 'skip', 'undecided'];

const shellQuote = (value: string): string =>
  /^[\w./:=@%+,-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

/** Stored text is printed as is, except characters that could steer the terminal. */
const printable = (value: string): string => value.replace(/\p{Cc}/gu, ' ');

const isSameNameChoice = (value: string): value is SameNameChoice =>
  (SAME_NAME_CHOICES as readonly string[]).includes(value);

const parseChoice = (value: string): SameNameChoice => {
  if (!isSameNameChoice(value)) throw new UsageError(`做法只能是 ${SAME_NAME_CHOICES.join('、')}。`);
  return value;
};

const findDefaultSource = (kind: keyof typeof DEFAULT_SOURCE_FILES, searchRoots: readonly string[]): string | undefined => {
  const found = searchRoots.map(root => join(root, DEFAULT_SOURCE_FILES[kind])).filter(path => existsSync(path));
  if (found.length > 1) {
    throw new LegacyImportError([
      `${LEGACY_SOURCE_LABELS[kind]}有兩個資料庫，請用 --${SOURCE_OPTIONS[kind]} 指定一個（另一個可以之後再搬一次）：`,
      ...found,
    ].join('\n'));
  }
  return found[0];
};

interface ParsedCommand extends LegacyImportOptions {
  readonly previewCode: string | undefined;
}

const parseCommand = (args: readonly string[], root: string): ParsedCommand | undefined => {
  const text = { type: 'string' } as const;
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        'inventory-db': text, 'shopping-db': text, 'main-page-db': text, db: text, unit: text, 'same-name': text,
        item: { type: 'string', multiple: true }, household: text, 'from-household': text, apply: text, help: { type: 'boolean' },
      },
    }));
  } catch {
    throw new UsageError('選項不正確。');
  }
  if (values.help === true) return undefined;
  if (Object.values(values).flat().some(value => typeof value === 'string' && value.trim() === '')) {
    throw new UsageError('選項不可以是空白。');
  }
  const unit = (values.unit ?? DEFAULT_UNIT).trim();
  if (unit.length > MAX_UNIT_LENGTH) throw new UsageError(`單位最多 ${MAX_UNIT_LENGTH} 個字。`);
  const itemChoices = new Map((values.item ?? []).map(entry => {
    const [code = '', choice = '', ...extra] = entry.split('=');
    if (extra.length > 0) throw new UsageError('--item 要寫成 編號=做法。');
    return [code.trim(), parseChoice(choice.trim())] as const;
  }));

  const explicit = (Object.keys(SOURCE_OPTIONS) as LegacySourceKind[]).flatMap(kind => {
    const path = values[SOURCE_OPTIONS[kind]];
    return path === undefined ? [] : [{ kind, filePath: resolveUserPath(path) }];
  });
  // Naming any file means only the named ones; guessing the rest could move data nobody asked for.
  const sources = explicit.length > 0 ? explicit
    : (['inventory', 'shopping-list'] as const).flatMap(kind => {
      const filePath = findDefaultSource(kind, [join(root, 'packages', 'migration'), root]);
      return filePath === undefined ? [] : [{ kind, filePath }];
    });
  if (sources.length === 0) {
    throw new LegacyImportError([
      '在預設位置找不到舊資料庫，請用 --inventory-db 或 --shopping-db 指定。找過這些位置：',
      ...[join(root, 'packages', 'migration'), root]
        .flatMap(directory => Object.values(DEFAULT_SOURCE_FILES).map(path => join(directory, path))),
    ].join('\n'));
  }
  return {
    targetFilePath: values.db === undefined
      ? join(root, '.runtime', 'inventory-shopping', 'inventory-shopping.sqlite')
      : resolveUserPath(values.db),
    sources,
    unit,
    sameName: values['same-name'] === undefined ? undefined : parseChoice(values['same-name']),
    itemChoices,
    targetHouseholdId: values.household?.trim(),
    sourceHouseholdId: values['from-household']?.trim(),
    previewCode: values.apply?.trim(),
  };
};

/** The same command with every path spelled out, so it works from any directory. */
const applyCommand = (options: LegacyImportOptions, preview: LegacyImportPreview): string => [
  'cd', shellQuote(REPOSITORY_ROOT), '&&', 'npm', 'run', 'import:legacy-inventory', '--',
  ...[
    ...options.sources.flatMap(({ kind, filePath }) => [`--${SOURCE_OPTIONS[kind]}`, filePath]),
    '--db', options.targetFilePath,
    '--household', preview.targetHouseholdId,
    ...(options.sourceHouseholdId === undefined ? [] : ['--from-household', options.sourceHouseholdId]),
    '--unit', options.unit,
    ...(options.sameName === undefined ? [] : ['--same-name', options.sameName]),
    ...[...(options.itemChoices ?? [])].flatMap(([code, choice]) => ['--item', `${code}=${choice}`]),
    '--apply', preview.previewCode,
  ].map(shellQuote),
].join(' ');

/** Restoring never overwrites, so the imported file is set aside first and kept. */
export const restoreCommand = (targetFilePath: string, backupPath: string): string => {
  const setAside = `${targetFilePath}.after-import-${/(\d{8}T\d{9}Z)\.sqlite$/.exec(backupPath)?.[1] ?? 'copy'}`;
  return [
    'cd', shellQuote(REPOSITORY_ROOT), '&&', 'mv', shellQuote(targetFilePath), shellQuote(setAside), '&&',
    'npm', 'run', 'restore', '--workspace', '@family-platform/inventory-shopping', '--',
    shellQuote(backupPath), shellQuote(targetFilePath),
  ].join(' ');
};

const formatPreview = (
  preview: LegacyImportPreview,
  titles: Readonly<Record<LegacyImportAction, string>>,
): string[] => [
  `主頁資料庫：${preview.targetFilePath}`,
  `  搬進家庭代號 ${preview.targetHouseholdId}，搬之前有 ${preview.targetCounts.inventory} 筆庫存、${preview.targetCounts.openRequests} 筆待買`,
  ...(preview.targetHouseholdId === DEFAULT_TARGET_HOUSEHOLD_ID ? [] : [
    `  一般啟動的主頁顯示的是 ${DEFAULT_TARGET_HOUSEHOLD_ID}；要搬到那裡請加 --household ${DEFAULT_TARGET_HOUSEHOLD_ID}`,
  ]),
  ...preview.otherTargetHouseholds.map(({ householdId, inventory }) =>
    `  同一個檔案還有家庭代號 ${householdId}（${inventory} 筆庫存），不會動到；要搬進那裡請加 --household ${shellQuote(householdId)}`),
  ...preview.sources.flatMap(source => [
    `${LEGACY_SOURCE_LABELS[source.kind]}：${source.filePath}`,
    source.householdId === undefined ? '  沒有資料' : `  家庭代號 ${source.householdId}${source.otherHouseholdRows === 0
      ? '' : `；另有 ${source.otherHouseholdRows} 筆屬於別的家庭代號，沒有處理`}`,
  ]),
  '',
  ACTIONS.map(action => `${titles[action].split('（')[0]} ${preview.counts[action]} 筆`).join('｜'),
  ...ACTIONS.flatMap(action => {
    const entries = preview.entries.filter(entry => entry.action === action);
    return entries.length === 0 ? [] : [
      '',
      `${titles[action]}：`,
      ...entries.map(({ code, description, notes }) =>
        `  ${code === '' ? '' : `[${code}] `}${description}${notes.length === 0 ? '' : ` ─ ${notes.join('；')}`}`),
    ];
  }),
  ...(preview.autoRequests.length === 0 ? [] : [
    '',
    `新增的品項有 ${preview.autoRequests.length} 筆已經低庫存，打開主頁後會自動加入採購清單：`,
    ...preview.autoRequests.map(({ name, unit, quantity }) => `  「${name}」${quantity} ${unit}`),
  ]),
  ...(preview.counts.undecided === 0 ? [] : [
    '',
    '同名同單位的處理方式（加在指令後面，再預覽一次）：',
    '  --same-name skip   全部只留主頁的，不搬舊的',
    '  --same-name merge  全部把舊數量加進主頁那筆，其他欄位以主頁為準',
    '  --same-name both   全部兩筆都留',
    '  --item <編號>=<做法>  只決定某一筆，可以寫很多次',
  ]),
];

/** Runs one import command; returns the process exit code. */
export const runLegacyImportCli = (
  args: readonly string[],
  print: (text: string) => void,
  { root = REPOSITORY_ROOT, now = () => new Date() }: { readonly root?: string; readonly now?: () => Date } = {},
): number => {
  const show = (lines: readonly string[]): void => {
    for (const line of lines) print(printable(line));
  };
  try {
    const parsed = parseCommand(args, root);
    if (parsed === undefined) {
      show(USAGE.split('\n'));
      return 0;
    }
    const { previewCode, ...options } = parsed;
    if (previewCode === undefined) {
      const preview = previewLegacyImport({ ...options, now });
      const hasWork = preview.counts.add + preview.counts.merge > 0;
      show([
        '預覽：還沒有寫入任何東西。',
        ...formatPreview(preview, ACTION_TITLES),
        '',
        ...(hasWork ? [
          ...(options.sources.every(({ kind }) => kind === 'main-page') ? [] : [
            `舊頁沒有單位和補貨目標：單位用「${options.unit}」，補貨目標用最低數量加 1，搬完可以在主頁改。`,
          ]),
          '確認沒問題後，先關掉正在執行的伺服器，再執行：',
          applyCommand(options, preview),
        ] : ['目前沒有要寫入的資料。']),
      ]);
      return 0;
    }
    const result: LegacyImportResult = applyLegacyImport({ ...options, now, previewCode });
    show([
      ...(result.backupPath === undefined ? ['沒有要寫入的資料，主頁資料庫維持原樣。'] : ['搬移完成。']),
      ...formatPreview(result, DONE_TITLES),
      ...(result.backupPath === undefined ? [] : [
        '',
        `搬移前的備份：${result.backupPath}`,
        '要還原成搬移前的樣子，先關掉伺服器，再執行（搬移之後的修改也會一起退回，現在的檔案會改名保留）：',
        restoreCommand(options.targetFilePath, result.backupPath),
      ]),
    ]);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      show([error.message, ...USAGE.split('\n')]);
      return 2;
    }
    show(error instanceof LegacyImportError ? error.message.split('\n') : ['搬移工具發生未預期的錯誤，沒有寫入任何東西。']);
    return 1;
  }
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = runLegacyImportCli(process.argv.slice(2), text => console.log(text));
}
