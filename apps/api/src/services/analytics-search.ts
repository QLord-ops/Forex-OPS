import type { PrismaClient } from '@prisma/client';
import { daysTouched, type Period } from './analytics-period.js';
import { terminVerdict } from './operations.js';
import { STOP_KINDS, type StopKind } from './stop-journal.js';
import { legKms, parsePoints, tourSpan } from './tour-distance.js';
import { gofxTrailerOf, trailerOf, yardTrailerOf } from './trailer-plates.js';

/** Letters and digits only, Ö as O: "GÖ-FX 503", "goe fx503" and "gofx503" are the same key. */
export function searchKey(value: string | null | undefined): string {
  return String(value ?? '').toLocaleLowerCase('de-DE').replace(/ö/g, 'o').replace(/oe/g, 'o').replace(/[^a-z0-9]/g, '');
}

const DRIVEN = ['ACTIVE', 'COMPLETED'];
const YARD_NOTE = 'Trailer Yard: взять';
const ROUTINE: StopKind[] = ['AT_STOP', 'BREAK', 'DAILY_REST'];
const BERLIN = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const when = (at: Date) => BERLIN.format(at).replace(',', '');
const placeOf = (stop: { company: string | null; city: string | null; address: string }) => [stop.company, stop.city].filter(Boolean).join(', ') || stop.address;
const routeOf = (stops: Array<{ city: string | null; address: string }>) => {
  const towns = stops.map((stop) => stop.city || stop.address.split(',').at(-1)?.trim() || stop.address);
  return towns.filter((town, index) => town !== towns[index - 1]).join(' → ');
};
const kindOf = (value: string): StopKind => (STOP_KINDS as readonly string[]).includes(value) ? value as StopKind : 'UNKNOWN';
const zeroKinds = () => Object.fromEntries(STOP_KINDS.map((kind) => [kind, 0])) as Record<StopKind, number>;

type TerminStop = { appointmentAt: Date | null; appointmentWindowStartAt: Date | null; appointmentWindowEndAt: Date | null; arrivedAt: Date | null };
/** The latest arrival against its Termin over the tour's stops; null when no stop with a Termin was reached yet. */
function worstLate(stops: TerminStop[]): number | null {
  let worst: number | null = null;
  for (const stop of stops) {
    if (!stop.arrivedAt) continue;
    const verdict = terminVerdict(stop, stop.arrivedAt);
    if (verdict) worst = Math.max(worst ?? Number.NEGATIVE_INFINITY, verdict.lateMinutes);
  }
  return worst;
}

export type SearchResult = { type: 'vehicle' | 'tour' | 'trailer'; id: string; label: string; detail: string; vehicleNumber: string | null };

/** Trucks, Auftrag numbers and trailers (ours GÖ-FX and any other written in a tour) that match what the dispatcher typed (owner, 30.11.2026). */
export async function searchAnalytics(db: Pick<PrismaClient, 'vehicle' | 'tour' | 'stop'>, query: string, limit = 12): Promise<SearchResult[]> {
  const key = searchKey(query);
  const raw = query.trim();
  if (!key) return [];
  const [vehicles, tours, plates, yards] = await Promise.all([
    db.vehicle.findMany({ select: { id: true, vehicleNumber: true, licensePlate: true, assignedDispatcher: { select: { displayName: true } } } }),
    raw.length >= 3 ? db.tour.findMany({
      where: { orderNumber: { contains: raw }, status: { in: [...DRIVEN, 'QUEUED'] } }, orderBy: { createdAt: 'desc' }, take: 8,
      select: { id: true, orderNumber: true, status: true, vehicle: { select: { vehicleNumber: true } }, stops: { orderBy: { sequence: 'asc' }, select: { city: true, address: true } } }
    }) : [],
    db.tour.findMany({ where: { trailerPlate: { not: null }, status: { in: DRIVEN } }, distinct: ['trailerPlate'], select: { trailerPlate: true } }),
    db.stop.findMany({ where: { instructions: { contains: YARD_NOTE }, tour: { status: { in: DRIVEN } } }, distinct: ['instructions'], select: { instructions: true } })
  ]);
  const results: Array<SearchResult & { rank: number }> = [];
  for (const vehicle of vehicles) {
    const keys = [searchKey(vehicle.vehicleNumber), `lkw${searchKey(vehicle.vehicleNumber)}`, searchKey(vehicle.licensePlate)];
    if (!keys.some((item) => item && item.includes(key))) continue;
    results.push({ type: 'vehicle', id: vehicle.id, label: `LKW ${vehicle.vehicleNumber}`, vehicleNumber: vehicle.vehicleNumber, rank: keys.includes(key) ? 0 : 2,
      detail: [vehicle.licensePlate, vehicle.assignedDispatcher ? `ведёт ${vehicle.assignedDispatcher.displayName}` : 'свободна'].filter(Boolean).join(' · ') });
  }
  for (const tour of tours) {
    results.push({ type: 'tour', id: tour.id, label: tour.orderNumber, vehicleNumber: tour.vehicle.vehicleNumber, rank: tour.orderNumber === raw ? 0 : 1,
      detail: `LKW ${tour.vehicle.vehicleNumber} · ${routeOf(tour.stops) || 'без точек'} · ${tour.status === 'ACTIVE' ? 'в пути' : tour.status === 'COMPLETED' ? 'завершён' : 'в очереди'}` });
  }
  const trailers = new Map<string, { label: string; own: boolean }>();
  for (const trailer of [...plates.map((row) => trailerOf(row.trailerPlate)), ...yards.map((row) => yardTrailerOf(row.instructions))]) {
    if (trailer && !trailers.has(trailer.key)) trailers.set(trailer.key, trailer);
  }
  for (const trailer of trailers.values()) {
    const own = searchKey(trailer.label);
    if (!own.includes(key) && !trailer.label.replace(/\D/g, '').startsWith(key)) continue;
    results.push({ type: 'trailer', id: trailer.label, label: trailer.label, detail: trailer.own ? 'наш трейлер' : 'прицеп', vehicleNumber: null, rank: own === key ? 0 : 3 });
  }
  return results.sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label, 'de', { numeric: true })).slice(0, limit).map(({ rank: _rank, ...item }) => item);
}

