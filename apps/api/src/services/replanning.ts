import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type { Coordinate, CurrentPosition, RouteResult } from '../domain.js';
import type { RoutingProvider } from './routing.js';
import { resolveAddressWithFallback } from './address-resolution.js';
import { missingPostcodesText, stopsMissingPostcode } from './postcodes.js';
import { calculateSimulatedDuration } from './simulation.js';
import { shareTerminAtSamePlace } from './termin-groups.js';
import { TourService, snapshotVehicleClock, rebaseActiveLeg, withoutDrawnRoute } from './tours.js';
import { ClockEngine, forecastEta, WebfleetEngine, type DriveEngine, type DriverEtaInput } from './termin-planner.js';
import { writeAuditLog, type AuditActor } from './audit-log.js';

export type ReplanStop = { id?: string; type: 'LOAD' | 'UNLOAD'; address: string; instructions?: string | null; company?: string | null; city?: string | null; appointmentAt?: string | null; serviceMinMinutes?: number; serviceMaxMinutes?: number; latitude?: number; longitude?: number };
export type ReplanInput = { version: number; futureStops: ReplanStop[]; origin?: Coordinate };
/**
 * The stops of «Изменить тур» as the page sends them: a stop of the tour comes with the empty fields it has in the base
 * (company, city, coordinates may be null). A null was refused before, so no unloading could be added to a running
 * tour whose stop had no company (owner, 19.11). An empty value means «not given».
 */
const absent = <T extends z.ZodTypeAny>(schema: T) => schema.nullish().transform((value) => value ?? undefined);
export const replanStopsSchema = z.array(z.object({
  id: absent(z.string().min(1)), type: z.enum(['LOAD', 'UNLOAD']), address: z.string().trim().min(1),
  company: z.string().trim().max(300).nullish().transform((value) => value || null),
  city: z.string().trim().max(200).nullish().transform((value) => value || null),
  appointmentAt: z.string().datetime().nullish().transform((value) => value ?? null),
  instructions: z.string().trim().max(4000).nullable().optional(),
  latitude: absent(z.number().min(-90).max(90)), longitude: absent(z.number().min(-180).max(180)),
  serviceMinMinutes: absent(z.number().int().min(0).max(10080)), serviceMaxMinutes: absent(z.number().int().min(0).max(10080))
})).min(1).max(100);
type ResolvedStop = ReplanStop & Coordinate & { id: string };
type PlannedLeg = { tourId: string; fromStopId: string; toStopId: string; route: RouteResult; duration: number; active: boolean };
type StoredPlan = { context: string; stops: ResolvedStop[]; legs: PlannedLeg[]; affectedTourIds: string[]; position: CurrentPosition; origin: Coordinate | null };
export class RouteReplanConflictError extends Error { readonly statusCode = 409; }
const ReplanConflict = RouteReplanConflictError;
const include = { stops: { orderBy: { sequence: 'asc' as const } }, legs: { orderBy: { createdAt: 'asc' as const } }, events: { orderBy: { timestamp: 'asc' as const } } };
function roads(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  const numbers = (value as { roadNumbers?: unknown }).roadNumbers;
  return Array.isArray(numbers) ? numbers.filter((v): v is string => typeof v === 'string') : [];
}
function storedRoads(value: string | null): string[] {
  try { return roads(JSON.parse(value ?? 'null')); } catch { return []; }
}
type ScheduleStop = { id: string; appointmentAt?: string | Date | null; serviceMinMinutes?: number; serviceMaxMinutes?: number; arrivedAt?: Date | null };
/**
 * The arrival window at every stop on the same hours as the tour's ETA: the driver's tachograph from Webfleet, the
 * calculated clock only without it (owner, 19.11). Breaks and the daily rest fall where the law puts them, an hour at a
 * stop counts as the break, and a rest of 9 h is taken instead of 11 h when only that keeps the Termin.
 */
