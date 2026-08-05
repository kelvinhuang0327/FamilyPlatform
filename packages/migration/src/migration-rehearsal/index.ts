export {
  runMigrationRehearsal,
  getRepositoryRoot as getRehearsalRepositoryRoot,
  type MigrationRehearsalOptions,
  type MigrationRehearsalResult,
  type MigrationRehearsalStageResult,
} from './rehearsal.js';

export {
  parseRehearsalCliArgs,
  formatHumanRehearsalOutput,
  formatJsonRehearsalOutput,
  main as rehearsalMain,
  type RehearsalCliArgs,
} from './rehearsal-cli.js';
