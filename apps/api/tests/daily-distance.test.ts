import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { periodOf } from '../src/services/analytics-period.js';
import { DailyDistanceService, distanceReport, kmBetween, tripKm } from '../src/services/daily-distance.js';
import type { WebfleetTrip } from '../src/services/webfleet-live.js';
import { PrismaClient } from '../src/generated/sqlite-client/index.js';
import { asAppDatabase, migrateTestDatabase } from './test-database.js';

const trip = (startAt: string, endAt: string | null, distanceKm: number | null): WebfleetTrip =>
  ({ id: startAt, objectUid: 'o1', objectNo: '187', startAt, endAt, startAddress: null, endAddress: null, distanceKm, businessTrip: true });

describe('kilometres of a day (owner, 30.11.2026)', () => {
  it('takes the odometer difference and refuses a counter that went back or jumped', () => {
    const at = (iso: string, km: number) => ({ at: new Date(iso), km });
    expect(kmBetween(at('2026-11-29T22:50:00Z', 1000), at('2026-11-30T18:00:00Z', 1412.46))).toBe(412.5);
    expect(kmBetween(at('2026-11-29T22:50:00Z', 1000), at('2026-11-29T22:50:00Z', 1000))).toBe(0);
    expect(kmBetween(at('2026-11-29T22:50:00Z', 1000), at('2026-11-30T18:00:00Z', 990))).toBeNull();
    expect(kmBetween(at('2026-11-29T22:50:00Z', 1000), at('2026-11-30T18:00:00Z', 4000))).toBeNull();
    expect(kmBetween(null, at('2026-11-30T18:00:00Z', 1000))).toBeNull();
  });

  it('splits a Webfleet trip across midnight by time', () => {
    const start = new Date('2026-11-29T23:00:00Z');
    const end = new Date('2026-11-30T23:00:00Z');
    const now = new Date('2026-11-30T20:00:00Z');
    expect(tripKm([trip('2026-11-29T22:00:00Z', '2026-11-30T00:00:00Z', 100), trip('2026-11-30T08:00:00Z', '2026-11-30T10:00:00Z', 180)], start, end, now)).toBe(230);
    expect(tripKm([trip('2026-11-28T08:00:00Z', '2026-11-28T10:00:00Z', 180)], start, end, now)).toBeNull();
    expect(tripKm([trip('2026-11-30T08:00:00Z', '2026-11-30T10:00:00Z', null)], start, end, now)).toBeNull();
  });
});

describe('daily kilometres from the stored GPS', () => {
  let directory: string;
  let db: PrismaClient;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ops-daily-km-'));
    db = new PrismaClient({ datasources: { db: { url: `file:${join(directory, 'test.db')}` } } });
    await migrateTestDatabase(db);
  });
  afterEach(async () => { await db.$disconnect(); await rm(directory, { recursive: true, force: true }); });

  async function truck(number: string, readings: Array<[string, number | null]>) {
    const vehicle = await db.vehicle.create({ data: { vehicleNumber: number } });
    await db.vehicleIntegration.create({ data: { vehicleId: vehicle.id, provider: 'WEBFLEET', externalId: `uid-${number}`, externalNumber: number, status: 'ACTIVE' } });
    await db.vehicleTelemetry.createMany({ data: readings.map(([at, km]) => ({
      vehicleId: vehicle.id, provider: 'WEBFLEET', externalId: `uid-${number}`, latitude: 51.5, longitude: 9.9, recordedAt: new Date(at), receivedAt: new Date(at),
      rawJson: JSON.stringify(km === null ? { standstill: false } : { odometerKm: km })
    })) });
    return vehicle;
  }

  it('counts each Berlin day from the readings at its ends, a standing day as 0 and never twice', async () => {
    const now = new Date('2026-11-30T15:00:00Z');
    const moving = await truck('187', [
      ['2026-11-28T09:00:00Z', 1000], ['2026-11-28T22:30:00Z', 1300],
      // Berlin day 29.11 begins 28.11 23:00 UTC: this reading already belongs to it.
      ['2026-11-28T23:30:00Z', 1320], ['2026-11-29T12:00:00Z', 1700], ['2026-11-29T12:05:00Z', null],
      ['2026-11-30T07:00:00Z', 1710], ['2026-11-30T14:00:00Z', 1950]
    ]);
    const parked = await truck('204', [['2026-11-27T10:00:00Z', 5000]]);
    const service = new DailyDistanceService(asAppDatabase(db), () => [], 5);
    await service.run(now, true);
    const rows = await db.vehicleDayDistance.findMany({ orderBy: [{ vehicleId: 'asc' }, { day: 'asc' }] });
    const of = (id: string) => rows.filter((row) => row.vehicleId === id).map((row) => [row.day, row.km, row.source]);
    expect(of(moving.id)).toEqual([['2026-11-28', 300, 'ODOMETER'], ['2026-11-29', 400, 'ODOMETER'], ['2026-11-30', 250, 'ODOMETER']]);
    expect(of(parked.id)).toEqual([['2026-11-27', 0, 'ODOMETER'], ['2026-11-28', 0, 'ODOMETER'], ['2026-11-29', 0, 'ODOMETER'], ['2026-11-30', 0, 'ODOMETER']]);

    await service.run(new Date('2026-11-30T15:20:00Z'), true);
    expect(await db.vehicleDayDistance.count()).toBe(rows.length);
    expect(await service.today(moving.id, now)).toEqual({ km: 250, source: 'ODOMETER' });
  });

  it('falls back to the Webfleet trips when the unit sends no odometer', async () => {
    const now = new Date('2026-11-30T15:00:00Z');
    const vehicle = await truck('311', [['2026-11-30T07:00:00Z', null], ['2026-11-30T14:00:00Z', null]]);
    const service = new DailyDistanceService(asAppDatabase(db), (uid) => uid === 'uid-311' ? [trip('2026-11-30T07:00:00Z', '2026-11-30T09:00:00Z', 140.4)] : [], 2);
    await service.run(now, true);
    expect(await db.vehicleDayDistance.findMany({ where: { vehicleId: vehicle.id }, select: { day: true, km: true, source: true } })).toEqual([{ day: '2026-11-30', km: 140.4, source: 'TRIPS' }]);
  });

  it('reports trucks × days with totals and the average over driving days', async () => {
    const a = await db.vehicle.create({ data: { vehicleNumber: '12', licensePlate: 'NOM-FX 12' } });
    const b = await db.vehicle.create({ data: { vehicleNumber: '9' } });
    await db.vehicleDayDistance.createMany({ data: [
      { vehicleId: a.id, day: '2026-11-29', km: 400, source: 'ODOMETER' }, { vehicleId: a.id, day: '2026-11-30', km: 0, source: 'ODOMETER' },
      { vehicleId: b.id, day: '2026-11-30', km: 120.5, source: 'TRIPS' }
    ] });
    const report = await distanceReport(asAppDatabase(db), periodOf({ from: '2026-11-29', to: '2026-11-30' }), new Date('2026-11-30T15:00:00Z'));
    expect(report.vehicles.map((row) => [row.vehicleNumber, row.totalKm, row.drivingDays, row.averageKm])).toEqual([['9', 120.5, 1, 121], ['12', 400, 1, 400]]);
    expect(report.vehicles[0]!.days).toEqual({ '2026-11-29': null, '2026-11-30': { km: 120.5, source: 'TRIPS' } });
    expect(report.totals).toEqual({ km: 520.5, byDay: { '2026-11-29': 400, '2026-11-30': 120.5 } });
    expect(report.todayAsOf).not.toBeNull();
  });
});
