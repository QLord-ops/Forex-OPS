import type { PrismaClient } from '@prisma/client';
import { daysTouched, type Period } from './analytics-period.js';
import { gofxTrailerOf } from './trailer-plates.js';

/** Tours that really ran: a planned or cancelled tour did not use a trailer. */
const DRIVEN = ['ACTIVE', 'COMPLETED'];

export type TrailerVehicle = { vehicleId: string; vehicleNumber: string; tours: number };
export type TrailerUse = {
  trailer: string; tours: number; days: number; firstAt: string; lastAt: string;
  vehicles: TrailerVehicle[]; orders: string[]; currentVehicle: { id: string; vehicleNumber: string } | null;
  /** The Berlin days of the period it was on a tour, for the usage calendar. */
  usedDays: string[];
  /** Kilometres of its tours (TourDistance); null when none is counted yet. */
  km: number | null;
};
export type IdleTrailer = { trailer: string; lastAt: string; lastVehicleNumber: string; idleDays: number };
export type TrailerReport = {
  from: string; to: string; trailers: TrailerUse[];
  /** Our trailers seen in earlier tours that did not drive in the period. */
  idle: IdleTrailer[];
  /** Tours of the period that are not in the table: no trailer written, or somebody else's trailer. */
  other: { total: number; withoutTrailer: number; otherTrailer: number };
};

type Db = Pick<PrismaClient, 'tour' | 'vehicle'>;
type TourRow = {
  id: string; orderNumber: string; trailerPlate: string | null; createdAt: Date;
  plannedStartAt: Date | null; actualStartAt: Date | null; completedAt: Date | null;
  vehicle: { id: string; vehicleNumber: string };
  distance?: { km: number | null } | null;
};

const startOf = (tour: Pick<TourRow, 'actualStartAt' | 'plannedStartAt' | 'createdAt'>) => tour.actualStartAt ?? tour.plannedStartAt ?? tour.createdAt;

/** Which of our GÖ-FX trailers drove in the period, how often, on how many days and behind which trucks (from the tours). */
export async function trailerReport(db: Db, period: Period, now = new Date()): Promise<TrailerReport> {
  const select = { id: true, orderNumber: true, trailerPlate: true, createdAt: true, plannedStartAt: true, actualStartAt: true, completedAt: true, vehicle: { select: { id: true, vehicleNumber: true } }, distance: { select: { km: true } } } as const;
  const [candidates, earlier, coupled] = await Promise.all([
    db.tour.findMany({ where: { status: { in: DRIVEN }, OR: [{ completedAt: null }, { completedAt: { gte: period.start } }] }, select }) as Promise<TourRow[]>,
    db.tour.findMany({ where: { status: { in: DRIVEN }, trailerPlate: { not: null } }, select }) as Promise<TourRow[]>,
    db.vehicle.findMany({ where: { currentTrailerPlate: { not: null } }, select: { id: true, vehicleNumber: true, currentTrailerPlate: true } })
  ]);
  const onTruck = new Map<string, { id: string; vehicleNumber: string }>();
  for (const vehicle of coupled) {
    const trailer = gofxTrailerOf(vehicle.currentTrailerPlate);
    if (trailer) onTruck.set(trailer, { id: vehicle.id, vehicleNumber: vehicle.vehicleNumber });
  }

  const inPeriod = candidates.filter((tour) => daysTouched(startOf(tour), tour.completedAt ?? now, period).length > 0);
  const byTrailer = new Map<string, { tours: TourRow[]; days: Set<string> }>();
  const other = { total: inPeriod.length, withoutTrailer: 0, otherTrailer: 0 };
  for (const tour of inPeriod) {
    const trailer = gofxTrailerOf(tour.trailerPlate);
    if (!trailer) {
      if (tour.trailerPlate?.trim()) other.otherTrailer += 1; else other.withoutTrailer += 1;
      continue;
    }
    const entry = byTrailer.get(trailer) ?? { tours: [], days: new Set<string>() };
    entry.tours.push(tour);
    for (const day of daysTouched(startOf(tour), tour.completedAt ?? now, period)) entry.days.add(day);
    byTrailer.set(trailer, entry);
  }
  other.total -= [...byTrailer.values()].reduce((sum, entry) => sum + entry.tours.length, 0);

  const trailers: TrailerUse[] = [...byTrailer.entries()].map(([trailer, entry]) => {
    const vehicles = new Map<string, TrailerVehicle>();
    for (const tour of entry.tours) {
      const item = vehicles.get(tour.vehicle.id) ?? { vehicleId: tour.vehicle.id, vehicleNumber: tour.vehicle.vehicleNumber, tours: 0 };
      item.tours += 1;
      vehicles.set(tour.vehicle.id, item);
    }
    const starts = entry.tours.map((tour) => startOf(tour).getTime());
    const ends = entry.tours.map((tour) => (tour.completedAt ?? now).getTime());
    return {
      trailer, tours: entry.tours.length, days: entry.days.size,
      firstAt: new Date(Math.min(...starts)).toISOString(), lastAt: new Date(Math.max(...ends)).toISOString(),
      vehicles: [...vehicles.values()].sort((a, b) => b.tours - a.tours || a.vehicleNumber.localeCompare(b.vehicleNumber, 'de', { numeric: true })),
      orders: [...new Set(entry.tours.map((tour) => tour.orderNumber))],
      currentVehicle: onTruck.get(trailer) ?? null,
      usedDays: [...entry.days].sort(),
      km: entry.tours.some((tour) => tour.distance?.km != null) ? Math.round(entry.tours.reduce((sum, tour) => sum + (tour.distance?.km ?? 0), 0) * 10) / 10 : null
    };
  }).sort((a, b) => b.days - a.days || b.tours - a.tours || a.trailer.localeCompare(b.trailer, 'de', { numeric: true }));

  const lastSeen = new Map<string, IdleTrailer>();
  for (const tour of earlier) {
    const trailer = gofxTrailerOf(tour.trailerPlate);
    if (!trailer || byTrailer.has(trailer)) continue;
    const at = tour.completedAt ?? startOf(tour);
    if (at.getTime() >= period.end.getTime()) continue;
    const known = lastSeen.get(trailer);
    if (!known || Date.parse(known.lastAt) < at.getTime()) lastSeen.set(trailer, { trailer, lastAt: at.toISOString(), lastVehicleNumber: tour.vehicle.vehicleNumber, idleDays: Math.max(0, Math.floor((Math.min(now.getTime(), period.end.getTime()) - at.getTime()) / 86_400_000)) });
  }
  const idle = [...lastSeen.values()].sort((a, b) => a.lastAt.localeCompare(b.lastAt));
  return { from: period.from, to: period.to, trailers, idle, other };
}
