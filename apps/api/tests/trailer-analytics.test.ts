import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { daysTouched, periodOf } from '../src/services/analytics-period.js';
import { trailerReport } from '../src/services/trailer-analytics.js';
import { searchAnalytics, trailerAnalytics } from '../src/services/analytics-search.js';
import { gofxTrailerOf, trailerOf, yardTrailerOf } from '../src/services/trailer-plates.js';
import { PrismaClient } from '../src/generated/sqlite-client/index.js';
import { asAppDatabase, migrateTestDatabase } from './test-database.js';

describe('GÖ-FX trailer plates (owner, 30.11.2026)', () => {
  it('reads our trailer however the Auftrag or the dispatcher wrote it', () => {
    expect(gofxTrailerOf('GÖ-FX 123')).toBe('GÖ-FX 123');
    expect(gofxTrailerOf('GOE FX123')).toBe('GÖ-FX 123');
    expect(gofxTrailerOf('gö fx 12')).toBe('GÖ-FX 12');
    expect(gofxTrailerOf('GO-FX-4567')).toBe('GÖ-FX 4567');
    expect(gofxTrailerOf('Trailer GÖ-FX 512 / Kühler')).toBe('GÖ-FX 512');
    expect(gofxTrailerOf('GÖ-FX 88H')).toBe('GÖ-FX 88H');
  });

  it('leaves out every other plate', () => {
    expect(gofxTrailerOf('GÖ-AB 1')).toBeNull();
    expect(gofxTrailerOf('Z-S3153')).toBeNull();
    expect(gofxTrailerOf('NOM-FX 12')).toBeNull();
    expect(gofxTrailerOf('GÖ-FX')).toBeNull();
    expect(gofxTrailerOf('GÖ-FX 12345')).toBeNull();
    expect(gofxTrailerOf(null)).toBeNull();
    expect(gofxTrailerOf('')).toBeNull();
  });
});

describe('report period', () => {
  it('is the last seven Berlin days by default and refuses a reversed or too long one', () => {
    const period = periodOf({}, new Date('2026-11-30T10:00:00Z'));
    expect(period.from).toBe('2026-11-24');
    expect(period.days).toHaveLength(7);
    expect(period.start.toISOString()).toBe('2026-11-23T23:00:00.000Z');
    expect(period.end.toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(() => periodOf({ from: '2026-11-30', to: '2026-11-01' })).toThrow();
    expect(() => periodOf({ from: '2025-01-01', to: '2026-11-30' })).toThrow();
  });

  it('counts the Berlin days a tour touches inside the period', () => {
    const period = periodOf({ from: '2026-11-24', to: '2026-11-30' });
    expect(daysTouched(new Date('2026-11-23T22:30:00Z'), new Date('2026-11-25T08:00:00Z'), period)).toEqual(['2026-11-24', '2026-11-25']);
    expect(daysTouched(new Date('2026-11-20T08:00:00Z'), new Date('2026-11-22T08:00:00Z'), period)).toEqual([]);
  });
});

describe('trailer report', () => {
  let directory: string;
  let db: PrismaClient;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ops-trailers-'));
    db = new PrismaClient({ datasources: { db: { url: `file:${join(directory, 'test.db')}` } } });
    await migrateTestDatabase(db);
  });
  afterEach(async () => { await db.$disconnect(); await rm(directory, { recursive: true, force: true }); });

  const tour = (vehicleId: string, orderNumber: string, trailerPlate: string | null, start: string, end: string | null, status = 'COMPLETED') =>
    db.tour.create({ data: { vehicleId, orderNumber, trailerPlate, status, actualStartAt: new Date(start), completedAt: end ? new Date(end) : null } });

  it('lists each of our trailers with its tours, days and trucks, and shows what stayed out', async () => {
    const a = await db.vehicle.create({ data: { vehicleNumber: '187', currentTrailerPlate: 'GOE FX 12' } });
    const b = await db.vehicle.create({ data: { vehicleNumber: '204' } });
    await tour(a.id, 'A-1', 'GÖ-FX 12', '2026-11-24T06:00:00Z', '2026-11-25T15:00:00Z');
    await tour(a.id, 'A-2', 'gö fx 12', '2026-11-26T06:00:00Z', '2026-11-26T15:00:00Z');
    await tour(b.id, 'B-1', 'GÖ-FX 12', '2026-11-27T06:00:00Z', null, 'ACTIVE');
    await tour(b.id, 'B-2', 'GÖ-FX 40', '2026-11-28T06:00:00Z', '2026-11-28T12:00:00Z');
    await tour(b.id, 'B-3', 'GÖ-FX 99', '2026-11-28T13:00:00Z', null, 'CANCELLED');
    await tour(b.id, 'B-4', 'Z-S3153', '2026-11-29T06:00:00Z', '2026-11-29T12:00:00Z');
    await tour(b.id, 'B-5', null, '2026-11-29T13:00:00Z', '2026-11-29T18:00:00Z');
    await tour(a.id, 'OLD', 'GÖ-FX 7', '2026-10-01T06:00:00Z', '2026-10-01T12:00:00Z');

    const report = await trailerReport(asAppDatabase(db), periodOf({ from: '2026-11-24', to: '2026-11-30' }), new Date('2026-11-30T12:00:00Z'));
    expect(report.trailers.map((item) => [item.trailer, item.own])).toEqual([['GÖ-FX 12', true], ['GÖ-FX 40', true], ['Z-S3153', false]]);
    const twelve = report.trailers[0]!;
    expect(twelve.tours).toBe(3);
    expect(twelve.days).toBe(7);
    expect(twelve.vehicles.map((item) => [item.vehicleNumber, item.tours])).toEqual([['187', 2], ['204', 1]]);
    expect(twelve.currentVehicle?.vehicleNumber).toBe('187');
    expect(twelve.orders).toEqual(['A-1', 'A-2', 'B-1']);
    expect(twelve.lastUse).toMatchObject({ active: true, vehicleNumber: '204', orderNumber: 'B-1' });
    expect(report.trailers[2]!.lastUse).toMatchObject({ at: '2026-11-29T12:00:00.000Z', active: false, vehicleNumber: '204', orderNumber: 'B-4' });
    expect(report.other).toEqual({ total: 1, withoutTrailer: 1, otherTrailer: 0 });
    expect(report.idle.map((item) => [item.trailer, item.lastVehicleNumber, item.lastAt])).toEqual([['GÖ-FX 7', '187', '2026-10-01T12:00:00.000Z']]);
  });
});

