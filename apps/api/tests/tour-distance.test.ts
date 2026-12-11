import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { periodOf } from '../src/services/analytics-period.js';
import { searchAnalytics, searchKey, tourAnalytics, trailerAnalytics, vehicleAnalytics } from '../src/services/analytics-search.js';
import { legKms, TourDistanceService, tourKm, tourSpan } from '../src/services/tour-distance.js';
import { PrismaClient } from '../src/generated/sqlite-client/index.js';
import { asAppDatabase, migrateTestDatabase } from './test-database.js';

const at = (hhmm: string, day = '30') => new Date(`2026-11-${day}T${hhmm}:00Z`);

describe('kilometres of a tour (owner, 30.11.2026)', () => {
  it('runs from the arrival at the first stop to the completion of the last', () => {
    const stops = [{ id: 'a', arrivedAt: at('05:00'), completedAt: at('05:40') }, { id: 'b', arrivedAt: at('09:10'), completedAt: null }];
    expect(tourSpan({ status: 'ACTIVE', actualStartAt: at('05:40'), completedAt: null }, stops)).toEqual({ start: at('05:00'), end: null });
    expect(tourSpan({ status: 'COMPLETED', actualStartAt: at('05:40'), completedAt: at('12:00') }, [stops[0]!, { ...stops[1]!, completedAt: at('11:30') }])).toEqual({ start: at('05:00'), end: at('11:30') });
    expect(tourSpan({ status: 'ACTIVE', actualStartAt: null, completedAt: null }, [{ id: 'a', arrivedAt: null, completedAt: null }])).toBeNull();
  });

  it('refuses a counter that went back or jumped further than a truck drives', () => {
    expect(tourKm({ at: at('05:00'), km: 1000 }, { at: at('11:00'), km: 1196.04 })).toBe(196);
    expect(tourKm({ at: at('05:00'), km: 1000 }, { at: at('11:00'), km: 990 })).toBeNull();
    expect(tourKm({ at: at('05:00'), km: 1000 }, { at: at('11:00'), km: 3000 })).toBeNull();
    expect(tourKm({ at: at('05:00', '28'), km: 1000 }, { at: at('11:00', '30'), km: 3000 })).toBe(2000);
  });

  it('gives the kilometres between stops from the odometer at each one', () => {
    const stops = [{ id: 'a', arrivedAt: null, completedAt: null }, { id: 'b', arrivedAt: null, completedAt: null }, { id: 'c', arrivedAt: null, completedAt: null }];
    expect(legKms(stops, [{ stopId: 'a', arrivedKm: 1000, completedKm: 1001 }, { stopId: 'b', arrivedKm: 1049, completedKm: 1050 }, { stopId: 'c', arrivedKm: null, completedKm: null }])).toEqual([48, null]);
  });

  it('finds the same key in every spelling', () => {
    expect(searchKey('GÖ-FX 503')).toBe('gofx503');
    expect(searchKey('goe fx503')).toBe('gofx503');
    expect(searchKey(' LKW 187 ')).toBe('lkw187');
  });
});