type Db = Pick<PrismaClient, 'vehicle' | 'tour' | 'vehicleDayDistance' | 'vehicleStop'>;
const tourSelect = {
  id: true, orderNumber: true, status: true, trailerPlate: true, actualStartAt: true, plannedStartAt: true, createdAt: true, completedAt: true,
  vehicle: { select: { id: true, vehicleNumber: true } }, distance: { select: { km: true, final: true } },
  stops: { orderBy: { sequence: 'asc' as const }, select: { id: true, city: true, address: true, instructions: true, arrivedAt: true, completedAt: true, appointmentAt: true, appointmentWindowStartAt: true, appointmentWindowEndAt: true } }
};

function tourLine(tour: { id: string; orderNumber: string; status: string; trailerPlate: string | null; actualStartAt: Date | null; plannedStartAt: Date | null; createdAt: Date; completedAt: Date | null;
  vehicle: { id: string; vehicleNumber: string }; distance: { km: number | null; final: boolean } | null;
  stops: Array<TerminStop & { id: string; city: string | null; address: string; completedAt: Date | null }> }, now: Date) {
  const span = tourSpan(tour, tour.stops);
  const start = span?.start ?? tour.actualStartAt ?? tour.plannedStartAt ?? tour.createdAt;
  return {
    id: tour.id, orderNumber: tour.orderNumber, status: tour.status, vehicleId: tour.vehicle.id, vehicleNumber: tour.vehicle.vehicleNumber,
    route: routeOf(tour.stops), trailer: gofxTrailerOf(tour.trailerPlate) ?? tour.trailerPlate, startAt: start.toISOString(),
    endAt: tour.status === 'COMPLETED' ? (span?.end ?? tour.completedAt ?? now).toISOString() : null,
    km: tour.distance?.km ?? null, kmFinal: tour.distance?.final ?? false, lateMinutes: worstLate(tour.stops)
  };
}

async function toursInPeriod(db: Pick<PrismaClient, 'tour'>, where: Record<string, unknown>, period: Period, now: Date) {
  const rows = await db.tour.findMany({ where: { AND: [where, { status: { in: DRIVEN }, OR: [{ completedAt: null }, { completedAt: { gte: period.start } }] }] }, select: tourSelect, orderBy: { createdAt: 'desc' } });
  return rows.filter((tour) => {
    const span = tourSpan(tour, tour.stops);
    const start = span?.start ?? tour.actualStartAt ?? tour.plannedStartAt ?? tour.createdAt;
    return daysTouched(start, tour.completedAt ?? now, period).length > 0;
  });
}

