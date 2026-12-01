import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { PrismaClient } from '../src/generated/sqlite-client/index.js';
import { migrateTestDatabase } from './test-database.js';

let db: PrismaClient;
let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ops-analytics-schema-'));
  db = new PrismaClient({ datasources: { db: { url: `file:${join(directory, 'test.db')}` } } });
  await migrateTestDatabase(db);
}, 20_000);
afterAll(async () => { await db?.$disconnect(); if (directory) await rm(directory, { recursive: true, force: true }); });

it('keeps one kilometre row per truck and Berlin day', async () => {
  const truck = await db.vehicle.create({ data: { vehicleNumber: '187' } });
  const row = await db.vehicleDayDistance.create({ data: { vehicleId: truck.id, day: '2026-11-30', km: 412.5, odometerStartKm: 1000, odometerEndKm: 1412.5, source: 'ODOMETER' } });
  expect(row).toMatchObject({ km: 412.5, source: 'ODOMETER' });
  await expect(db.vehicleDayDistance.create({ data: { vehicleId: truck.id, day: '2026-11-30', km: 1, source: 'TRIPS' } })).rejects.toThrow();
  await db.vehicleDayDistance.create({ data: { vehicleId: truck.id, day: '2026-12-01', km: 0, source: 'ODOMETER' } });
  expect(await db.vehicle.findUnique({ where: { id: truck.id }, include: { dayDistances: true } })).toMatchObject({ dayDistances: [{}, {}] });
});

it('keeps one standstill per truck and start, with zero tachograph time and no reason until they are known', async () => {
  const truck = await db.vehicle.create({ data: { vehicleNumber: '204' } });
  const stand = { vehicleId: truck.id, startAt: new Date('2026-11-30T10:00:00Z'), endAt: new Date('2026-11-30T10:40:00Z'), seconds: 2400, latitude: 51.5, longitude: 9.9, kind: 'UNKNOWN' };
  const stop = await db.vehicleStop.create({ data: stand });
  expect(stop).toMatchObject({ open: true, tachoBreakSec: 0, tachoRestSec: 0, tachoWorkSec: 0, tachoWaitSec: 0, tachoDriveSec: 0, reason: null, reasonByDispatcherId: null, place: null });
  await expect(db.vehicleStop.create({ data: stand })).rejects.toThrow();
  await db.vehicle.delete({ where: { id: truck.id } });
  expect(await db.vehicleStop.count()).toBe(0);
});

it('keeps one kilometre record per tour, deleted with the tour', async () => {
  const truck = await db.vehicle.create({ data: { vehicleNumber: '311' } });
  const tour = await db.tour.create({ data: { vehicleId: truck.id, orderNumber: 'A-1', status: 'ACTIVE' } });
  const row = await db.tourDistance.create({ data: { tourId: tour.id, vehicleId: truck.id, startAt: new Date('2026-11-30T05:00:00Z'), km: 196 } });
  expect(row).toMatchObject({ final: false, pointsJson: '[]', endAt: null });
  await expect(db.tourDistance.create({ data: { tourId: tour.id, vehicleId: truck.id, startAt: new Date('2026-11-30T05:00:00Z') } })).rejects.toThrow();
  expect(await db.tour.findUnique({ where: { id: tour.id }, include: { distance: true } })).toMatchObject({ distance: { km: 196 } });
  await db.tour.delete({ where: { id: tour.id } });
  expect(await db.tourDistance.count()).toBe(0);
});
