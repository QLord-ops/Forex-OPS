import type { PrismaClient } from '@prisma/client';
import { addDays, type Period } from './analytics-period.js';
import { dayStartOf } from './daily-status.js';
import { berlinToday } from './order-dates.js';
import { telemetryRetentionDays } from './telemetry-retention.js';
import { vehicleStateFromPayload } from './webfleet.js';
import type { WebfleetTrip } from './webfleet-live.js';

/** More than this in one day is a counter jump (unit swapped, reset), not driving. */
export const MAX_DAY_KM = 1500;
const RUN_EVERY_MS = 10 * 60_000;
/** Rows without an odometer (some units send it rarely) are skipped back to the last one that has it. */
const LOOKBACK_ROWS = 30;

export type DistanceSource = 'ODOMETER' | 'TRIPS';
type Reading = { at: Date; km: number };
type Binding = { vehicleId: string; externalId: string; externalNumber: string | null };
type Trips = (objectUid: string, objectNo: string | null) => WebfleetTrip[];
type Db = Pick<PrismaClient, 'vehicleTelemetry' | 'vehicleIntegration' | 'vehicleDayDistance' | 'vehicle'>;

/** Kilometres between two odometer readings; null when one is missing or the counter went back or jumped. */
export function kmBetween(start: Reading | null, end: Reading | null): number | null {
  if (!start || !end || end.at.getTime() < start.at.getTime()) return null;
  const km = end.km - start.km;
  if (km < 0 || km > MAX_DAY_KM) return null;
  return Math.round(km * 10) / 10;
}

/** Kilometres of the Webfleet trips inside [start, end); a trip across midnight counts by its share of time. */
export function tripKm(trips: WebfleetTrip[], start: Date, end: Date, now: Date): number | null {
  let total = 0;
  let counted = false;
  for (const trip of trips) {
    if (trip.distanceKm === null) continue;
    const from = Date.parse(trip.startAt);
    const to = trip.endAt ? Date.parse(trip.endAt) : now.getTime();
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    const overlap = Math.min(to, end.getTime()) - Math.max(from, start.getTime());
    if (to > from ? overlap <= 0 : from < start.getTime() || from >= end.getTime()) continue;
    total += to > from ? trip.distanceKm * overlap / (to - from) : trip.distanceKm;
    counted = true;
  }
  return counted ? Math.round(total * 10) / 10 : null;
}

const parse = (raw: string | null) => { try { return raw ? JSON.parse(raw) as unknown : null; } catch { return null; } };

export type OdometerReading = Reading;
type TelemetryDb = Pick<PrismaClient, 'vehicleTelemetry'>;

/** The odometer at a moment: the newest stored reading before it that has one. */
export async function odometerBefore(db: TelemetryDb, vehicleId: string, at: Date): Promise<Reading | null> {
  const rows = await db.vehicleTelemetry.findMany({ where: { vehicleId, recordedAt: { lt: at } }, orderBy: { recordedAt: 'desc' }, take: LOOKBACK_ROWS, select: { recordedAt: true, rawJson: true } });
  for (const row of rows) {
    const km = vehicleStateFromPayload(parse(row.rawJson)).odometerKm;
    if (km !== null) return { at: row.recordedAt, km };
  }
  return null;
}

/** The first stored odometer reading inside [start, end): for a span that began before the oldest kept position. */
export async function firstOdometerIn(db: TelemetryDb, vehicleId: string, start: Date, end: Date): Promise<Reading | null> {
  const rows = await db.vehicleTelemetry.findMany({ where: { vehicleId, recordedAt: { gte: start, lt: end } }, orderBy: { recordedAt: 'asc' }, take: LOOKBACK_ROWS, select: { recordedAt: true, rawJson: true } });
  for (const row of rows) {
    const km = vehicleStateFromPayload(parse(row.rawJson)).odometerKm;
    if (km !== null) return { at: row.recordedAt, km };
  }
  return null;
}

/**
 * Kilometres per truck and Berlin day (owner, 30.11.2026). The odometer in the stored Webfleet positions gives the day:
 * the reading at its end minus the reading at its start. A standing truck keeps one row, so a day without movement is 0 km.
 * Without an odometer, the Webfleet trips of today and yesterday (kept in server memory) give it. No Webfleet call of its own.
 */
export class DailyDistanceService {
  private nextRunAt = 0;
  private backfilled = false;

  constructor(private readonly db: Db, private readonly trips: Trips = () => [], private readonly retentionDays = telemetryRetentionDays()) {}

  /** One day of one truck; null when neither the odometer nor the trips say anything. */
  async dayOf(binding: Binding, day: string, now: Date): Promise<{ km: number; source: DistanceSource; odometerStartKm: number | null; odometerEndKm: number | null } | null> {
    const start = dayStartOf(day);
    const dayEnd = dayStartOf(addDays(day, 1));
    if (start.getTime() > now.getTime()) return null;
    const end = new Date(Math.min(dayEnd.getTime(), now.getTime() + 1));
    const [before, last] = await Promise.all([odometerBefore(this.db, binding.vehicleId, start), odometerBefore(this.db, binding.vehicleId, end)]);
    const first = before ?? await firstOdometerIn(this.db, binding.vehicleId, start, end);
    const km = kmBetween(first, last);
    if (km !== null && first && last) return { km, source: 'ODOMETER', odometerStartKm: first.km, odometerEndKm: last.km };
    const byTrips = tripKm(this.trips(binding.externalId, binding.externalNumber), start, end, now);
    return byTrips === null ? null : { km: byTrips, source: 'TRIPS', odometerStartKm: null, odometerEndKm: null };
  }