export function forecastQueue(engine: DriveEngine, now: Date, legs: { toStopId: string; duration: number }[], stops: ScheduleStop[], arrived?: ScheduleStop, startsAt: Date | null = null) {
  let early = engine.clone(), late = engine.clone(), earlyAt = now, lateAt = now;
  const windows: { stopId: string; earliest: string; latest: string; driveLeftSeconds: number | null; extendedDay: boolean }[] = [];
  const service = (stop?: ScheduleStop) => {
    const elapsed = stop?.arrivedAt ? Math.max(0, (now.getTime() - stop.arrivedAt.getTime()) / 1000) : 0;
    const appointment = stop?.appointmentAt ? new Date(stop.appointmentAt).getTime() : 0;
    const min = Math.max(0, (stop?.serviceMinMinutes ?? 60) * 60 - elapsed) + Math.max(0, (appointment - earlyAt.getTime()) / 1000);
    const max = Math.max(0, (stop?.serviceMaxMinutes ?? 120) * 60 - elapsed) + Math.max(0, (appointment - lateAt.getTime()) / 1000);
    if (min > 0) early.idle(min, earlyAt);
    if (max > 0) late.idle(max, lateAt);
    earlyAt = new Date(earlyAt.getTime() + min * 1000); lateAt = new Date(lateAt.getTime() + max * 1000);
  };
  if (arrived) service(arrived);
  for (const leg of legs) {
    const stop = stops.find(s => s.id === leg.toStopId);
    const deadline = stop?.appointmentAt ? new Date(stop.appointmentAt) : null;
    const first = forecastEta(early, leg.duration, earlyAt, deadline, startsAt), second = forecastEta(late, leg.duration, lateAt, deadline, startsAt);
    early = first.engine; late = second.engine; earlyAt = first.endAt; lateAt = second.endAt;
    windows.push({ stopId: leg.toStopId, earliest: earlyAt.toISOString(), latest: lateAt.toISOString(),
      driveLeftSeconds: early.driveLeftAt(earlyAt), extendedDay: first.plan.extendedDay || second.plan.extendedDay });
    service(stop);
  }
  return windows;
}

export class ReplanningService {
  constructor(private readonly db: PrismaClient, private readonly routing: RoutingProvider,
    private readonly getPosition: (vehicleId: string, now: Date) => Promise<CurrentPosition> = (id, now) => new TourService(db, routing).getCurrentPosition(id, now),
    private readonly checkpoint?: (tx: Prisma.TransactionClient, vehicleId: string, now: Date) => Promise<void>,
    private readonly getDriver: (vehicleId: string, now: Date) => Promise<DriverEtaInput | null> = async () => null) {}

