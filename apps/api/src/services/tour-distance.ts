import type { PrismaClient } from '@prisma/client';
import { firstOdometerIn, MAX_DAY_KM, odometerBefore, type OdometerReading } from './daily-distance.js';
import { telemetryRetentionDays } from './telemetry-retention.js';

const RUN_EVERY_MS = 10 * 60_000;
/** Tours finished this long ago still get their last reading; older ones were counted while they ran. */
const RECENT_MS = 2 * 86_400_000;

export type TourPointKm = { stopId: string; arrivedKm: number | null; completedKm: number | null };
type StopTimes = { id: string; arrivedAt: Date | null; completedAt: Date | null };
type TourRow = { id: string; vehicleId: string; status: string; actualStartAt: Date | null; completedAt: Date | null; stops: StopTimes[] };
type Db = Pick<PrismaClient, 'tour' | 'tourDistance' | 'vehicleTelemetry'>;

/**
 * The span a tour's kilometres cover (owner, 30.11.2026): from the arrival at its first stop to the completion of its last.
 * A running tour has no end yet; a tour that has not reached its first stop has no span.
 */
export function tourSpan(tour: Pick<TourRow, 'status' | 'actualStartAt' | 'completedAt'>, stops: StopTimes[]): { start: Date; end: Date | null } | null {
  const first = stops[0];
  const start = first?.arrivedAt ?? first?.completedAt ?? tour.actualStartAt ?? null;
  if (!start) return null;
  const last = stops.at(-1);
  const end = tour.status === 'COMPLETED' ? last?.completedAt ?? tour.completedAt ?? null : null;
  return { start, end };
}

/** Kilometres between two readings; a counter that went back or jumped further than a truck drives in that many days is refused. */
export function tourKm(start: OdometerReading | null, end: OdometerReading | null): number | null {
  if (!start || !end || end.at.getTime() < start.at.getTime()) return null;
  const km = end.km - start.km;
  const days = Math.max(1, Math.ceil((end.at.getTime() - start.at.getTime()) / 86_400_000));
  if (km < 0 || km > MAX_DAY_KM * days) return null;
  return Math.round(km * 10) / 10;
}

export function parsePoints(raw: string | null | undefined): TourPointKm[] {
  try {
    const value = raw ? JSON.parse(raw) as unknown : [];
    return Array.isArray(value) ? value.filter((item): item is TourPointKm => Boolean(item) && typeof item === 'object' && typeof (item as TourPointKm).stopId === 'string') : [];
  } catch { return []; }
}

/** Kilometres between consecutive stops: the odometer at the next arrival minus at the previous completion. */
export function legKms(stops: StopTimes[], points: TourPointKm[]): Array<number | null> {
  const of = new Map(points.map((point) => [point.stopId, point]));
  return stops.slice(0, -1).map((stop, index) => {
    const from = of.get(stop.id)?.completedKm ?? of.get(stop.id)?.arrivedKm ?? null;
    const to = of.get(stops[index + 1]!.id)?.arrivedKm ?? null;
    if (from === null || to === null || to < from || to - from > MAX_DAY_KM) return null;
    return Math.round((to - from) * 10) / 10;
  });
}

const after = (at: Date) => new Date(at.getTime() + 1);

/**
 * Kilometres per tour from the stored Webfleet odometer (owner, 30.11.2026). Every 10 minutes running tours and those just
 * finished are counted again; a reading once stored is kept, so a tour stays right after its GPS is deleted (5 days).
 * No Webfleet call of its own.
 */
export class TourDistanceService {
  private nextRunAt = 0;
  private firstRun = true;

  constructor(private readonly db: Db, private readonly retentionDays = telemetryRetentionDays()) {}

  private readingOrNull = async (vehicleId: string, at: Date | null, now: Date) => {
    if (!at || now.getTime() - at.getTime() > this.retentionDays * 86_400_000) return null;
    return (await odometerBefore(this.db, vehicleId, after(at)))?.km ?? null;
  };