  /** Today's kilometres of a truck right now, for its card. */
  async today(vehicleId: string, now = new Date()) {
    const binding = await this.db.vehicleIntegration.findFirst({ where: { vehicleId, provider: 'WEBFLEET', status: 'ACTIVE' }, select: { vehicleId: true, externalId: true, externalNumber: true } });
    if (!binding) return null;
    const result = await this.dayOf(binding, berlinToday(now), now);
    return result ? { km: result.km, source: result.source } : null;
  }

  /**
   * Every 10 minutes today and yesterday are counted again. After a start, the days still in the stored GPS are filled in
   * once; a day already counted before yesterday is not counted again, its first readings may be deleted by now.
   */
  async run(now = new Date(), force = false) {
    if (!force && now.getTime() < this.nextRunAt) return { counted: 0 };
    this.nextRunAt = now.getTime() + RUN_EVERY_MS;
    const today = berlinToday(now);
    const yesterday = addDays(today, -1);
    const days = this.backfilled ? [yesterday, today] : Array.from({ length: Math.max(2, this.retentionDays) }, (_, index) => addDays(today, -index)).reverse();
    const bindings = await this.db.vehicleIntegration.findMany({ where: { provider: 'WEBFLEET', status: 'ACTIVE' }, select: { vehicleId: true, externalId: true, externalNumber: true } });
    const stored = this.backfilled ? new Set<string>() : new Set((await this.db.vehicleDayDistance.findMany({
      where: { day: { in: days.filter((day) => day < yesterday) } }, select: { vehicleId: true, day: true }
    })).map((row) => `${row.vehicleId}|${row.day}`));
    let counted = 0;
    for (const binding of bindings) {
      for (const day of days) {
        if (stored.has(`${binding.vehicleId}|${day}`)) continue;
        const result = await this.dayOf(binding, day, now);
        if (!result) continue;
        await this.db.vehicleDayDistance.upsert({
          where: { vehicleId_day: { vehicleId: binding.vehicleId, day } },
          create: { vehicleId: binding.vehicleId, day, ...result },
          update: result
        });
        counted += 1;
      }
    }
    this.backfilled = true;
    return { counted };
  }
}

export type DistanceCell = { km: number; source: DistanceSource } | null;
export type DistanceRow = { vehicleId: string; vehicleNumber: string; licensePlate: string | null; days: Record<string, DistanceCell>; totalKm: number; drivingDays: number; averageKm: number | null };
export type DistanceReport = { from: string; to: string; days: string[]; vehicles: DistanceRow[]; totals: { km: number; byDay: Record<string, number> }; todayAsOf: string | null };

/** Trucks × days of the period, with the total and the average over the days the truck drove. */
export async function distanceReport(db: Pick<PrismaClient, 'vehicleDayDistance' | 'vehicle'>, period: Period, now = new Date()): Promise<DistanceReport> {
  const rows = await db.vehicleDayDistance.findMany({ where: { day: { gte: period.from, lte: period.to } }, select: { vehicleId: true, day: true, km: true, source: true, updatedAt: true } });
  const vehicleIds = [...new Set(rows.map((row) => row.vehicleId))];
  const vehicles = await db.vehicle.findMany({ where: { id: { in: vehicleIds } }, select: { id: true, vehicleNumber: true, licensePlate: true } });
  const byDay: Record<string, number> = Object.fromEntries(period.days.map((day) => [day, 0]));
  const today = berlinToday(now);
  let todayAsOf: Date | null = null;
  const table = vehicles.map((vehicle): DistanceRow => {
    const days: Record<string, DistanceCell> = Object.fromEntries(period.days.map((day) => [day, null]));
    for (const row of rows) {
      if (row.vehicleId !== vehicle.id) continue;
      days[row.day] = { km: row.km, source: row.source === 'TRIPS' ? 'TRIPS' : 'ODOMETER' };
      byDay[row.day] = Math.round(((byDay[row.day] ?? 0) + row.km) * 10) / 10;
      if (row.day === today && (!todayAsOf || row.updatedAt > todayAsOf)) todayAsOf = row.updatedAt;
    }
    const values = Object.values(days).filter((cell): cell is NonNullable<DistanceCell> => cell !== null);
    const totalKm = Math.round(values.reduce((sum, cell) => sum + cell.km, 0) * 10) / 10;
    const drivingDays = values.filter((cell) => cell.km > 0).length;
    return { vehicleId: vehicle.id, vehicleNumber: vehicle.vehicleNumber, licensePlate: vehicle.licensePlate, days, totalKm, drivingDays, averageKm: drivingDays ? Math.round(totalKm / drivingDays) : null };
  }).sort((a, b) => a.vehicleNumber.localeCompare(b.vehicleNumber, 'de', { numeric: true }));
  const asOf = todayAsOf as Date | null;
  return {
    from: period.from, to: period.to, days: period.days, vehicles: table,
    totals: { km: Math.round(table.reduce((sum, row) => sum + row.totalKm, 0) * 10) / 10, byDay },
    todayAsOf: asOf ? asOf.toISOString() : null
  };
}
