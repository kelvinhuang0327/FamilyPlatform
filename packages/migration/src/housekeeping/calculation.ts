import type {
  HousekeepingCleaningType,
  HousekeepingRecordV2,
  HousekeepingSettingsV2,
} from '../family-platform-v2/housekeeping.js';

export type HousekeepingBonusSource = 'roomBonusConfig' | 'defaultRate' | 'bonusPerRoom';

export interface HousekeepingRoomBonusCalculation {
  readonly roomNumber: string;
  readonly cleaningType: HousekeepingCleaningType;
  readonly amount: number;
  readonly source: HousekeepingBonusSource;
}

export interface HousekeepingBonusCalculation {
  readonly rooms: readonly HousekeepingRoomBonusCalculation[];
  readonly grossBonus: number;
  readonly standardCheckoutCount: number;
  readonly standardRate: number;
  readonly standardDeduction: number;
  readonly netBonus: number;
}

type LegacyRateField = 'checkout' | 'vacant' | 'stay' | 'stayDeep' | 'stayBedding' | 'public';

const legacyRateFieldFor = (cleaningType: HousekeepingCleaningType): LegacyRateField | undefined => {
  switch (cleaningType) {
    case 'checkout':
      return 'checkout';
    case 'vacant':
      return 'vacant';
    case 'stay':
      return 'stay';
    case 'stay_deep':
      return 'stayDeep';
    case 'stay_bedding':
      return 'stayBedding';
    case 'public':
      return 'public';
    case 'simple_stay':
    case 'maintenance':
      return undefined;
  }
};

const amountForRoom = (
  room: HousekeepingRecordV2['rooms'][number],
  settings: HousekeepingSettingsV2,
): HousekeepingRoomBonusCalculation => {
  const roomConfig = settings.roomBonusConfigs.find(config => config.roomNumber === room.roomNumber);
  const rateField = legacyRateFieldFor(room.cleaningType);

  if (roomConfig !== undefined) {
    return {
      roomNumber: room.roomNumber,
      cleaningType: room.cleaningType,
      amount: rateField === undefined ? 0 : roomConfig[rateField],
      source: 'roomBonusConfig',
    };
  }

  if (settings.defaultRates !== undefined) {
    return {
      roomNumber: room.roomNumber,
      cleaningType: room.cleaningType,
      amount: rateField === undefined ? 0 : settings.defaultRates[rateField],
      source: 'defaultRate',
    };
  }

  return {
    roomNumber: room.roomNumber,
    cleaningType: room.cleaningType,
    amount: settings.bonusPerRoom,
    source: 'bonusPerRoom',
  };
};

export const calculateHousekeepingBonus = ({
  record,
  settings,
}: {
  readonly record: Pick<HousekeepingRecordV2, 'rooms'>;
  readonly settings: HousekeepingSettingsV2;
}): HousekeepingBonusCalculation => {
  const rooms = record.rooms.map(room => amountForRoom(room, settings));
  const grossBonus = rooms.reduce((total, room) => total + room.amount, 0);
  // Preserve the legacy truthy defaults used by DailyStatsPage for these two values.
  const standardCheckoutCount = settings.standardCheckoutCount || 12;
  const standardRate = settings.defaultRates?.checkout || 125;
  const standardDeduction = standardCheckoutCount * standardRate;

  return {
    rooms,
    grossBonus,
    standardCheckoutCount,
    standardRate,
    standardDeduction,
    netBonus: Math.max(0, grossBonus - standardDeduction),
  };
};
