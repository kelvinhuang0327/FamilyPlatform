import type { GalleryCommittedMediaRecord } from './gallery-migration/repository.js';

export interface GalleryMemoryMedia {
  readonly mediaId: string;
  readonly displayName: string;
  readonly sourceCreatedAt: number;
}

export interface GalleryOnThisDayMemory {
  readonly key: string;
  readonly type: 'on-this-day';
  readonly title: string;
  readonly description: string;
  readonly year: number;
  readonly yearsAgo: number;
  readonly media: readonly GalleryMemoryMedia[];
}

export interface GalleryAnnualMonthCount {
  readonly month: number;
  readonly count: number;
}

export interface GalleryAnnualSummary {
  readonly totalMedia: number;
  readonly firstDate: number;
  readonly lastDate: number;
  readonly monthDistribution: readonly GalleryAnnualMonthCount[];
}

export interface GalleryYearReviewMemory {
  readonly key: string;
  readonly type: 'year-review';
  readonly title: string;
  readonly description: string;
  readonly year: number;
  readonly media: readonly GalleryMemoryMedia[];
  readonly summary: GalleryAnnualSummary;
}

export type GalleryMemory = GalleryOnThisDayMemory | GalleryYearReviewMemory;

export interface GalleryMemoriesProjection {
  readonly effectiveDate: string;
  readonly onThisDay: readonly GalleryOnThisDayMemory[];
  readonly yearReviews: readonly GalleryYearReviewMemory[];
}

interface DatedMedia {
  readonly safeMedia: GalleryMemoryMedia;
  readonly epoch: number;
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

const safeDisplayName = (raw: string | undefined): string => {
  const normalized = typeof raw === 'string' ? raw.replaceAll('\\', '/') : '';
  const candidate = normalized.split('/').at(-1)?.replace(/[\u0000-\u001f\u007f]/g, '').trim() ?? '';
  if (candidate.length === 0 || candidate === '.' || candidate === '..') return 'Gallery media';
  return candidate.slice(0, 160);
};

const localDateParts = (date: Date): { year: number; month: number; day: number } => ({
  year: date.getFullYear(),
  month: date.getMonth(),
  day: date.getDate(),
});

const isValidSourceDate = (value: number | undefined): value is number => {
  if (value === undefined || !Number.isSafeInteger(value) || value < 0) return false;
  return !Number.isNaN(new Date(value).getTime());
};

const toDatedMedia = (media: GalleryCommittedMediaRecord): DatedMedia | undefined => {
  if (!isValidSourceDate(media.sourceCreatedAt)) return undefined;
  const date = new Date(media.sourceCreatedAt);
  const parts = localDateParts(date);
  return {
    safeMedia: {
      mediaId: media.mediaId,
      displayName: safeDisplayName(media.displayName),
      sourceCreatedAt: media.sourceCreatedAt,
    },
    epoch: media.sourceCreatedAt,
    ...parts,
  };
};

const compareMedia = (left: DatedMedia, right: DatedMedia): number =>
  left.epoch - right.epoch || left.safeMedia.mediaId.localeCompare(right.safeMedia.mediaId);

const formatDateParts = ({ year, month, day }: { year: number; month: number; day: number }): string =>
  `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

export function formatGalleryMemoryDate(timestamp: number): string {
  return formatDateParts(localDateParts(new Date(timestamp)));
}

export function deriveGalleryMemories(
  media: readonly GalleryCommittedMediaRecord[],
  effectiveDate: Date = new Date(),
): GalleryMemoriesProjection {
  if (!(effectiveDate instanceof Date) || Number.isNaN(effectiveDate.getTime())) {
    throw new TypeError('A valid effective Gallery Memories date is required.');
  }

  const datedMedia = media
    .map(toDatedMedia)
    .filter((item): item is DatedMedia => item !== undefined);
  const today = localDateParts(effectiveDate);

  const onThisDayByYear = new Map<number, DatedMedia[]>();
  for (const item of datedMedia) {
    if (item.month !== today.month || item.day !== today.day || item.year >= today.year) continue;
    const yearMedia = onThisDayByYear.get(item.year) ?? [];
    yearMedia.push(item);
    onThisDayByYear.set(item.year, yearMedia);
  }

  const onThisDay = Array.from(onThisDayByYear.entries())
    .sort(([leftYear], [rightYear]) => (today.year - leftYear) - (today.year - rightYear))
    .map(([year, yearMedia]) => {
      const orderedMedia = yearMedia.sort(compareMedia);
      return {
        key: `on-this-day-${year}`,
        type: 'on-this-day' as const,
        title: `${today.year - year} 年前的今天`,
        description: `${year} 年 ${today.month + 1} 月 ${today.day} 日的回憶`,
        year,
        yearsAgo: today.year - year,
        media: orderedMedia.map(item => item.safeMedia),
      };
    });

  const mediaByYear = new Map<number, DatedMedia[]>();
  for (const item of datedMedia) {
    const yearMedia = mediaByYear.get(item.year) ?? [];
    yearMedia.push(item);
    mediaByYear.set(item.year, yearMedia);
  }

  const yearReviews = Array.from(mediaByYear.entries())
    .sort(([leftYear], [rightYear]) => rightYear - leftYear)
    .map(([year, yearMedia]) => {
      const orderedMedia = yearMedia.sort(compareMedia);
      const counts = new Map<number, number>();
      for (const item of orderedMedia) {
        counts.set(item.month, (counts.get(item.month) ?? 0) + 1);
      }
      const monthDistribution = Array.from(counts.entries())
        .sort(([leftMonth], [rightMonth]) => leftMonth - rightMonth)
        .map(([month, count]) => ({ month: month + 1, count }));
      return {
        key: `year-${year}`,
        type: 'year-review' as const,
        title: `${year} 年度回顧`,
        description: `回顧 ${year} 年的精彩時刻`,
        year,
        media: orderedMedia.map(item => item.safeMedia),
        summary: {
          totalMedia: orderedMedia.length,
          firstDate: orderedMedia[0]!.epoch,
          lastDate: orderedMedia.at(-1)!.epoch,
          monthDistribution,
        },
      };
    });

  return {
    effectiveDate: formatDateParts(today),
    onThisDay,
    yearReviews,
  };
}