/** Everything about one truck in the period: kilometres by day, its tours with their kilometres, why it stood, its trailers. */
export async function vehicleAnalytics(db: Db, vehicleId: string, period: Period, now = new Date()) {
  const vehicle = await db.vehicle.findUnique({ where: { id: vehicleId }, select: { id: true, vehicleNumber: true, licensePlate: true, currentTrailerPlate: true, assignedDispatcher: { select: { displayName: true } } } });
  if (!vehicle) return null;
  const [days, tours, stops] = await Promise.all([
    db.vehicleDayDistance.findMany({ where: { vehicleId, day: { gte: period.from, lte: period.to } }, select: { day: true, km: true, source: true } }),
    toursInPeriod(db, { vehicleId }, period, now),
    db.vehicleStop.findMany({ where: { vehicleId, startAt: { lt: period.end }, endAt: { gt: period.start } }, orderBy: { startAt: 'desc' } })
  ]);
  const byDay = new Map(days.map((row) => [row.day, row]));
  const kmDays = period.days.map((day) => ({ day, km: byDay.get(day)?.km ?? null, source: byDay.get(day)?.source === 'TRIPS' ? 'TRIPS' as const : byDay.has(day) ? 'ODOMETER' as const : null }));
  const totalKm = Math.round(kmDays.reduce((sum, row) => sum + (row.km ?? 0), 0) * 10) / 10;
  const drivingDays = kmDays.filter((row) => (row.km ?? 0) > 0).length;
  const seconds = zeroKinds();
  for (const stop of stops) seconds[kindOf(stop.kind)] += stop.seconds;
  const lines = tours.map((tour) => tourLine(tour, now));
  return {
    from: period.from, to: period.to,
    vehicle: { id: vehicle.id, vehicleNumber: vehicle.vehicleNumber, licensePlate: vehicle.licensePlate, dispatcher: vehicle.assignedDispatcher?.displayName ?? null, currentTrailer: gofxTrailerOf(vehicle.currentTrailerPlate) ?? vehicle.currentTrailerPlate },
    km: { days: kmDays, totalKm, drivingDays, averageKm: drivingDays ? Math.round(totalKm / drivingDays) : null },
    tours: lines,
    trailers: [...new Set(lines.map((tour) => tour.trailer).filter((plate): plate is string => Boolean(plate)))],
    stops: {
      seconds, count: stops.length,
      list: stops.filter((stop) => !ROUTINE.includes(kindOf(stop.kind))).slice(0, 30).map((stop) => ({
        id: stop.id, startAt: stop.startAt.toISOString(), endAt: stop.endAt.toISOString(), seconds: stop.seconds, open: stop.open, kind: kindOf(stop.kind), place: stop.place, reason: stop.reason
      }))
    }
  };
}