  private async context(db: PrismaClient | Prisma.TransactionClient, tourId: string) {
    const tour = await db.tour.findUniqueOrThrow({ where: { id: tourId }, include });
    const vehicle = await db.vehicle.findUniqueOrThrow({ where: { id: tour.vehicleId } });
    const tours = await db.tour.findMany({ where: { vehicleId: vehicle.id, status: { in: ['ACTIVE', 'QUEUED'] } }, include, orderBy: [{ queueIndex: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] });
    // The newest dispatcher-side event (clock edit, stop, arrival...); background traffic refreshes do not count.
    const lastEvent = await db.operationEvent.findFirst({ where: { vehicleId: vehicle.id, type: { not: 'TRAFFIC_REFRESH' } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
    return { tour, vehicle, tours, lastEventId: lastEvent?.id ?? null };
  }

  async preview(tourId: string, input: ReplanInput, now = new Date()) {
    const context = await this.context(this.db, tourId);
    const { tour, vehicle, tours } = context;
    // A tour waiting in the queue is edited the same way, right in the truck card (owner, 26.11), while nothing of it has begun.
    const queued = tour.status === 'QUEUED';
    if (!['ACTIVE', 'QUEUED'].includes(tour.status) || tour.planVersion !== input.version) throw new ReplanConflict('Требуется актуальная версия маршрута.');
    if (queued && (tour.stops.some(s => s.arrivedAt || s.completedAt) || tour.events.length)) throw new ReplanConflict('Тур уже начат: обновите карточку машины.');
    if (!input.futureStops.length || input.futureStops.length > 100) throw new ReplanConflict('Необходимо указать от 1 до 100 будущих точек.');
    const completed = tour.stops.filter(s => s.completedAt);
    const pending = tour.stops.filter(s => !s.completedAt);
    const ids = input.futureStops.flatMap(s => s.id ? [s.id] : []);
    if (new Set(ids).size !== ids.length || ids.some(id => !pending.some(s => s.id === id))) throw new ReplanConflict('Неизвестная или уже завершённая точка.');
    const arrived = pending.find(s => s.arrivedAt);
    if (arrived) {
      const first = input.futureStops[0];
      if (first.id !== arrived.id || first.type !== arrived.type || first.address !== arrived.address || (first.latitude !== undefined && first.latitude !== arrived.latitude) || (first.longitude !== undefined && first.longitude !== arrived.longitude) || (first.appointmentAt ?? null) !== (arrived.appointmentAt?.toISOString() ?? null)) throw new ReplanConflict('Подтверждённую текущую точку нельзя изменить или удалить.');
    }
    if ((completed.some(s => s.type === 'LOAD') || input.futureStops.some(s => s.type === 'LOAD')) && !input.futureStops.some(s => s.type === 'UNLOAD')) throw new ReplanConflict('Необходимую выгрузку нужно сохранить.');
    const noPostcode = stopsMissingPostcode(input.futureStops, pending);
    if (noPostcode.length) throw new ReplanConflict(missingPostcodesText(noPostcode));
    const position = await this.getPosition(vehicle.id, now);
    const origin = input.origin ?? position.position ?? completed.at(-1) ?? null;
    if (origin && (!Number.isFinite(origin.latitude) || Math.abs(origin.latitude) > 90 || !Number.isFinite(origin.longitude) || Math.abs(origin.longitude) > 180)) throw new ReplanConflict('Некорректная позиция.');
    const stops: ResolvedStop[] = [];
    for (const stop of input.futureStops) {
      const min = stop.serviceMinMinutes ?? 60, max = stop.serviceMaxMinutes ?? 120;
      if (!stop.address.trim() || !['LOAD', 'UNLOAD'].includes(stop.type) || !Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < min || max > 10080 || (stop.appointmentAt && !Number.isFinite(Date.parse(stop.appointmentAt)))) throw new ReplanConflict('Некорректные данные точки.');
      const point = stop.latitude !== undefined && stop.longitude !== undefined ? stop as Coordinate : await resolveAddressWithFallback(this.routing, { address: stop.address, city: stop.city ?? null, company: stop.company ?? null });
      if (!Number.isFinite(point.latitude) || Math.abs(point.latitude) > 90 || !Number.isFinite(point.longitude) || Math.abs(point.longitude) > 180) throw new ReplanConflict('Некорректные координаты.');
      stops.push({ ...stop, id: stop.id ?? randomUUID(), latitude: point.latitude, longitude: point.longitude, serviceMinMinutes: min, serviceMaxMinutes: max });
    }
    // Unloading and loading at one plant share one Termin, kept on the first of the two stops. The stop the truck
    // already stands on is not rewritten, so a Termin that would have to move onto it stays where it was typed.
    const stored = new Map(pending.map(s => [s.id, s]));
    const shared = shareTerminAtSamePlace(stops.map(s => ({ ...s,
      appointmentWindowStartAt: stored.get(s.id)?.appointmentWindowStartAt?.toISOString() ?? null,
      appointmentWindowEndAt: stored.get(s.id)?.appointmentWindowEndAt?.toISOString() ?? null })));
    if (!arrived || (shared[0].appointmentAt ?? null) === (stops[0].appointmentAt ?? null)) shared.forEach((s, i) => { stops[i].appointmentAt = s.appointmentAt ?? null; });
    const legs: PlannedLeg[] = [];
    const append = async (id: string, from: Coordinate & { id: string }, to: ResolvedStop | (Coordinate & { id: string }), active: boolean) => {
      const route = await this.routing.calculateRoute(from, to);
      legs.push({ tourId: id, fromStopId: from.id, toStopId: to.id, route, duration: calculateSimulatedDuration(route.distanceMeters, route.durationSeconds, vehicle.maxSpeedKmh), active });
    };
    // A moving replacement begins at the calculated/confirmed position. The old
    // complete geometry and travelled prefix remain in the immutable revision.
    const oldActive = tour.legs.find(l => ['ACTIVE', 'ARRIVED'].includes(l.status));
    const index = tours.findIndex(t => t.id === tourId);
    // Before a queued tour: the tours the truck drives first. Its first leg comes from the last stop of the tour before it.
    const upstream = queued ? tours.slice(0, index) : [];
    const handover = upstream.at(-1)?.stops.at(-1);
    if (queued) { if (handover) await append(tourId, handover, stops[0], false); }
    else if (origin && !arrived && (oldActive || completed.length)) await append(tourId, { ...origin, id: oldActive?.fromStopId ?? completed.at(-1)!.id }, stops[0], Boolean(oldActive));
    for (let i = 1; i < stops.length; i++) await append(tourId, stops[i - 1], stops[i], false);
    let last = stops.at(-1)!;
    const downstream = tours.slice(index + 1);
    for (const queued of downstream) {
      if (queued.status !== 'QUEUED' || queued.stops.some(s => s.completedAt || s.arrivedAt) || queued.events.length) throw new ReplanConflict('Следующий маршрут уже начат.');
      for (const stop of queued.stops) {
        await append(queued.id, last, stop, false);
        last = { ...stop, type: stop.type as 'LOAD' | 'UNLOAD', appointmentAt: stop.appointmentAt?.toISOString() ?? null };
      }
    }
    const affectedTourIds = [tourId, ...downstream.map(t => t.id)];
    const plan: StoredPlan = { context: planFingerprint(context), stops, legs, affectedTourIds, position, origin };
    if (planFingerprint(await this.context(this.db, tourId)) !== plan.context) throw new ReplanConflict('Маршрут изменился во время расчёта.');
    const preview = await this.db.routePreview.create({ data: { tourId, version: input.version, vehicleVersion: vehicle.operationVersion, inputJson: JSON.stringify(input), planJson: JSON.stringify(plan), expiresAt: new Date(now.getTime() + 10 * 60_000) } });
    const beforeLegs = tours.filter(t => affectedTourIds.includes(t.id)).flatMap(t => t.legs.filter(l => l.status !== 'COMPLETED'));
    const upstreamActive = upstream.flatMap(t => t.legs).find(l => ['ACTIVE', 'ARRIVED'].includes(l.status));
    const runningLeg = oldActive ?? upstreamActive ?? null;
    const snapshot = snapshotVehicleClock(vehicle, runningLeg, now);
    const driver = await this.getDriver(vehicle.id, now).catch(() => null);
    const engine: DriveEngine = driver ? new WebfleetEngine(driver.budget) : new ClockEngine(snapshot.clockState);
    const startsAt = driver?.startsAt ?? null;
    const remaining = (list: { id: string; toStopId: string; simulatedDurationSeconds: number }[], skip?: string) => list.filter(l => l.toStopId !== skip)
      .map(l => ({ toStopId: l.toStopId, duration: Math.max(0, l.simulatedDurationSeconds - (l.id === runningLeg?.id ? snapshot.driveElapsedSeconds : 0)) }));
    // A queued tour is timed after everything the truck still has to do before it; only its own stops and the ones after it are shown.
    const upstreamArrived = upstream.flatMap(t => t.stops).find(s => s.arrivedAt && !s.completedAt);
    const upstreamBegun = Boolean(upstreamActive || upstream.some(t => t.stops.some(s => s.completedAt)));
    const upstreamLegs = remaining(upstream.flatMap(t => t.legs.filter(l => l.status !== 'COMPLETED')), upstreamArrived?.id);
    const upstreamStart = upstreamArrived ?? (upstreamBegun ? undefined : upstream[0]?.stops.find(s => !s.completedAt));
    const shown = (windows: ReturnType<typeof forecastQueue>, ids: Set<string>) => queued ? windows.filter(w => ids.has(w.stopId)) : windows;
    const etaWindows = shown(forecastQueue(engine, now, [...upstreamLegs, ...legs], [...upstream.flatMap(t => t.stops), ...stops, ...downstream.flatMap(t => t.stops)],
      queued ? (upstream.length ? upstreamStart : stops[0]) : arrived ?? (!oldActive && !completed.length ? stops[0] : undefined), startsAt),
      new Set([...stops, ...downstream.flatMap(t => t.stops)].map(s => s.id)));
    const beforeSchedule = remaining(beforeLegs, arrived?.id);
    const beforeWindows = shown(forecastQueue(engine, now, [...upstreamLegs, ...beforeSchedule], tours.flatMap(t => t.stops),
      queued ? (upstream.length ? upstreamStart : pending[0]) : arrived ?? (!oldActive && !completed.length ? pending[0] : undefined), startsAt),
      new Set(tours.filter(t => affectedTourIds.includes(t.id)).flatMap(t => t.stops.map(s => s.id))));
    return { id: preview.id, version: preview.version, expiresAt: preview.expiresAt.toISOString(), stops, affectedTourIds,
      etaWindows,
      before: { distanceMeters: Math.max(0, beforeLegs.reduce((n, l) => n + l.distanceMeters, 0) - (queued ? 0 : position.distanceTravelledMeters)), durationSeconds: beforeSchedule.reduce((n, l) => n + l.duration, 0), roads: [...new Set(beforeLegs.flatMap(l => storedRoads(l.routeDetails)))], etaWindows: beforeWindows },
      after: { geometry: legs.flatMap(l => l.route.geometry.map(p => [p.longitude, p.latitude])), distanceMeters: legs.reduce((n, l) => n + l.route.distanceMeters, 0), durationSeconds: legs.reduce((n, l) => n + l.duration, 0), roads: [...new Set(legs.flatMap(l => roads(l.route)))], etaWindows } };
  }

  async apply(tourId: string, input: { previewId: string; version: number }, now = new Date(), actor?: AuditActor) {
    return this.db.$transaction(async tx => {
      const preview = await tx.routePreview.findUniqueOrThrow({ where: { id: input.previewId } });
      if (preview.tourId !== tourId || preview.version !== input.version || preview.appliedAt || preview.expiresAt <= now) throw new ReplanConflict('Предварительный расчёт истёк или уже применён.');
      const plan = JSON.parse(preview.planJson) as StoredPlan;
      const context = await this.context(tx, tourId);
      if (planFingerprint(context) !== plan.context) throw new ReplanConflict('Предварительный расчёт устарел: рассчитайте маршрут заново.');
      await this.checkpoint?.(tx, context.vehicle.id, now);
      const currentLeg = context.tour.legs.find(l => ['ACTIVE', 'ARRIVED'].includes(l.status));
      const clock = snapshotVehicleClock(context.vehicle, currentLeg ?? null, now).clockState;
      const arrived = context.tour.stops.find(s => s.arrivedAt && !s.completedAt);
      for (const tour of context.tours.filter(t => plan.affectedTourIds.includes(t.id))) {
        await tx.routeRevision.create({ data: { tourId: tour.id, version: tour.planVersion, snapshotJson: JSON.stringify({ tour: withoutDrawnRoute(tour), position: plan.position, clockState: context.vehicle.clockState }) } });
        await tx.leg.deleteMany({ where: { tourId: tour.id, status: { not: 'COMPLETED' }, ...(arrived && currentLeg ? { id: { not: currentLeg.id } } : {}) } });
        await tx.tour.update({ where: { id: tour.id }, data: { planVersion: { increment: 1 } } });
      }
      const preserved = context.tour.stops.filter(s => s.completedAt);
      const keepIds = [...preserved.map(s => s.id), ...plan.stops.map(s => s.id)];
      // No completed leg/event may be removed through a stop cascade.
      const protectedIds = context.tours.flatMap(t => t.legs.filter(l => l.status === 'COMPLETED').flatMap(l => [l.fromStopId, l.toStopId]));
      if (context.tour.stops.some(s => !keepIds.includes(s.id) && protectedIds.includes(s.id))) throw new ReplanConflict('Точка относится к уже пройденному участку.');
      await tx.stop.deleteMany({ where: { tourId, id: { notIn: keepIds } } });
      for (const stop of context.tour.stops.filter(s => !s.completedAt && keepIds.includes(s.id))) await tx.stop.update({ where: { id: stop.id }, data: { sequence: -100000 - stop.sequence } });
      let sequence = Math.max(0, ...preserved.map(s => s.sequence));
      for (const stop of plan.stops) {
        const { id, appointmentAt, ...fields } = stop;
        if (id === arrived?.id) {
          await tx.stop.update({ where: { id }, data: { sequence: ++sequence } });
          continue;
        }
        const data = { ...fields, latitude: stop.latitude, longitude: stop.longitude, appointmentAt: appointmentAt ? new Date(appointmentAt) : null, sequence: ++sequence, tourId };
        await tx.stop.upsert({ where: { id }, create: { id, ...data }, update: data });
      }
      for (const leg of plan.legs) await tx.leg.create({ data: { tourId: leg.tourId, fromStopId: leg.fromStopId, toStopId: leg.toStopId, distanceMeters: Math.round(leg.route.distanceMeters), routeGeometry: JSON.stringify(leg.route.geometry), routingDurationSeconds: Math.round(leg.route.durationSeconds), simulatedDurationSeconds: leg.duration, routeDetails: JSON.stringify({ ...leg.route, ...(leg.active ? { travelledGeometry: plan.position.travelledGeometry, travelledStitches: plan.position.routeBreaks?.filter((index) => index < plan.position.travelledGeometry.length) ?? [], previousTravelledDistanceMeters: plan.position.distanceTravelledMeters } : {}) }), startedAt: leg.active ? now : null, status: leg.active ? 'ACTIVE' : 'WAITING' } });
      // A queued tour leaves the leg the truck is driving now untouched.
      if (!arrived && context.tour.status === 'ACTIVE') await rebaseActiveLeg(tx, context.vehicle.id, clock, now);
      else await tx.vehicle.update({ where: { id: context.vehicle.id }, data: { operationVersion: { increment: 1 } } });
      await tx.routePreview.update({ where: { id: preview.id }, data: { appliedAt: now } });
      await tx.operationEvent.create({ data: { vehicleId: context.vehicle.id, tourId, type: 'ROUTE_REPLANNED', payloadJson: JSON.stringify({ previewId: preview.id, affectedTourIds: plan.affectedTourIds, origin: plan.origin }) } });
      await writeAuditLog(tx, actor, { action: 'ROUTE_REPLANNED', entityType: 'Tour', entityId: tourId,
        vehicleId: context.vehicle.id, tourId, metadata: { previewId: preview.id, affectedTourIds: plan.affectedTourIds }, createdAt: now });
      return tx.tour.findUniqueOrThrow({ where: { id: tourId }, include });
    });
  }
}
export { ReplanningService as RouteReplanningService };

type ReplanContext = Awaited<ReturnType<ReplanningService['context']>>;
/**
 * What a replan depends on: stops, their state, tour order and the dispatcher's own events.
 * The 15 s traffic job rewrites leg details and plan versions while a truck drives; that alone must not void a preview.
 */
export function planFingerprint(context: Pick<ReplanContext, 'tours' | 'vehicle' | 'lastEventId'> & { tour: { id: string } }): string {
  const tours = context.tours.map(tour => ({
    id: tour.id, status: tour.status, queueIndex: tour.queueIndex, previousTourId: tour.previousTourId,
    stops: tour.stops.map(stop => ({ id: stop.id, sequence: stop.sequence, type: stop.type, address: stop.address, latitude: stop.latitude, longitude: stop.longitude,
      appointmentAt: stop.appointmentAt?.toISOString() ?? null, arrivedAt: stop.arrivedAt?.toISOString() ?? null, completedAt: stop.completedAt?.toISOString() ?? null })),
    legs: tour.legs.map(leg => ({ id: leg.id, status: leg.status, fromStopId: leg.fromStopId, toStopId: leg.toStopId })),
    events: tour.events.map(event => event.id)
  }));
  return JSON.stringify({ tourId: context.tour.id, tours, manualStoppedAt: context.vehicle.manualStoppedAt?.toISOString() ?? null, lastEventId: context.lastEventId });
}
