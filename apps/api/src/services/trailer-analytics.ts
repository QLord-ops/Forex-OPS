import type { PrismaClient } from '@prisma/client';
import { daysTouched, type Period } from './analytics-period.js';
import { trailerOf, yardTrailerOf, type TrailerId } from './trailer-plates.js';

/** Tours that really ran: a planned or cancelled tour did not use a trailer. */
const DRIVEN = ['ACTIVE', 'COMPLETED'];
const YARD_NOTE = 'Trailer Yard: взять';

export type TrailerVehicle = { vehicleId: string; vehicleNumber: string; tours: number };
/** The last time a trailer was used: the completion of its tour's last stop, or the tour that runs now. */
export type LastUse = { at: string; active: boolean; vehicleId: string; vehicleNumber: string; orderNumber: string; tourId: string; place: string | null };
export type TrailerUse = {
  trailer: string; own: boolean; tours: number; days: number; firstAt: string; lastAt: string;
  vehicles: TrailerVehicle[]; orders: string[]; currentVehicle: { id: string; vehicleNumber: string } | null;
  /** The Berlin days of the period it was on a tour, for the usage calendar. */
  usedDays: string[];
  /** Kilometres of its tours (TourDistance); null when none is counted yet. */
  km: number | null;
  lastUse: LastUse;
};
export type IdleTrailer = { trailer: string; own: boolean; lastAt: string; lastVehicleNumber: string; idleDays: number; lastUse: LastUse };
export type TrailerReport = {
  from: string; to: string; trailers: TrailerUse[];
  /** Trailers seen in earlier tours that did not drive in the period. */
  idle: IdleTrailer[];
  /** Tours of the period that are not in the table: no trailer written, or text in the field that is no plate. */
  other: { total: number; withoutTrailer: number; otherTrailer: number };
};

type Db = Pick<PrismaClient, 'tour' | 'vehicle'>;
type StopRow = { sequence: number; city: string | null; address: string; instructions: string | null; arrivedAt: Date | null; completedAt: Date | null };
type TourRow = {
  id: string; orderNumber: string; status: string; trailerPlate: string | null; createdAt: Date;
  plannedStartAt: Date | null; actualStartAt: Date | null; completedAt: Date | null;
  vehicle: { id: string; vehicleNumber: string };
  distance?: { km: number | null } | null;
  stops: StopRow[];
};
/** One trailer on one tour, from `start` to `end` (null while the tour runs). */
type Use = { trailer: TrailerId; tour: TourRow; start: Date; end: Date | null; place: string | null };

const startOf = (tour: Pick<TourRow, 'actualStartAt' | 'plannedStartAt' | 'createdAt'>) => tour.actualStartAt ?? tour.plannedStartAt ?? tour.createdAt;
const placeOf = (stop: StopRow | undefined) => stop ? stop.city?.trim() || stop.address.split(',').at(-1)?.replace(/\d{4,5}/, '').trim() || null : null;

/** The trailers a tour used: the one written in the tour, and the one picked up at the Trailer Yard from that stop on. */
function usesOf(tour: TourRow): Use[] {
  const stops = [...tour.stops].sort((a, b) => a.sequence - b.sequence);
  const done = stops.filter((stop) => stop.completedAt);
  const lastDone = done.at(-1);
  const end = tour.status === 'COMPLETED' ? lastDone?.completedAt ?? tour.completedAt ?? startOf(tour) : null;
  const place = placeOf(tour.status === 'COMPLETED' ? lastDone ?? stops.at(-1) : lastDone);
  const uses: Use[] = [];
  const written = trailerOf(tour.trailerPlate);
  const start = stops[0]?.arrivedAt ?? stops[0]?.completedAt ?? startOf(tour);
  if (written) uses.push({ trailer: written, tour, start, end, place });
  for (const stop of stops) {
    const yard = yardTrailerOf(stop.instructions);
    if (!yard || uses.some((use) => use.trailer.key === yard.key)) continue;
    uses.push({ trailer: yard, tour, start: stop.completedAt ?? stop.arrivedAt ?? start, end, place });
  }
  return uses;
}

const lastUseOf = (use: Use, now: Date): LastUse => ({
  at: (use.end ?? now).toISOString(), active: use.end === null, vehicleId: use.tour.vehicle.id, vehicleNumber: use.tour.vehicle.vehicleNumber,
  orderNumber: use.tour.orderNumber, tourId: use.tour.id, place: use.place
});
const later = (a: Use, b: Use) => (a.end === null ? Infinity : a.end.getTime()) > (b.end === null ? Infinity : b.end.getTime());

/**
 * Every trailer written in a tour (owner, 11.12.2026; GÖ-FX only until then): how often it drove in the period, on how many
 * days, behind which trucks, and the exact time it was last used.
 */
