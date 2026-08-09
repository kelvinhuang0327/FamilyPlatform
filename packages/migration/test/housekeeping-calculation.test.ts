import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateHousekeepingBonus,
  type HousekeepingRecordV2,
  type HousekeepingSettingsV2,
} from '../src/index.js';

const room = (
  roomNumber: string,
  cleaningType: HousekeepingRecordV2['rooms'][number]['cleaningType'],
): HousekeepingRecordV2['rooms'][number] => ({
  no: roomNumber,
  roomNumber,
  disinfectionTime: '',
  entryTime: '',
  exitTime: '',
  pillowcase: 0,
  bedSheet: 0,
  duvetCover: 0,
  largeTowel: 0,
  mediumTowel: 0,
  footCloth: 0,
  blanket: 0,
  audited: false,
  cleaningType,
});

const settings: HousekeepingSettingsV2 = {
  baseRate: 150,
  bonusPerRoom: 150,
  defaultRates: {
    checkout: 100,
    vacant: 40,
    stay: 25,
    stayDeep: 20,
    stayBedding: 15,
    public: 10,
  },
  roomBonusConfigs: [{
    roomNumber: '101',
    checkout: 200,
    vacant: 80,
    stay: 50,
    stayDeep: 40,
    stayBedding: 30,
    public: 20,
  }],
  roomTypes: [],
  roomMapping: {},
  standardCheckoutCount: 2,
};

const record = {
  rooms: [
    room('101', 'checkout'),
    room('102', 'checkout'),
    room('102', 'stay'),
    room('103', 'simple_stay'),
  ],
};

describe('Housekeeping legacy rate calculation', () => {
  test('uses room-specific rates before defaults and applies the standard deduction', () => {
    const result = calculateHousekeepingBonus({ record, settings });

    assert.deepEqual(result.rooms.map(item => ({
      roomNumber: item.roomNumber,
      amount: item.amount,
      source: item.source,
    })), [
      { roomNumber: '101', amount: 200, source: 'roomBonusConfig' },
      { roomNumber: '102', amount: 100, source: 'defaultRate' },
      { roomNumber: '102', amount: 25, source: 'defaultRate' },
      { roomNumber: '103', amount: 0, source: 'defaultRate' },
    ]);
    assert.equal(result.grossBonus, 325);
    assert.equal(result.standardCheckoutCount, 2);
    assert.equal(result.standardRate, 100);
    assert.equal(result.standardDeduction, 200);
    assert.equal(result.netBonus, 125);
  });

  test('is deterministic for identical canonical record and settings inputs', () => {
    const first = calculateHousekeepingBonus({ record, settings });
    const second = calculateHousekeepingBonus({
      record: structuredClone(record),
      settings: structuredClone(settings),
    });

    assert.deepEqual(second, first);
  });

  test('preserves legacy truthy defaults for zero checkout configuration', () => {
    const result = calculateHousekeepingBonus({
      record: { rooms: [room('101', 'checkout')] },
      settings: {
        ...settings,
        defaultRates: { ...settings.defaultRates, checkout: 0 },
        standardCheckoutCount: 0,
      },
    });

    assert.equal(result.standardCheckoutCount, 12);
    assert.equal(result.standardRate, 125);
    assert.equal(result.standardDeduction, 1500);
    assert.equal(result.netBonus, 0);
  });

  test('uses bonusPerRoom and the legacy standard-rate fallback when default rates are absent', () => {
    const settingsWithoutDefaultRates = { ...settings, defaultRates: undefined } as unknown as HousekeepingSettingsV2;
    const result = calculateHousekeepingBonus({
      record: { rooms: [room('999', 'checkout')] },
      settings: settingsWithoutDefaultRates,
    });

    assert.equal(result.rooms[0]?.amount, 150);
    assert.equal(result.rooms[0]?.source, 'bonusPerRoom');
    assert.equal(result.standardRate, 125);
    assert.equal(result.standardDeduction, 250);
    assert.equal(result.netBonus, 0);
  });
});
