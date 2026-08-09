import type {
  HousekeepingMigrationRepository,
} from './repository.js';
import type {
  HousekeepingReadModel,
} from './types.js';

export function readHousekeepingData(
  repository: HousekeepingMigrationRepository,
  householdIdArgument: string,
): HousekeepingReadModel {
  const householdId = householdIdArgument.trim();
  if (!householdId) throw new TypeError('householdId must be a non-empty string.');
  const settings = repository.readSettings(householdId);
  return {
    householdId,
    records: repository.listActiveRecords(householdId),
    ...(settings === undefined ? {} : { settings }),
    migrationRuns: repository.listRuns(householdId),
  };
}
