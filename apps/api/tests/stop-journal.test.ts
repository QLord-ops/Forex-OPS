import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { periodOf } from '../src/services/analytics-period.js';
import { classifyStop, placeKindOf, setStopReason, standstillSpans, StopJournal, stopReport, type JournalRow } from '../src/services/stop-journal.js';
import type { WebfleetDrivingTimes } from '../src/services/webfleet-live.js';
import { PrismaClient } from '../src/generated/sqlite-client/index.js';
import { asAppDatabase, migrateTestDatabase } from './test-database.js';

const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 8, 0) + minute * 60_000);
const row = (minute: number, speedKmh: number, extra: Record<string, unknown> = {}, lat = 51.5, lon = 9.9): JournalRow => ({
  latitude: lat, longitude: lon, speedKmh, recordedAt: at(minute), receivedAt: at(minute), rawJson: JSON.stringify({ standstill: speedKmh <= 2, ...extra })
});
const tacho = (overrides: Partial<Record<'breakSec' | 'restSec' | 'workSec' | 'waitSec' | 'driveSec', number>> = {}) => ({ breakSec: 0, restSec: 0, workSec: 0, waitSec: 0, driveSec: 0, ...overrides });

describe('standstills from the stored GPS (owner, 30.11.2026)', () => {
  it('cuts the history into standstills that end when the truck moves again', () => {
    const history = [row(0, 80), ...Array.from({ length: 20 }, (_, index) => row(1 + index, 0)), row(21, 60), row(22, 75)];
    const [span] = standstillSpans(history, at(30));
    expect(span).toMatchObject({ startAt: at(1), endAt: at(21), seconds: 1200, open: false });
  });

  it('sees a parked truck from its single row and its last contact, still open', () => {
    const history = [row(0, 70), row(5, 0, { lastContactAt: at(185).toISOString(), address: 'Autohof Göttingen, A7' })];
    const [span] = standstillSpans(history, at(190));
    expect(span).toMatchObject({ startAt: at(5), endAt: at(185), seconds: 10_800, open: true, place: 'Autohof Göttingen, A7' });
  });

  it('keeps one standstill through a GPS jump and notices the slow queue around it', () => {
    const history = [row(0, 12), row(1, 8), row(2, 10), row(3, 0), row(4, 0), row(5, 9), row(6, 0), row(30, 0), row(31, 8), row(32, 10), row(33, 60)];
    const spans = standstillSpans(history, at(40));
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({ startAt: at(3), endAt: at(31), slowAround: true });
  });
});

describe('why the truck stood', () => {
  it('reads the tour stop first, then the tachograph, then the length and the traffic', () => {
    const base = { atTourStop: false, slowAround: false, trafficNotice: false };
    expect(classifyStop({ ...base, seconds: 3000, atTourStop: true, tacho: tacho({ breakSec: 3000 }) })).toBe('AT_STOP');
    expect(classifyStop({ ...base, seconds: 2700, tacho: tacho({ breakSec: 2700 }) })).toBe('BREAK');
    expect(classifyStop({ ...base, seconds: 2 * 3600, tacho: tacho({ breakSec: 6000 }) })).toBe('BREAK_LONG');
    expect(classifyStop({ ...base, seconds: 11 * 3600, tacho: tacho({ restSec: 30_000 }) })).toBe('DAILY_REST');
    expect(classifyStop({ ...base, seconds: 1800, tacho: tacho({ waitSec: 1500 }) })).toBe('WAITING');
    expect(classifyStop({ ...base, seconds: 1800, tacho: tacho({ workSec: 1500 }) })).toBe('WORK');
    expect(classifyStop({ ...base, seconds: 1500, tacho: tacho({ driveSec: 1200 }) })).toBe('TRAFFIC');
    expect(classifyStop({ ...base, seconds: 10 * 3600, tacho: tacho() })).toBe('DAILY_REST');
    expect(classifyStop({ ...base, seconds: 2700, tacho: tacho() })).toBe('BREAK');
    expect(classifyStop({ ...base, seconds: 1200, slowAround: true, tacho: tacho() })).toBe('TRAFFIC');
    expect(classifyStop({ ...base, seconds: 1200, trafficNotice: true, tacho: tacho() })).toBe('TRAFFIC');
    expect(classifyStop({ ...base, seconds: 1200, slowAround: true, placeKind: 'Rastplatz', tacho: tacho() })).toBe('UNKNOWN');
    expect(classifyStop({ ...base, seconds: 2 * 3600, tacho: tacho() })).toBe('UNKNOWN');
    // Too little tachograph time to say anything: the length decides.
    expect(classifyStop({ ...base, seconds: 2 * 3600, tacho: tacho({ breakSec: 600 }) })).toBe('UNKNOWN');
  });

  it('names the kind of place from the Webfleet text', () => {
    expect(placeKindOf('Autohof Lutterberg, A7')).toBe('Autohof');
    expect(placeKindOf('Rastanlage Göttingen Ost')).toBe('Rastplatz');
    expect(placeKindOf('ARAL Tankstelle Kassel')).toBe('Tankstelle');
    expect(placeKindOf('Industriestraße 4, Kassel')).toBeNull();
    expect(placeKindOf(null)).toBeNull();
  });
});

