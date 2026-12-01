import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { daysTouched, periodOf } from '../src/services/analytics-period.js';
import { trailerReport } from '../src/services/trailer-analytics.js';
import { gofxTrailerOf } from '../src/services/trailer-plates.js';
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

    const report = await trailerReport(asAppDatabase(db), periodOf({ from: '2026-11-24', to: '2026-11-30' }), new Date('2026-11-27T12:00:00Z'));
    expect(report.trailers.map((item) => item.trailer)).toEqual(['GÖ-FX 12', 'GÖ-FX 40']);
    const twelve = report.trailers[0]!;
    expect(twelve.tours).toBe(3);
    expect(twelve.days).toBe(4);
    expect(twelve.vehicles.map((item) => [item.vehicleNumber, item.tours])).toEqual([['187', 2], ['204', 1]]);
    expect(twelve.currentVehicle?.vehicleNumber).toBe('187');
    expect(twelve.orders).toEqual(['A-1', 'A-2', 'B-1']);
    expect(report.other).toEqual({ total: 2, withoutTrailer: 1, otherTrailer: 1 });
    expect(report.idle.map((item) => [item.trailer, item.lastVehicleNumber])).toEqual([['GÖ-FX 7', '187']]);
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