describe('every other trailer (owner, 11.12.2026)', () => {
  it('reads any plate as one trailer however it is spelt, and nothing from text without a number', () => {
    expect(trailerOf('Z-S3153')).toEqual({ key: 'ZS3153', label: 'Z-S3153', own: false });
    expect(trailerOf('z-s 3153')?.key).toBe('ZS3153');
    expect(trailerOf('Trailer WOB-AB 123 / Plane')?.label).toBe('WOB-AB 123');
    expect(trailerOf('M1492')?.label).toBe('M1492');
    expect(trailerOf('PO 12345')?.key).toBe('PO12345');
    expect(trailerOf('477339')?.label).toBe('477339');
    expect(trailerOf('GOE FX12')).toEqual({ key: 'GOEFX12', label: 'GÖ-FX 12', own: true });
    expect(trailerOf('Plane')).toBeNull();
    expect(trailerOf('–')).toBeNull();
    expect(trailerOf(null)).toBeNull();
    expect(yardTrailerOf('Rampe 4\nСмена прицепа в Trailer Yard: взять M1492')?.label).toBe('M1492');
    expect(yardTrailerOf('Смена прицепа в Trailer Yard: оставить прицеп M1492')).toBeNull();
  });

  let directory: string;
  let db: PrismaClient;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ops-trailers-all-'));
    db = new PrismaClient({ datasources: { db: { url: `file:${join(directory, 'test.db')}` } } });
    await migrateTestDatabase(db);
  });
  afterEach(async () => { await db.$disconnect(); await rm(directory, { recursive: true, force: true }); });

  const stop = (sequence: number, city: string, arrivedAt: string | null, completedAt: string | null, instructions: string | null = null) =>
    ({ sequence, type: sequence === 1 ? 'LOAD' : 'UNLOAD', address: `Hauptstraße ${sequence}, ${city}`, city, latitude: 51, longitude: 10, instructions,
      arrivedAt: arrivedAt ? new Date(arrivedAt) : null, completedAt: completedAt ? new Date(completedAt) : null });

  it('gives each trailer the exact time it was last used, the truck, the Auftrag and the place', async () => {
    const truck = await db.vehicle.create({ data: { vehicleNumber: '12', currentTrailerPlate: 'z-s 3153' } });
    await db.tour.create({ data: { vehicleId: truck.id, orderNumber: '20570001', trailerPlate: 'Z-S3153', status: 'COMPLETED', actualStartAt: new Date('2026-12-08T05:00:00Z'), completedAt: new Date('2026-12-08T15:00:00Z'),
      stops: { create: [stop(1, 'Zwickau', '2026-12-08T06:00:00Z', '2026-12-08T07:10:00Z'), stop(2, 'Borken', '2026-12-08T13:05:00Z', '2026-12-08T14:32:00Z')] } } });
    // The truck picks up M1492 at the Trailer Yard; that trailer is used from the yard on.
    await db.tour.create({ data: { vehicleId: truck.id, orderNumber: '20570040', trailerPlate: 'z-s 3153', status: 'COMPLETED', actualStartAt: new Date('2026-12-09T05:00:00Z'), completedAt: new Date('2026-12-09T16:00:00Z'),
      stops: { create: [stop(1, 'Zwickau', '2026-12-09T06:00:00Z', '2026-12-09T06:40:00Z', 'Смена прицепа в Trailer Yard: взять M1492'), stop(2, 'Espelkamp', '2026-12-09T14:00:00Z', '2026-12-09T15:47:00Z')] } } });
    await db.tour.create({ data: { vehicleId: truck.id, orderNumber: '20570099', trailerPlate: 'Z-S3153', status: 'ACTIVE', actualStartAt: new Date('2026-12-10T05:00:00Z'),
      stops: { create: [stop(1, 'Kassel', '2026-12-10T06:00:00Z', '2026-12-10T07:00:00Z'), stop(2, 'Hamburg', null, null)] } } });
    await db.tour.create({ data: { vehicleId: truck.id, orderNumber: 'OLD-1', trailerPlate: 'HM-TR 77', status: 'COMPLETED', actualStartAt: new Date('2026-11-02T05:00:00Z'), completedAt: new Date('2026-11-02T13:00:00Z'),
      stops: { create: [stop(1, 'Hameln', '2026-11-02T06:00:00Z', '2026-11-02T12:58:00Z')] } } });
    await db.tour.create({ data: { vehicleId: truck.id, orderNumber: 'PLAN-1', trailerPlate: 'HM-TR 77', status: 'QUEUED', plannedStartAt: new Date('2026-12-12T05:00:00Z') } });
    const app = asAppDatabase(db);
    const now = new Date('2026-12-10T12:00:00Z');

    const report = await trailerReport(app, periodOf({ from: '2026-12-08', to: '2026-12-10' }), now);
    const byName = new Map(report.trailers.map((item) => [item.trailer, item]));
    expect([...byName.keys()].sort()).toEqual(['M1492', 'Z-S3153']);
    expect(byName.get('Z-S3153')).toMatchObject({ own: false, tours: 3, currentVehicle: { vehicleNumber: '12' }, lastUse: { active: true, orderNumber: '20570099', place: 'Kassel' } });
    expect(byName.get('M1492')).toMatchObject({ tours: 1, usedDays: ['2026-12-09'], lastUse: { at: '2026-12-09T15:47:00.000Z', active: false, vehicleNumber: '12', orderNumber: '20570040', place: 'Espelkamp' } });
    expect(report.idle).toEqual([expect.objectContaining({ trailer: 'HM-TR 77', own: false, lastAt: '2026-11-02T12:58:00.000Z', idleDays: 37, lastUse: expect.objectContaining({ orderNumber: 'OLD-1', place: 'Hameln' }) })]);

    // A trailer on a running tour is on that truck even when nobody wrote it on the truck.
    await db.vehicle.update({ where: { id: truck.id }, data: { currentTrailerPlate: null } });
    const running = await trailerReport(app, periodOf({ from: '2026-12-08', to: '2026-12-10' }), now);
    expect(running.trailers.find((item) => item.trailer === 'Z-S3153')?.currentVehicle).toMatchObject({ vehicleNumber: '12' });
    expect(running.trailers.find((item) => item.trailer === 'M1492')?.currentVehicle).toBeNull();

    // A finished period still shows when the trailer was used last after it.
    const before = await trailerReport(app, periodOf({ from: '2026-12-08', to: '2026-12-08' }), now);
    expect(before.trailers.map((item) => [item.trailer, item.lastUse.orderNumber])).toEqual([['Z-S3153', '20570099']]);

    expect((await searchAnalytics(app, 'zs3153')).map((item) => [item.type, item.id, item.detail])).toEqual([['trailer', 'Z-S3153', 'прицеп']]);
    expect((await searchAnalytics(app, 'm1492')).map((item) => [item.type, item.id])).toEqual([['trailer', 'M1492']]);
    const page = await trailerAnalytics(app, 'm 1492', periodOf({ from: '2026-12-08', to: '2026-12-10' }), now);
    expect(page).toMatchObject({ trailer: 'M1492', own: false, usedDays: ['2026-12-09'] });
    expect(page!.tours.map((tour) => tour.orderNumber)).toEqual(['20570040']);
  });
});

describe('GET /analytics/trailers', () => {
  const apps: Array<Awaited<ReturnType<typeof buildApp>>> = [];
  afterAll(async () => { await Promise.all(apps.map((app) => app.close())); });

  it('needs a dispatcher session and checks the dates before reading', async () => {
    const secured = await buildApp({ auth: { origins: ['http://localhost:5173'], dispatcherPasswordHash: 'scrypt:' + '0'.repeat(32) + ':' + '0'.repeat(128), secret: 's'.repeat(40) } });
    apps.push(secured);
    expect((await secured.inject({ method: 'GET', url: '/analytics/trailers' })).statusCode).toBe(401);
    const open = await buildApp({ auth: { disabled: true } });
    apps.push(open);
    expect((await open.inject({ method: 'GET', url: '/analytics/trailers?from=30.11.2026' })).statusCode).toBe(400);
    expect((await open.inject({ method: 'GET', url: '/analytics/trailers?from=2026-11-30&to=2026-11-01' })).statusCode).toBe(400);
  });
});