  /** Counts one tour now; returns false when it has not begun or is already final. */
  async count(tour: TourRow, now = new Date()): Promise<boolean> {
    const stops = [...tour.stops];
    const span = tourSpan(tour, stops);
    if (!span) return false;
    const existing = await this.db.tourDistance.findUnique({ where: { tourId: tour.id } });
    if (existing?.final) return false;
    const end = span.end ?? now;
    let start: OdometerReading | null = existing?.startOdometerKm !== null && existing?.startOdometerKm !== undefined && existing.startAt.getTime() === span.start.getTime()
      ? { at: span.start, km: existing.startOdometerKm } : null;
    if (!start && now.getTime() - span.start.getTime() <= this.retentionDays * 86_400_000) {
      const before = await odometerBefore(this.db, tour.vehicleId, after(span.start));
      start = before ? { at: span.start, km: before.km } : await firstOdometerIn(this.db, tour.vehicleId, span.start, after(end));
    }
    const last = await odometerBefore(this.db, tour.vehicleId, after(end));
    const endReading = last && start && last.at.getTime() >= start.at.getTime() ? { at: last.at, km: last.km } : null;
    const km = tourKm(start, endReading) ?? existing?.km ?? null;
    const known = new Map(parsePoints(existing?.pointsJson).map((point) => [point.stopId, point]));
    const points: TourPointKm[] = [];
    for (const stop of stops) {
      const old = known.get(stop.id);
      points.push({
        stopId: stop.id,
        arrivedKm: old?.arrivedKm ?? await this.readingOrNull(tour.vehicleId, stop.arrivedAt, now),
        completedKm: old?.completedKm ?? await this.readingOrNull(tour.vehicleId, stop.completedAt, now)
      });
    }
    const data = {
      vehicleId: tour.vehicleId, startAt: span.start, endAt: span.end,
      startOdometerKm: start?.km ?? existing?.startOdometerKm ?? null, endOdometerKm: endReading?.km ?? existing?.endOdometerKm ?? null,
      km, final: tour.status === 'COMPLETED' && endReading !== null, pointsJson: JSON.stringify(points)
    };
    await this.db.tourDistance.upsert({ where: { tourId: tour.id }, create: { tourId: tour.id, ...data }, update: data });
    return true;
  }

  /** Every 10 minutes: running tours and the ones finished in the last two days (after a start: as far back as the GPS goes). */
  async run(now = new Date(), force = false) {
    if (!force && now.getTime() < this.nextRunAt) return { counted: 0 };
    this.nextRunAt = now.getTime() + RUN_EVERY_MS;
    const since = new Date(now.getTime() - (this.firstRun ? this.retentionDays * 86_400_000 : RECENT_MS));
    const tours = await this.db.tour.findMany({
      where: { OR: [{ status: 'ACTIVE' }, { status: 'COMPLETED', completedAt: { gte: since } }], NOT: [{ distance: { is: { final: true } } }] },
      select: { id: true, vehicleId: true, status: true, actualStartAt: true, completedAt: true, stops: { orderBy: { sequence: 'asc' }, select: { id: true, arrivedAt: true, completedAt: true } } }
    });
    let counted = 0;
    for (const tour of tours) if (await this.count(tour, now)) counted += 1;
    this.firstRun = false;
    return { counted };
  }

  /** One tour right now, for its page: a running tour's kilometres move every minute. */
  async refresh(tourId: string, now = new Date()) {
    const tour = await this.db.tour.findUnique({
      where: { id: tourId },
      select: { id: true, vehicleId: true, status: true, actualStartAt: true, completedAt: true, stops: { orderBy: { sequence: 'asc' }, select: { id: true, arrivedAt: true, completedAt: true } } }
    });
    if (tour && (tour.status === 'ACTIVE' || tour.status === 'COMPLETED')) await this.count(tour, now);
  }
}