describe('tour kilometres and search on the database', () => {
  let directory: string;
  let db: PrismaClient;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ops-tour-km-'));
    db = new PrismaClient({ datasources: { db: { url: `file:${join(directory, 'test.db')}` } } });
    await migrateTestDatabase(db);
  });
  afterEach(async () => { await db.$disconnect(); await rm(directory, { recursive: true, force: true }); });

  async function setup() {
    const anna = await db.dispatcher.create({ data: { login: 'anna', displayName: 'Anna Demo', passwordHash: 'x' } });
    const vehicle = await db.vehicle.create({ data: { vehicleNumber: '187', licensePlate: 'GÖ-FX 187', currentTrailerPlate: 'GOE FX 503', assignedDispatcherId: anna.id } });
    const customer = await db.customer.create({ data: { name: 'Muster Werke', slug: 'MUSTER' } });
    const tour = await db.tour.create({ data: { vehicleId: vehicle.id, orderNumber: '71125151', trailerPlate: 'GÖ-FX 503', status: 'ACTIVE', customerId: customer.id, actualStartAt: at('05:38'), stops: { create: [
      { sequence: 1, type: 'LOAD', company: 'Lager', city: 'Göttingen', address: 'Lager Göttingen', latitude: 51.5, longitude: 9.9, appointmentAt: at('05:00'), arrivedAt: at('04:52'), completedAt: at('05:38') },
      { sequence: 2, type: 'UNLOAD', company: 'Werk', city: 'Kassel', address: 'Werk Kassel', latitude: 51.3, longitude: 9.5, appointmentAt: at('09:00'), arrivedAt: at('09:10') },
      { sequence: 3, type: 'UNLOAD', city: 'Erfurt', address: 'Erfurt', latitude: 50.9, longitude: 11.0, appointmentAt: at('15:00') }
    ] } }, include: { stops: { orderBy: { sequence: 'asc' } } } });
    const readings: Array<[string, number]> = [['04:40', 10_000], ['04:51', 10_004], ['05:30', 10_004], ['07:00', 10_030], ['09:09', 10_052], ['11:00', 10_052], ['12:00', 10_120]];
    await db.vehicleTelemetry.createMany({ data: readings.map(([time, km]) => ({ vehicleId: vehicle.id, provider: 'WEBFLEET', externalId: 'uid-187', latitude: 51, longitude: 9.7, recordedAt: at(time), receivedAt: at(time), rawJson: JSON.stringify({ odometerKm: km }) })) });
    return { vehicle, tour, anna };
  }

  it('counts a running tour, keeps its readings and closes it once done', async () => {
    const { vehicle, tour } = await setup();
    const service = new TourDistanceService(asAppDatabase(db), 5);
    await service.run(at('12:05'), true);
    let row = await db.tourDistance.findUniqueOrThrow({ where: { tourId: tour.id } });
    expect(row).toMatchObject({ km: 116, startOdometerKm: 10_004, endOdometerKm: 10_120, final: false });
    expect(JSON.parse(row.pointsJson)).toEqual([
      { stopId: tour.stops[0]!.id, arrivedKm: 10_004, completedKm: 10_004 },
      { stopId: tour.stops[1]!.id, arrivedKm: 10_052, completedKm: null },
      { stopId: tour.stops[2]!.id, arrivedKm: null, completedKm: null }
    ]);

    await db.stop.update({ where: { id: tour.stops[1]!.id }, data: { completedAt: at('11:30') } });
    await db.stop.update({ where: { id: tour.stops[2]!.id }, data: { arrivedAt: at('14:40'), completedAt: at('15:20') } });
    await db.tour.update({ where: { id: tour.id }, data: { status: 'COMPLETED', completedAt: at('15:20') } });
    await db.vehicleTelemetry.create({ data: { vehicleId: vehicle.id, provider: 'WEBFLEET', externalId: 'uid-187', latitude: 50.9, longitude: 11, recordedAt: at('14:39'), receivedAt: at('14:39'), rawJson: JSON.stringify({ odometerKm: 10_196 }) } });
    await service.run(at('15:30'), true);
    row = await db.tourDistance.findUniqueOrThrow({ where: { tourId: tour.id } });
    expect(row).toMatchObject({ km: 192, final: true, endAt: at('15:20') });

    // The GPS is deleted after 5 days: the tour keeps its kilometres and is not counted again.
    await db.vehicleTelemetry.deleteMany();
    await service.run(at('16:00'), true);
    expect(await db.tourDistance.findUniqueOrThrow({ where: { tourId: tour.id } })).toMatchObject({ km: 192, final: true });
  });

  it('finds a truck, an Auftrag and a trailer, and gives each its page', async () => {
    const { vehicle, tour } = await setup();
    await new TourDistanceService(asAppDatabase(db), 5).run(at('12:05'), true);
    await db.vehicleStop.create({ data: { vehicleId: vehicle.id, startAt: at('06:10'), endAt: at('07:45'), seconds: 5700, latitude: 51.3, longitude: 9.5, kind: 'UNKNOWN', open: false, place: 'Industriestraße 4, Kassel' } });
    await db.vehicleDayDistance.create({ data: { vehicleId: vehicle.id, day: '2026-11-30', km: 116, source: 'ODOMETER' } });
    const app = asAppDatabase(db);

    expect((await searchAnalytics(app, '187')).map((item) => [item.type, item.label])).toEqual([['vehicle', 'LKW 187']]);
    expect((await searchAnalytics(app, '7112515')).map((item) => [item.type, item.label])).toEqual([['tour', '71125151']]);
    expect((await searchAnalytics(app, 'goe fx 503')).map((item) => [item.type, item.id])).toEqual([['trailer', 'GÖ-FX 503']]);
    expect(await searchAnalytics(app, '  ')).toEqual([]);

    const period = periodOf({ from: '2026-11-30', to: '2026-11-30' }, at('12:05'));
    const truck = await vehicleAnalytics(app, vehicle.id, period, at('12:05'));
    expect(truck).toMatchObject({ vehicle: { vehicleNumber: '187', dispatcher: 'Anna Demo', currentTrailer: 'GÖ-FX 503' }, km: { totalKm: 116, drivingDays: 1 }, trailers: ['GÖ-FX 503'] });
    expect(truck!.tours[0]).toMatchObject({ orderNumber: '71125151', km: 116, route: 'Göttingen → Kassel → Erfurt', lateMinutes: 10 });
    expect(truck!.stops.list).toHaveLength(1);

    const page = await tourAnalytics(app, tour.id, at('12:05'));
    expect(page).toMatchObject({ orderNumber: '71125151', customer: 'Muster Werke', km: 116, lateMinutes: 10, standingSeconds: 5700, unexplainedSeconds: 5700 });
    expect(page!.points.map((point) => [point.state, point.lateMinutes, point.leg?.km ?? null])).toEqual([['DONE', -8, 48], ['CURRENT', 10, null], ['PLANNED', null, null]]);
    expect(page!.points[0]!.leg!.stops).toEqual([{ kind: 'UNKNOWN', seconds: 5700, place: 'Industriestraße 4, Kassel', reason: null }]);

    const trailer = await trailerAnalytics(app, 'GÖ-FX 503', period, at('12:05'));
    expect(trailer).toMatchObject({ trailer: 'GÖ-FX 503', usedDays: ['2026-11-30'], currentVehicle: { vehicleNumber: '187' }, totalKm: 116 });
    expect(await trailerAnalytics(app, 'Z-S3153', period)).toMatchObject({ trailer: 'Z-S3153', own: false, tours: [] });
    expect(await trailerAnalytics(app, 'Plane', period)).toBeNull();
  });
});

describe('GET /analytics/search', () => {
  const apps: Array<Awaited<ReturnType<typeof buildApp>>> = [];
  afterAll(async () => { await Promise.all(apps.map((app) => app.close())); });

  it('needs a dispatcher session and a short query', async () => {
    const secured = await buildApp({ auth: { origins: ['http://localhost:5173'], dispatcherPasswordHash: 'scrypt:' + '0'.repeat(32) + ':' + '0'.repeat(128), secret: 's'.repeat(40) } });
    apps.push(secured);
    expect((await secured.inject({ method: 'GET', url: '/analytics/search?q=187' })).statusCode).toBe(401);
    const open = await buildApp({ auth: { disabled: true } });
    apps.push(open);
    expect((await open.inject({ method: 'GET', url: `/analytics/search?q=${'1'.repeat(61)}` })).statusCode).toBe(400);
    expect((await open.inject({ method: 'GET', url: '/analytics/trailer?from=2026-11-30&to=2026-11-01&plate=503' })).statusCode).toBe(400);
  });
});
