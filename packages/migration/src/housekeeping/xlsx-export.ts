import * as XLSX from 'xlsx';
import type { HousekeepingMonthlyReport } from './report.js';

export const HOUSEKEEPING_REPORT_EXPORT_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const HOUSEKEEPING_REPORT_EXPORT_FILENAME_PREFIX = 'Housekeeping_Report_';

const HEADERS = ['日期', '房務員', '房號', '進入時間', '離開時間', '獎金', '狀態'] as const;
const LEGACY_PER_ROOM_EXPORT_BONUS = 100;

const statusLabel = (status: HousekeepingMonthlyReport['records'][number]['status']): string => (
  status === 'audited' ? '已審核' : '未審核'
);

const rowsFor = (report: HousekeepingMonthlyReport): unknown[][] => report.records
  .flatMap(record => record.rooms.map(room => [
    record.date,
    record.housekeeperName,
    room.roomNumber,
    room.entryTime,
    room.exitTime,
    LEGACY_PER_ROOM_EXPORT_BONUS,
    statusLabel(record.status),
  ]));

export function createHousekeepingReportXlsxWorkbook(
  report: HousekeepingMonthlyReport,
): XLSX.WorkBook {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    [...HEADERS],
    ...rowsFor(report),
  ]);
  XLSX.utils.book_append_sheet(workbook, sheet, '房務報表');
  return workbook;
}

export function createHousekeepingReportXlsxBuffer(
  report: HousekeepingMonthlyReport,
): Buffer {
  const output = XLSX.write(createHousekeepingReportXlsxWorkbook(report), {
    bookType: 'xlsx',
    type: 'buffer',
  });
  return Buffer.isBuffer(output) ? Buffer.from(output) : Buffer.from(output as Uint8Array);
}