describe('stop journal on the database', () => {
  let directory: string;
  let db: PrismaClient;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ops-stop-journal-'));
    db = new PrismaClient({ datasources: { db: { url: `file:${join(directory, 'test.db')}` } } });
    await migrateTestDatabase(db);
  });
  afterEach(async () => { await db.$disconnect(); await rm(directory, { recursive: true, force: true }); });

  const times = (overrides: Partial<WebfleetDrivingTimes> = {}): WebfleetDrivingTimes => ({
    driverUid: 'd1', name: null, referenceTime: at(0).toISOString(), remainDrivingTodayMs: 4 * 3600_000, totalDrivingTodayMs: 4 * 3600_000, totalOtherWorkTodayMs: 0,
    totalAvailabilityTodayMs: 0, maxDrivingTodayMs: 9 * 3600_000, remainDrivingWeekMs: null, maxDrivingWeekMs: null, shiftStartedAt: null, latestShiftEndAt: at(600).toISOString(),
    nextBreakAt: null, nextBreakMinMs: 45 * 60_000, nextRestAt: at(500).toISOString(), nextRestMinMs: null, earliestNextShiftAt: null,
    extendedShiftsUsed: null, maxExtendedShifts: null, reducedRestsUsed: null, maxReducedRests: null, restBalances: [], infringements: false, lastCardActivityAt: null, ...overrides
  } as WebfleetDrivingTimes);

  async function truck(number: string) {
    const vehicle = await db.vehicle.create({ data: { vehicleNumber: number } });
    await db.vehicleIntegration.create({ data: { vehicleId: vehicle.id, provider: 'WEBFLEET', externalId: `uid-${number}`, externalNumber: number, status: 'ACTIVE' } });
    return vehicle;
  }
  const put = (vehicleId: string, rows: JournalRow[]) => db.vehicleTelemetry.createMany({ data: rows.map((item) => ({ vehicleId, provider: 'WEBFLEET', externalId: `uid-${vehicleId}`, ...item })) });

  it('records a standstill once, adds the tachograph break while it lasts and calls it a 45-minute break', async () => {
    const vehicle = await truck('187');
    await put(vehicle.id, [row(0, 80), row(5, 0, { lastContactAt: at(25).toISOString() })]);
    const store = { driverOn: () => ({ driverUid: 'd1', workState: 2 }), activity: () => ({ driverUid: 'd1', workState: 2, since: at(5).toISOString() }), drivingTimes: () => times({ referenceTime: at(20).toISOString() }) };
    const journal = new StopJournal(asAppDatabase(db), store as never, 90);
    await journal.run(at(25), true);
    let [stop] = await db.vehicleStop.findMany();
    expect(stop).toMatchObject({ open: true, seconds: 1200, tachoBreakSec: 900, kind: 'BREAK' });

    // The truck drives off at minute 52: the same standstill is closed, not a second one.
    await db.vehicleTelemetry.updateMany({ where: { vehicleId: vehicle.id, recordedAt: at(5) }, data: { rawJson: JSON.stringify({ standstill: true, lastContactAt: at(50).toISOString() }) } });
    await put(vehicle.id, [row(52, 70), row(53, 80)]);
    await journal.run(at(55), true);
    const stops = await db.vehicleStop.findMany();
    expect(stops).toHaveLength(1);
    [stop] = stops;
    expect(stop).toMatchObject({ open: false, seconds: 47 * 60, kind: 'BREAK' });
  });

  it('marks a standstill at a stop of the truck\'s tour and leaves out short ones', async () => {
    const vehicle = await truck('204');
    const tour = await db.tour.create({ data: { vehicleId: vehicle.id, orderNumber: 'A-204', status: 'ACTIVE', stops: { create: [
      { sequence: 1, type: 'UNLOAD', address: 'Werk', city: 'Kassel', latitude: 51.5005, longitude: 9.9005, arrivedAt: at(0), completedAt: at(60) }
    ] } } });
    await put(vehicle.id, [row(0, 50), ...Array.from({ length: 30 }, (_, index) => row(1 + index, 0)), row(31, 50), row(40, 0), row(45, 50)]);
    await new StopJournal(asAppDatabase(db), null, 90).run(at(60), true);
    const stops = await db.vehicleStop.findMany();
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({ kind: 'AT_STOP', tourId: tour.id });
    const report = await stopReport(asAppDatabase(db), periodOf({ from: '2026-11-30', to: '2026-11-30' }));
    expect(report.stops[0]).toMatchObject({ vehicleNumber: '204', orderNumber: 'A-204', kind: 'AT_STOP' });
    expect(report.vehicles[0]).toMatchObject({ count: 1, totalSeconds: 1800 });
    expect(report.totals.AT_STOP).toBe(1800);
  });

  it('takes the reason from the dispatcher who leads the truck, not from a colleague, and writes it in the audit log', async () => {
    const anna = await db.dispatcher.create({ data: { login: 'anna', displayName: 'Anna Demo', role: 'dispatcher', passwordHash: 'x' } });
    const ben = await db.dispatcher.create({ data: { login: 'ben', displayName: 'Ben Demo', role: 'dispatcher', passwordHash: 'x' } });
    const vehicle = await db.vehicle.create({ data: { vehicleNumber: '720', assignedDispatcherId: anna.id } });
    const stop = await db.vehicleStop.create({ data: { vehicleId: vehicle.id, startAt: at(0), endAt: at(90), seconds: 5400, latitude: 51, longitude: 9, kind: 'UNKNOWN', open: false } });
    await expect(setStopReason(asAppDatabase(db), stop.id, { reason: 'FUEL' }, { role: 'dispatcher', sessionId: 's-ben', dispatcherId: ben.id })).rejects.toMatchObject({ statusCode: 403 });
    expect(await setStopReason(asAppDatabase(db), stop.id, { reason: 'BREAKDOWN', note: 'Reifen' }, { role: 'dispatcher', sessionId: 's-anna', dispatcherId: anna.id }, at(120)))
      .toEqual({ id: stop.id, reason: 'BREAKDOWN', reasonNote: 'Reifen', reasonAt: at(120).toISOString() });
    const report = await stopReport(asAppDatabase(db), periodOf({ from: '2026-11-30', to: '2026-11-30' }));
    expect(report.stops[0]).toMatchObject({ reason: 'BREAKDOWN', reasonNote: 'Reifen', reasonBy: 'Anna Demo' });
    expect(await db.auditLog.findFirst({ where: { action: 'STOP_REASON_SET', entityId: stop.id } })).toMatchObject({ actorRole: 'dispatcher' });
    // The admin may clear it; the note goes with it.
    expect(await setStopReason(asAppDatabase(db), stop.id, { reason: null, note: 'egal' }, { role: 'admin', sessionId: 's-admin' })).toMatchObject({ reason: null, reasonNote: null });
    await expect(setStopReason(asAppDatabase(db), 'missing', { reason: 'FUEL' }, { role: 'admin', sessionId: 's-admin' })).rejects.toMatchObject({ statusCode: 404 });
  });

  it('deletes standstills older than the retention and writes it in the audit log', async () => {
    const vehicle = await truck('311');
    await db.vehicleStop.createMany({ data: [
      { vehicleId: vehicle.id, startAt: new Date('2026-07-01T08:00:00Z'), endAt: new Date('2026-07-01T09:00:00Z'), seconds: 3600, latitude: 51, longitude: 9, kind: 'UNKNOWN', open: false },
      { vehicleId: vehicle.id, startAt: new Date('2026-11-29T08:00:00Z'), endAt: new Date('2026-11-29T09:00:00Z'), seconds: 3600, latitude: 51, longitude: 9, kind: 'UNKNOWN', open: false }
    ] });
    expect(await new StopJournal(asAppDatabase(db), null, 90).purge(new Date('2026-11-30T12:00:00Z'))).toEqual({ deleted: 1 });
    expect(await db.vehicleStop.count()).toBe(1);
    expect(await db.auditLog.findFirst({ where: { action: 'STOP_HISTORY_PURGED' } })).not.toBeNull();
  });
});

describe('PATCH /analytics/stops/:id/reason', () => {
  const apps: Array<Awaited<ReturnType<typeof buildApp>>> = [];
  afterAll(async () => { await Promise.all(apps.map((app) => app.close())); });

  it('needs a dispatcher session and a known reason before touching data', async () => {
    const secured = await buildApp({ auth: { origins: ['http://localhost:5173'], dispatcherPasswordHash: 'scrypt:' + '0'.repeat(32) + ':' + '0'.repeat(128), secret: 's'.repeat(40) } });
    apps.push(secured);
    expect((await secured.inject({ method: 'PATCH', url: '/analytics/stops/s1/reason', headers: { origin: 'http://localhost:5173' }, payload: { reason: 'FUEL' } })).statusCode).toBe(401);
    const open = await buildApp({ auth: { disabled: true } });
    apps.push(open);
    expect((await open.inject({ method: 'PATCH', url: '/analytics/stops/s1/reason', payload: { reason: 'COFFEE' } })).statusCode).toBe(400);
    expect((await open.inject({ method: 'GET', url: '/analytics/stops?kinds=UNKNOWN&from=2026-11-30&to=2026-11-01' })).statusCode).toBe(400);
  });
});