/** One tour: its kilometres (all and between stops), how long it ran and stood, Termin at each stop and what happened on each leg. */
export async function tourAnalytics(db: Pick<PrismaClient, 'tour' | 'vehicleStop'>, tourId: string, now = new Date()) {
  const tour = await db.tour.findUnique({
    where: { id: tourId },
    select: {
      id: true, orderNumber: true, status: true, trailerPlate: true, actualStartAt: true, completedAt: true, tourRemarks: true,
      customer: { select: { name: true } }, vehicle: { select: { id: true, vehicleNumber: true } }, distance: true,
      legs: { select: { fromStopId: true, toStopId: true, distanceMeters: true } },
      stops: { orderBy: { sequence: 'asc' }, select: { id: true, type: true, company: true, city: true, address: true, arrivedAt: true, completedAt: true, appointmentAt: true, appointmentWindowStartAt: true, appointmentWindowEndAt: true } }
    }
  });
  if (!tour) return null;
  const span = tourSpan(tour, tour.stops);
  const end = span?.end ?? now;
  const standing = span ? await db.vehicleStop.findMany({ where: { vehicleId: tour.vehicle.id, startAt: { lt: end }, endAt: { gt: span.start } }, orderBy: { startAt: 'asc' } }) : [];
  const clip = (stop: { startAt: Date; endAt: Date }) => span ? Math.max(0, (Math.min(stop.endAt.getTime(), end.getTime()) - Math.max(stop.startAt.getTime(), span.start.getTime())) / 1000) : 0;
  const standingSeconds = Math.round(standing.reduce((sum, stop) => sum + clip(stop), 0));
  const unexplainedSeconds = Math.round(standing.filter((stop) => kindOf(stop.kind) === 'UNKNOWN' && !stop.reason).reduce((sum, stop) => sum + clip(stop), 0));
  const durationSeconds = span ? Math.round((end.getTime() - span.start.getTime()) / 1000) : 0;
  const points = parsePoints(tour.distance?.pointsJson);
  const actual = legKms(tour.stops, points);
  const planned = new Map(tour.legs.map((leg) => [`${leg.fromStopId}|${leg.toStopId}`, leg.distanceMeters]));
  const current = tour.stops.findIndex((stop) => !stop.completedAt);
  return {
    id: tour.id, orderNumber: tour.orderNumber, status: tour.status, customer: tour.customer?.name ?? null,
    vehicle: tour.vehicle, trailer: gofxTrailerOf(tour.trailerPlate) ?? tour.trailerPlate,
    startAt: span?.start.toISOString() ?? null, endAt: span?.end?.toISOString() ?? null,
    km: tour.distance?.km ?? null, kmFinal: tour.distance?.final ?? false,
    durationSeconds, standingSeconds, drivingSeconds: Math.max(0, durationSeconds - standingSeconds), unexplainedSeconds,
    lateMinutes: worstLate(tour.stops),
    points: tour.stops.map((stop, index) => {
      const next = tour.stops[index + 1];
      const verdict = stop.arrivedAt ? terminVerdict(stop, stop.arrivedAt) : null;
      const legFrom = stop.completedAt ?? stop.arrivedAt;
      const legTo = next?.arrivedAt ?? (next ? now : null);
      const onLeg = legFrom && legTo ? standing.filter((item) => kindOf(item.kind) !== 'AT_STOP' && item.startAt >= legFrom && item.startAt < legTo) : [];
      const plannedMeters = next ? planned.get(`${stop.id}|${next.id}`) ?? null : null;
      return {
        id: stop.id, type: stop.type, place: placeOf(stop),
        appointment: stop.appointmentWindowStartAt && stop.appointmentWindowEndAt
          ? `${when(stop.appointmentWindowStartAt)}–${BERLIN.format(stop.appointmentWindowEndAt).slice(-5)}` : stop.appointmentAt ? when(stop.appointmentAt) : null,
        arrivedAt: stop.arrivedAt?.toISOString() ?? null, completedAt: stop.completedAt?.toISOString() ?? null,
        lateMinutes: verdict ? verdict.lateMinutes : null,
        state: stop.completedAt ? 'DONE' : index === current ? 'CURRENT' : 'PLANNED',
        leg: next ? {
          km: actual[index] ?? null, plannedKm: plannedMeters !== null ? Math.round(plannedMeters / 100) / 10 : null,
          stops: onLeg.map((item) => ({ kind: kindOf(item.kind), seconds: Math.round(clip(item)), place: item.place, reason: item.reason }))
        } : null
      };
    })
  };
}

/** One trailer in the period (ours or any other): its tours with their kilometres, the trucks it went with and where it is now. */
export async function trailerAnalytics(db: Pick<PrismaClient, 'tour' | 'vehicle'>, plate: string, period: Period, now = new Date()) {
  const wanted = trailerOf(plate);
  if (!wanted) return null;
  const [tours, coupled] = await Promise.all([
    toursInPeriod(db, { OR: [{ trailerPlate: { not: null } }, { stops: { some: { instructions: { contains: YARD_NOTE } } } }] }, period, now),
    db.vehicle.findMany({ where: { currentTrailerPlate: { not: null } }, select: { id: true, vehicleNumber: true, currentTrailerPlate: true } })
  ]);
  const mine = tours.filter((tour) => trailerOf(tour.trailerPlate)?.key === wanted.key || tour.stops.some((stop) => yardTrailerOf(stop.instructions)?.key === wanted.key));
  const written = mine.flatMap((tour) => [trailerOf(tour.trailerPlate), ...tour.stops.map((stop) => yardTrailerOf(stop.instructions))]).find((item) => item?.key === wanted.key);
  const trailer = written?.label ?? wanted.label;
  const lines = mine.map((tour) => tourLine(tour, now));
  const days = new Set<string>();
  for (const tour of mine) {
    const span = tourSpan(tour, tour.stops);
    for (const day of daysTouched(span?.start ?? tour.actualStartAt ?? tour.createdAt, tour.completedAt ?? now, period)) days.add(day);
  }
  const on = coupled.find((vehicle) => trailerOf(vehicle.currentTrailerPlate)?.key === wanted.key) ?? null;
  return {
    from: period.from, to: period.to, trailer, own: wanted.own, usedDays: [...days].sort(),
    currentVehicle: on ? { id: on.id, vehicleNumber: on.vehicleNumber } : null,
    vehicles: [...new Map(lines.map((tour) => [tour.vehicleId, { id: tour.vehicleId, vehicleNumber: tour.vehicleNumber, tours: lines.filter((item) => item.vehicleId === tour.vehicleId).length }])).values()],
    totalKm: Math.round(lines.reduce((sum, tour) => sum + (tour.km ?? 0), 0) * 10) / 10,
    tours: lines
  };
}
