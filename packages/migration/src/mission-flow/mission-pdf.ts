import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import type { Mission, MissionState, MissionSubTask } from './mission.js';

export const MISSION_EXPORT_PATH = '/mission/export.pdf';
export const MISSION_PDF_FILENAME = 'mission-checklist.pdf';

const MISSION_PDF_TITLE = 'After-school Mission Checklist (18:00 - 22:00)';
const MISSION_PDF_FOOTER = 'Family Platform - Kids Zone';
const MAX_MISSIONS = 200;
const MAX_SUBTASKS_PER_MISSION = 100;
const MAX_TEXT_LENGTH = 500;
const MISSION_TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

const missionTitleFallbacks: Readonly<Record<string, string>> = {
  '回家報到': 'Arrive Home',
  '吃晚餐': 'Dinner',
  '書包整理': 'Pack School Bag',
  '作業闖關': 'Homework',
  '運動時間': 'Exercise',
  '收納整理': 'Tidy Up',
  '洗澡準備': 'Bath Routine',
  '今日總結': 'Daily Reflection',
  '晚安時間': 'Bedtime',
};

const missionSubTaskFallbacks: Readonly<Record<string, string>> = {
  '作業 A': 'Homework A',
  '作業 B': 'Homework B',
  '閱讀': 'Reading',
  '洗澡': 'Bath',
  '換衣': 'Change Clothes',
  '刷牙': 'Brush Teeth',
};

interface JsPdfWithAutoTable extends jsPDF {
  lastAutoTable?: { finalY: number };
}

export interface MissionChecklistRow {
  readonly startTime: string;
  readonly endTime: string;
  readonly title: string;
  readonly description: string;
  readonly subTaskTitles: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const isBoundedText = (value: unknown): value is string => (
  typeof value === 'string' && value.length <= MAX_TEXT_LENGTH
);

const parseMission = (value: unknown): Mission | null => {
  if (!isRecord(value)
    || typeof value.id !== 'string'
    || value.id.length === 0
    || !MISSION_TIME_PATTERN.test(typeof value.startTime === 'string' ? value.startTime : '')
    || !MISSION_TIME_PATTERN.test(typeof value.endTime === 'string' ? value.endTime : '')
    || !isBoundedText(value.title)
    || value.title.trim().length === 0
    || !isBoundedText(value.description)
    || !isBoundedText(value.icon)
    || value.icon.trim().length === 0
    || value.type !== 'daily'
    || typeof value.completed !== 'boolean'
    || !Array.isArray(value.subTasks)
    || value.subTasks.length > MAX_SUBTASKS_PER_MISSION) {
    return null;
  }

  const subTasks: MissionSubTask[] = [];
  for (const subTask of value.subTasks) {
    if (!isRecord(subTask)
      || typeof subTask.id !== 'string'
      || subTask.id.length === 0
      || !isBoundedText(subTask.title)
      || subTask.title.trim().length === 0
      || typeof subTask.completed !== 'boolean') {
      return null;
    }
    subTasks.push({
      id: subTask.id,
      title: subTask.title,
      completed: subTask.completed,
    });
  }

  return {
    id: value.id,
    startTime: value.startTime as string,
    endTime: value.endTime as string,
    title: value.title,
    description: value.description,
    icon: value.icon,
    type: 'daily',
    completed: value.completed,
    subTasks,
  };
};

export const parseMissionStatePayload = (value: unknown): MissionState | null => {
  if (!isRecord(value) || !Array.isArray(value.missions) || value.missions.length > MAX_MISSIONS) {
    return null;
  }

  const missions: Mission[] = [];
  for (const mission of value.missions) {
    const parsedMission = parseMission(mission);
    if (parsedMission === null) return null;
    missions.push(parsedMission);
  }
  return { missions };
};

export const projectMissionChecklist = (state: MissionState): readonly MissionChecklistRow[] => (
  state.missions.map((mission) => ({
    startTime: mission.startTime,
    endTime: mission.endTime,
    title: mission.title,
    description: mission.description,
    subTaskTitles: mission.subTasks.map((subTask) => subTask.title),
  }))
);

const toPdfSafeText = (value: string, fallback = ''): string => {
  const asciiOnly = value.replace(/[^\x20-\x7E]/g, '').trim();
  return asciiOnly || fallback;
};

const toPdfMissionTitle = (title: string, index: number): string => (
  missionTitleFallbacks[title] ?? toPdfSafeText(title, `Mission ${index + 1}`)
);

const toPdfSubTaskTitle = (title: string, index: number): string => (
  missionSubTaskFallbacks[title] ?? toPdfSafeText(title, `Subtask ${index + 1}`)
);

const toPdfMissionCell = (row: MissionChecklistRow, index: number): string => {
  const title = toPdfMissionTitle(row.title, index);
  const description = toPdfSafeText(row.description);
  const subTasks = row.subTaskTitles
    .map((subTaskTitle, subTaskIndex) => toPdfSubTaskTitle(subTaskTitle, subTaskIndex))
    .filter((subTaskTitle) => subTaskTitle.length > 0);
  return [title, description, ...subTasks].filter((line) => line.length > 0).join('\n');
};

export const generateMissionChecklistPdf = (state: MissionState): Buffer => {
  const doc = new jsPDF() as JsPdfWithAutoTable;
  const rows = projectMissionChecklist(state);

  doc.setFontSize(22);
  doc.setTextColor(60, 60, 60);
  doc.text(MISSION_PDF_TITLE, 105, 20, { align: 'center' });

  doc.setFontSize(12);
  doc.setTextColor(100, 100, 100);
  doc.text('Date: ________________', 105, 30, { align: 'center' });

  if (rows.length > 0) {
    autoTable(doc, {
      startY: 40,
      head: [['Time', 'Mission', 'Done']],
      body: rows.map((row, index) => [
        `${row.startTime}\n|\n${row.endTime}`,
        toPdfMissionCell(row, index),
        '[ ]',
      ]),
      theme: 'grid',
      headStyles: {
        fillColor: [66, 135, 245],
        textColor: 255,
        fontSize: 12,
        halign: 'center',
        valign: 'middle',
      },
      bodyStyles: {
        fontSize: 12,
        valign: 'middle',
        cellPadding: 3,
      },
      columnStyles: {
        0: { halign: 'center', cellWidth: 30 },
        1: { halign: 'left', cellWidth: 'auto' },
        2: { halign: 'center', cellWidth: 24, fontSize: 12 },
      },
    });
  } else {
    doc.setFontSize(12);
    doc.setTextColor(80, 80, 80);
    doc.text('No missions configured for this session.', 105, 58, { align: 'center' });
  }

  const finalY = rows.length > 0 ? (doc.lastAutoTable?.finalY ?? 40) + 10 : 75;
  doc.setFontSize(10);
  doc.setTextColor(128, 128, 128);
  doc.text(MISSION_PDF_FOOTER, 105, Math.min(finalY + 10, 280), { align: 'center' });

  return Buffer.from(doc.output('arraybuffer'));
};