export async function trailerReport(db: Db, period: Period, now = new Date()): Promise<TrailerReport> {
  const select = {
    id: true, orderNumber: true, status: true, trailerPlate: true, createdAt: true, plannedStartAt: true, actualStartAt: true, completedAt: true,
    vehicle: { select: { id: true, vehicleNumber: true } }, distance: { select: { km: true } },
    stops: { select: { sequence: true, city: true, address: true, instructions: true, arrivedAt: true, completedAt: true } }
  } as const;
  const [candidates, earlier, coupled] = await Promise.all([
    db.tour.findMany({ where: { status: { in: DRIVEN }, OR: [{ completedAt: null }, { completedAt: { gte: period.start } }] }, select }) as Promise<TourRow[]>,
    db.tour.findMany({ where: { status: { in: DRIVEN }, OR: [{ trailerPlate: { not: null } }, { stops: { some: { instructions: { contains: YARD_NOTE } } } }] }, select }) as Promise<TourRow[]>,
    db.vehicle.findMany({ where: { currentTrailerPlate: { not: null } }, select: { id: true, vehicleNumber: true, currentTrailerPlate: true } })
  ]);
  const onTruck = new Map<string, { id: string; vehicleNumber: string }>();
  for (const vehicle of coupled) {
    const trailer = trailerOf(vehicle.currentTrailerPlate);
    if (trailer) onTruck.set(trailer.key, { id: vehicle.id, vehicleNumber: vehicle.vehicleNumber });
  }

  // The label is the spelling written most often; the last use is over all tours, not only the period.
  const spellings = new Map<string, Map<string, number>>();
  const last = new Map<string, Use>();
  for (const use of earlier.flatMap(usesOf)) {
    if (use.start.getTime() > now.getTime()) continue;
    const counts = spellings.get(use.trailer.key) ?? new Map<string, number>();
    counts.set(use.trailer.label, (counts.get(use.trailer.label) ?? 0) + 1);
    spellings.set(use.trailer.key, counts);
    const known = last.get(use.trailer.key);
    if (!known || later(use, known)) last.set(use.trailer.key, use);
  }
  const labelOf = (trailer: TrailerId) => trailer.own ? trailer.label
    : [...(spellings.get(trailer.key) ?? new Map([[trailer.label, 1]])).entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];

  const byTrailer = new Map<string, { trailer: TrailerId; uses: Use[]; days: Set<string> }>();
  const other = { total: 0, withoutTrailer: 0, otherTrailer: 0 };
  for (const tour of candidates) {
    if (!daysTouched(startOf(tour), tour.completedAt ?? now, period).length) continue;
    const uses = usesOf(tour).map((use) => ({ use, days: daysTouched(use.start, use.end ?? now, period) })).filter((item) => item.days.length);
    if (!uses.length) {
      other.total += 1;
      if (tour.trailerPlate?.trim()) other.otherTrailer += 1; else other.withoutTrailer += 1;
      continue;
    }
    for (const { use, days } of uses) {
      const entry = byTrailer.get(use.trailer.key) ?? { trailer: use.trailer, uses: [], days: new Set<string>() };
      entry.uses.push(use);
      for (const day of days) entry.days.add(day);
      byTrailer.set(use.trailer.key, entry);
    }
  }

  const trailers: TrailerUse[] = [...byTrailer.entries()].map(([key, entry]) => {
    const vehicles = new Map<string, TrailerVehicle>();
    for (const use of entry.uses) {
      const item = vehicles.get(use.tour.vehicle.id) ?? { vehicleId: use.tour.vehicle.id, vehicleNumber: use.tour.vehicle.vehicleNumber, tours: 0 };
      item.tours += 1;
      vehicles.set(use.tour.vehicle.id, item);
    }
    const starts = entry.uses.map((use) => use.start.getTime());
    const ends = entry.uses.map((use) => (use.end ?? now).getTime());
    const newest = entry.uses.reduce((a, b) => later(b, a) ? b : a);
    const lastOne = last.get(key) ?? newest;
    return {
      trailer: labelOf(entry.trailer), own: entry.trailer.own, tours: entry.uses.length, days: entry.days.size,
      firstAt: new Date(Math.min(...starts)).toISOString(), lastAt: new Date(Math.max(...ends)).toISOString(),
      vehicles: [...vehicles.values()].sort((a, b) => b.tours - a.tours || a.vehicleNumber.localeCompare(b.vehicleNumber, 'de', { numeric: true })),
      orders: [...new Set(entry.uses.map((use) => use.tour.orderNumber))],
      currentVehicle: onTruck.get(key) ?? (lastOne.end === null ? { id: lastOne.tour.vehicle.id, vehicleNumber: lastOne.tour.vehicle.vehicleNumber } : null),
      usedDays: [...entry.days].sort(),
      km: entry.uses.some((use) => use.tour.distance?.km != null) ? Math.round(entry.uses.reduce((sum, use) => sum + (use.tour.distance?.km ?? 0), 0) * 10) / 10 : null,
      lastUse: lastUseOf(lastOne, now)
    };
  }).sort((a, b) => Number(b.own) - Number(a.own) || b.days - a.days || b.tours - a.tours || a.trailer.localeCompare(b.trailer, 'de', { numeric: true }));

  const lastBefore = new Map<string, Use>();
  for (const use of earlier.flatMap(usesOf)) {
    if (byTrailer.has(use.trailer.key) || use.end === null || use.end.getTime() >= period.end.getTime()) continue;
    const known = lastBefore.get(use.trailer.key);
    if (!known || later(use, known)) lastBefore.set(use.trailer.key, use);
  }
  const until = Math.min(now.getTime(), period.end.getTime());
  const idle: IdleTrailer[] = [...lastBefore.values()]
    .map((use) => {
      const lastUse = lastUseOf(use, now);
      return { trailer: labelOf(use.trailer), own: use.trailer.own, lastAt: lastUse.at, lastVehicleNumber: lastUse.vehicleNumber, idleDays: Math.max(0, Math.floor((until - use.end!.getTime()) / 86_400_000)), lastUse };
    })
    .sort((a, b) => a.lastAt.localeCompare(b.lastAt));
  return { from: period.from, to: period.to, trailers, idle, other };
}
