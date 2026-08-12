import type {
  HousekeepingRecordStatus,
} from '../family-platform-v2/housekeeping.js';
import type {
  CommittedHousekeepingRecord,
} from './types.js';

export interface HousekeepingReportRoom {
  readonly roomNumber: string;
  readonly entryTime: string;
  readonly exitTime: string;
}

export interface HousekeepingReportRecord {
  readonly id: string;
  readonly housekeeperName: string;
  readonly date: string;
  readonly rooms: readonly HousekeepingReportRoom[];
  readonly roomCount: number;
  readonly totalBonus: number;
  readonly status: HousekeepingRecordStatus;
}

export interface HousekeepingReportStaffSummary {
  readonly housekeeperName: string;
  readonly roomCount: number;
  readonly totalBonus: number;
}

export interface HousekeepingMonthlyReport {
  readonly month: string;
  readonly recordCount: number;
  readonly totalRooms: number;
  readonly totalBonus: number;
  readonly staffCount: number;
  readonly staffSummaries: readonly HousekeepingReportStaffSummary[];
  readonly records: readonly HousekeepingReportRecord[];
}

const MONTH_PATTERN = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/;

const currentMonth = (now: Date): string => {
  const safeNow = Number.isNaN(now.getTime()) ? new Date() : now;
  return `${safeNow.getUTCFullYear()}-${String(safeNow.getUTCMonth() + 1).padStart(2, '0')}`;
};

export const parseHousekeepingReportMonth = (
  value: string | null | undefined,
): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  return MONTH_PATTERN.test(normalized) ? normalized : undefined;
};

export const normalizeHousekeepingReportMonth = (
  value: string | null | undefined,
  now: Date = new Date(),
): string => parseHousekeepingReportMonth(value) ?? currentMonth(now);

const publicRecord = (record: CommittedHousekeepingRecord): HousekeepingReportRecord => ({
  id: record.recordId,
  housekeeperName: record.housekeeperName,
  date: record.date,
  rooms: record.rooms.map(room => ({
    roomNumber: room.roomNumber,
    entryTime: room.entryTime,
    exitTime: room.exitTime,
  })),
  roomCount: record.rooms.length,
  totalBonus: record.totalBonus,
  status: record.status,
});

export const calculateHousekeepingMonthlyReport = (
  records: readonly CommittedHousekeepingRecord[],
  selectedMonth: string,
): HousekeepingMonthlyReport => {
  const month = normalizeHousekeepingReportMonth(selectedMonth);
  const selectedRecords = records
    .filter(record => record.date.slice(0, 7) === month)
    .map(publicRecord)
    .sort((left, right) => left.date.localeCompare(right.date));
  const summaries = new Map<string, HousekeepingReportStaffSummary>();

  for (const record of selectedRecords) {
    const current = summaries.get(record.housekeeperName);
    summaries.set(record.housekeeperName, {
      housekeeperName: record.housekeeperName,
      roomCount: (current?.roomCount ?? 0) + record.roomCount,
      totalBonus: (current?.totalBonus ?? 0) + record.totalBonus,
    });
  }

  return {
    month,
    recordCount: selectedRecords.length,
    totalRooms: selectedRecords.reduce((sum, record) => sum + record.roomCount, 0),
    totalBonus: selectedRecords.reduce((sum, record) => sum + record.totalBonus, 0),
    staffCount: summaries.size,
    staffSummaries: [...summaries.values()],
    records: selectedRecords,
  };
};
