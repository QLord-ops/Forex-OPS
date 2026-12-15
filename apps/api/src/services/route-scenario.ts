import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type { Coordinate, CurrentPosition, RouteResult } from '../domain.js';
import { RoutingError, type RoutingProvider } from './routing.js';
import type { PlaceSearch } from './address-check.js';
import type { TrafficRouteResult, TrafficSection, TruckRouteProfile } from './traffic-routing.js';
import { snapshotVehicleClock } from './tours.js';
import { applyStopTime, createInitialClockState, forecastDrive, type ClockState, type VehicleClockSegment } from './vehicle-clock.js';
import { AVERAGE_SPEED_LIMIT_KMH, calculateSimulatedDuration } from './simulation.js';
import { ClockEngine, forecastEta, WebfleetEngine, type DriveEngine, type DriverEtaInput } from './termin-planner.js';

const date = z.string().datetime({ offset: true });
export const routeScenarioInputSchema = z.object({
  vehicleId: z.string().min(1).optional(),
  originAddress: z.string().trim().min(1).max(1000).optional(),
  // A start picked from the address book: exact coordinates, the start is not geocoded again.
  originCoords: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).optional(),
  startMode: z.enum(['AFTER_CURRENT_TOUR', 'NOW', 'AFTER_QUEUE']).default('NOW'),
  startAt: date.optional(),
  // The quick map preview skips re-projecting the vehicle's queued tours (saves routing quota).
  includeQueueImpact: z.boolean().default(true),
  stops: z.array(z.object({
    address: z.string().trim().min(1).max(1000), type: z.enum(['LOAD', 'UNLOAD', 'VISIT']).default('VISIT'),
    coords: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).optional(),
    appointmentAt: date.nullish(), appointmentWindowStartAt: date.nullish(), appointmentWindowEndAt: date.nullish(),
    serviceMinMinutes: z.number().int().min(0).max(1440).optional(),
    serviceMaxMinutes: z.number().int().min(0).max(1440).optional()
  }).superRefine((stop, ctx) => {
    const minimum = stop.serviceMinMinutes ?? (stop.type === 'VISIT' ? 0 : 60);
    const maximum = stop.serviceMaxMinutes ?? (stop.type === 'VISIT' ? 0 : 120);
    if (maximum < minimum) ctx.addIssue({ code: 'custom', message: 'Максимальная стоянка меньше минимальной.' });
    if (stop.appointmentWindowStartAt && stop.appointmentWindowEndAt && new Date(stop.appointmentWindowStartAt) > new Date(stop.appointmentWindowEndAt)) {
      ctx.addIssue({ code: 'custom', message: 'Начало окна термина позже окончания.' });
    }
  })).min(1).max(20),
  // A route variant the dispatcher picked, per draft stop: re-times the plan without asking the router again.
  legChoices: z.array(z.object({
    distanceMeters: z.number().min(0).max(5_000_000),
    durationSeconds: z.number().min(0).max(14 * 86_400)
  }).nullable()).max(20).optional()
}).refine(input => Boolean(input.vehicleId || input.originAddress), { message: 'Укажите машину или начальный адрес.' })
  .refine(input => !input.legChoices || input.legChoices.length === input.stops.length, { message: 'Выбор вариантов не совпадает с точками маршрута.' });
export type RouteScenarioInput = z.input<typeof routeScenarioInputSchema>;
type Risk = 'ON_TIME' | 'RISK' | 'LATE' | 'UNKNOWN';
/** `engine`: the driver's tachograph hours from Webfleet; without them the vehicle's calculated clock. */
type Cursor = { at: Date; clock: ClockState; engine: DriveEngine | null };
type PlannedStop = {
  address: string; type: string; coords: Coordinate; appointmentAt?: Date | null;
  appointmentWindowStartAt?: Date | null; appointmentWindowEndAt?: Date | null;
  serviceMinMinutes: number; serviceMaxMinutes: number; arrivedAt?: Date | null;
};
export type ScenarioRouteOption = {
  id: string; mainRoads: string[]; distanceMeters: number; durationSeconds: number; trafficDelaySeconds: number;
  hasRoadClosure: boolean; geometry: Array<[number, number]>; trafficSegments: ScenarioTrafficSegment[];
  roadSegments: Array<{ from: number; to: number; road: string }>;
};
/** Up to three ways to drive one leg; option 0 is the router's best and is the one the plan uses. */
export type ScenarioLeg = { from: string; to: string; options: ScenarioRouteOption[] };
export type ScenarioStopResult = {
  address: string; type: string; coords: Coordinate;
  earliestArrival: string | null; latestArrival: string | null;
  earliestServiceStart: string | null; latestServiceStart: string | null;
  waitingMinutes: { earliest: number | null; latest: number | null };
  earliestDeparture: string | null; latestDeparture: string | null;
  serviceMinMinutes: number; serviceMaxMinutes: number;
  risk: Risk; segments: { earliest: VehicleClockSegment[]; latest: VehicleClockSegment[] };
  /** Driving left in the driver's day on arrival; null when the hours are unknown. */
  driveLeftSeconds: number | null;
  /** The 10th hour of driving is taken to make this stop's Termin. */
  extendedDay: boolean;
};

/** Forecast only. The only allowed writes are those inside the shared routing quota store. */
export class RouteScenarioService {
  constructor(private readonly db: PrismaClient, private readonly routing: RoutingProvider,
    private readonly getPosition: (id: string, now: Date) => Promise<CurrentPosition>,
    private readonly getDriver: (vehicleId: string, now: Date) => Promise<DriverEtaInput | null> = async () => null,
    private readonly places?: Pick<PlaceSearch, 'findPlace'>) {}

  /**
   * A typed point of the route: TomTom first, the free geocoder only after it. The free one alone stalled 9 s and the
   * window showed only «Не удалось рассчитать сценарий» (owner, 11.12.2026).
   */
  private locate(address: string, notFound: string): Promise<Coordinate> {
    return geocodeAddress(this.routing, address, notFound, this.places);
  }

  async calculate(raw: RouteScenarioInput, now = new Date()) {
    const input = routeScenarioInputSchema.parse(raw);
    if (!input.vehicleId) return this.calculateFree(input, now);
    // A truck with its own start (owner, 11.12.2026): its hours, but from the place the dispatcher named, not from its GPS.
    const ownStart = input.originAddress ? input.originCoords ?? await this.locate(input.originAddress, 'Адрес старта не найден') : null;
    const vehicle = await this.db.vehicle.findUniqueOrThrow({ where: { id: input.vehicleId }, include: {
      issues: { where: { kind: 'BREAKDOWN', resolvedAt: null } },
      tours: { where: { status: { in: ['ACTIVE', 'QUEUED'] } }, orderBy: [{ queueIndex: 'asc' }, { createdAt: 'asc' }],
        include: { stops: { orderBy: { sequence: 'asc' } }, legs: true } }
    } });
    const position = await this.getPosition(vehicle.id, now);
    const tours = [...vehicle.tours].sort((a, b) => Number(a.status !== 'ACTIVE') - Number(b.status !== 'ACTIVE'));
    const currentStop = tours.find(t => t.status === 'ACTIVE')?.stops.find(s => !s.completedAt);
    const activeLeg = tours.flatMap(t => t.legs).find(l => ['ACTIVE', 'ARRIVED'].includes(l.status) && l.toStopId === currentStop?.id && !currentStop.arrivedAt);
    const snapshot = snapshotVehicleClock(vehicle, activeLeg ?? null, now);
    // The same hours as the tour's ETA: the tachograph in Webfleet first, the calculated clock only without it.
    const driver = await this.getDriver(vehicle.id, now).catch(() => null);
    const warnings = new Set<string>();
    const clockUnknown = !driver && snapshot.clockState.kind !== 'KNOWN';
    let preliminary = clockUnknown || (!ownStart && !position.position);
    if (clockUnknown) warnings.add('Не заполнены исходные часы машины. Прогноз предварительный.');
    if (ownStart) warnings.add(`Старт с адреса «${input.originAddress}», а не с позиции машины; часы водителя — как сейчас.`);
    else if (!position.position) warnings.add('Неизвестна начальная позиция машины. Время прибытия не определено.');
    if (!ownStart && position.telemetryStale) { preliminary = true; warnings.add('Позиция машины устарела.'); }
    if (vehicle.manualStoppedAt) { preliminary = true; warnings.add('Машина остановлена. Расчёт условный и не возобновляет движение.'); }
    const breakdowns = vehicle.issues;
    let availableAt = driver?.startsAt && driver.startsAt > now ? driver.startsAt : now;
    if (breakdowns.length) {
      preliminary = true;
      warnings.add('Есть незакрытая поломка. Прогноз зависит от окончания ремонта.');
      for (const issue of breakdowns) if (issue.expectedResolvedAt && issue.expectedResolvedAt > availableAt) availableAt = issue.expectedResolvedAt;
    }
    const stopCoords = await geocodeStops(this.routing, input.stops, this.places);
    const truck: TruckRouteProfile = { maxSpeedKmh: vehicle.maxSpeedKmh };
    if (vehicle.truckProfile) { try { Object.assign(truck, JSON.parse(vehicle.truckProfile)); } catch { warnings.add('Параметры грузовика недоступны.'); } }
    let early: Cursor = { at: now, clock: snapshot.clockState, engine: driver ? new WebfleetEngine(driver.budget) : new ClockEngine(snapshot.clockState) };
    early = wait(early, availableAt);
    let late = cloneCursor(early);
    let origin = ownStart ?? position.position;
    const geometry: Coordinate[] = [];
    const trafficSegments: ScenarioTrafficSegment[] = [];
    let distanceMeters = 0;
    let hadMissingRoute = !origin || breakdowns.some(issue => !issue.expectedResolvedAt);
    if (breakdowns.some(issue => !issue.expectedResolvedAt)) warnings.add('Неизвестно время окончания ремонта: ETA точек не определена.');
    const prefix = ownStart || input.startMode === 'NOW' ? [] : input.startMode === 'AFTER_QUEUE' ? tours : tours.filter(t => t.status === 'ACTIVE');
    const downstream = tours.filter(t => !prefix.includes(t));
    const sources = new Set<string>();
    let requiresDailyRest = false;
    let collect = warnings;
    const legs: ScenarioLeg[] = [];

    const advance = async (stop: PlannedStop, options: { seconds?: number; showGeometry?: boolean; leg?: { from: string; to: string } } = {}): Promise<ScenarioStopResult> => {
      let seconds = options.seconds;
      let earlySegments: VehicleClockSegment[] = [], lateSegments: VehicleClockSegment[] = [];
      let extendedDay = false;
      if (!stop.arrivedAt) {
        if (seconds === undefined && origin) {
          const route = await this.routing.calculateRoute(origin, stop.coords, { departureTime: early.at, traffic: true, source: 'manual', truck, includeInstructions: false,
            maxAlternatives: options.leg ? 2 : 0 });
          seconds = calculateSimulatedDuration(route.distanceMeters, route.durationSeconds, vehicle.maxSpeedKmh);
          if (options.leg) legs.push({ ...options.leg, options: routeOptions(legs.length, route, option => calculateSimulatedDuration(option.distanceMeters, option.durationSeconds, vehicle.maxSpeedKmh)) });
          sources.add(route.provider);
          const routeNote = routeWarning(route);
          if (routeNote) collect.add(routeNote);
          if (options.showGeometry) { appendTraffic(trafficSegments, route, appendGeometry(geometry, route.geometry)); distanceMeters += route.distanceMeters; }
        }
        if (seconds === undefined) hadMissingRoute = true;
        else {
          const deadline = stop.appointmentAt ?? stop.appointmentWindowEndAt ?? null;
          const a = drive(early, seconds, deadline), b = drive(late, seconds, deadline);
          early = a.cursor; late = b.cursor;
          earlySegments = a.segments; lateSegments = b.segments;
          extendedDay = a.extendedDay || b.extendedDay;
          requiresDailyRest ||= [...a.segments, ...b.segments].some(segment => segment.type === 'DAILY_REST');
          [...a.warnings, ...b.warnings].forEach(code => { const text = clockWarningText(code); if (text) collect.add(text); });
        }
      }
      const arrivalEarly = stop.arrivedAt ?? early.at, arrivalLate = stop.arrivedAt ?? late.at;
      const driveLeftSeconds = hadMissingRoute ? null : early.engine?.driveLeftAt(arrivalEarly) ?? null;
      const serviceStart = stop.appointmentAt ?? stop.appointmentWindowStartAt;
      const deadline = stop.appointmentAt ?? stop.appointmentWindowEndAt;
      const serviceEarly = new Date(Math.max(arrivalEarly.getTime(), serviceStart?.getTime() ?? 0));
      const serviceLate = new Date(Math.max(arrivalLate.getTime(), serviceStart?.getTime() ?? 0));
      const earlyEnd = Math.max(early.at.getTime(), Math.max(arrivalEarly.getTime(), serviceStart?.getTime() ?? 0) + stop.serviceMinMinutes * 60000);
      const lateEnd = Math.max(late.at.getTime(), Math.max(arrivalLate.getTime(), serviceStart?.getTime() ?? 0) + stop.serviceMaxMinutes * 60000);
      early = wait(early, new Date(earlyEnd)); late = wait(late, new Date(lateEnd));
      origin = stop.coords;
      return { address: stop.address, type: stop.type, coords: stop.coords,
        earliestArrival: hadMissingRoute ? null : arrivalEarly.toISOString(), latestArrival: hadMissingRoute ? null : arrivalLate.toISOString(),
        earliestServiceStart: hadMissingRoute ? null : serviceEarly.toISOString(), latestServiceStart: hadMissingRoute ? null : serviceLate.toISOString(),
        waitingMinutes: { earliest: hadMissingRoute ? null : Math.round((serviceEarly.getTime() - arrivalEarly.getTime()) / 60000),
          latest: hadMissingRoute ? null : Math.round((serviceLate.getTime() - arrivalLate.getTime()) / 60000) },
        earliestDeparture: hadMissingRoute ? null : early.at.toISOString(), latestDeparture: hadMissingRoute ? null : late.at.toISOString(),
        serviceMinMinutes: stop.serviceMinMinutes, serviceMaxMinutes: stop.serviceMaxMinutes,
        risk: preliminary || hadMissingRoute ? 'UNKNOWN' : deadline ? classify(arrivalEarly, arrivalLate, deadline) : 'ON_TIME',
        segments: { earliest: earlySegments, latest: lateSegments }, driveLeftSeconds, extendedDay };
    };
    for (const tour of prefix) {
      if (tour.plannedStartAt && tour.status !== 'ACTIVE') { early = wait(early, tour.plannedStartAt); late = wait(late, tour.plannedStartAt); }
      for (const stop of tour.stops.filter(s => !s.completedAt)) {
      const leg = tour.legs.find(l => l.toStopId === stop.id && l.status !== 'COMPLETED');
      const seconds = leg ? Math.max(0, leg.simulatedDurationSeconds - (leg.id === activeLeg?.id ? snapshot.driveElapsedSeconds : 0)) : undefined;
      if (leg) collect.add('Оставшийся текущий маршрут рассчитан по сохранённым данным; трафик на нём может устареть.');
      await advance({ ...stop, coords: { latitude: stop.latitude, longitude: stop.longitude } }, { seconds });
      }
    }
    if (input.startAt) {
      const requested = new Date(input.startAt);
      if (requested < now) warnings.add('Время старта в прошлом заменено ближайшим доступным временем.');
      early = wait(early, requested); late = wait(late, requested);
    }
    const startRange = { earliest: early.at.toISOString(), latest: late.at.toISOString() };
    const baselineEarly = cloneCursor(early), baselineLate = cloneCursor(late), baselineOrigin = origin;
    const stops: ScenarioStopResult[] = [];
    for (const [index, stop] of input.stops.entries()) {
      const coords = stopCoords[index];
      const choice = input.legChoices?.[index];
      if (choice) distanceMeters += choice.distanceMeters;
      stops.push(await advance({ ...stop, coords,
        appointmentAt: stop.appointmentAt ? new Date(stop.appointmentAt) : null,
        appointmentWindowStartAt: stop.appointmentWindowStartAt ? new Date(stop.appointmentWindowStartAt) : null,
        appointmentWindowEndAt: stop.appointmentWindowEndAt ? new Date(stop.appointmentWindowEndAt) : null,
        serviceMinMinutes: stop.serviceMinMinutes ?? (stop.type === 'VISIT' ? 0 : 60),
        serviceMaxMinutes: stop.serviceMaxMinutes ?? (stop.type === 'VISIT' ? 0 : 120)
      }, { showGeometry: true, seconds: choice?.durationSeconds, leg: { from: index ? input.stops[index - 1].address : input.originAddress ?? `LKW ${vehicle.vehicleNumber}`, to: stop.address } }));
    }
    preliminary ||= hadMissingRoute;
    const completion = { earliest: hadMissingRoute ? null : early.at.toISOString(), latest: hadMissingRoute ? null : late.at.toISOString() };
    const dayEnd = berlinDayEnd(now);
    const dailyRisk = classify(early.at, late.at, dayEnd);
    const finishToday: Risk = preliminary ? 'UNKNOWN' : stops.some(s => s.risk === 'LATE') || dailyRisk === 'LATE' ? 'LATE'
      : stops.some(s => s.risk === 'RISK') || dailyRisk === 'RISK' ? 'RISK' : 'ON_TIME';
    // Compare the actual downstream journey from both endpoints, not just the draft's duration.
    const draftRequiresDailyRest = requiresDailyRest;
    const projectQueue = async () => {
      const rows: Array<{ tourId: string; stopId: string; earliestArrival: string | null; latestArrival: string | null; risk: Risk }> = [];
      for (const tour of downstream) {
        if (tour.plannedStartAt && tour.status !== 'ACTIVE') { early = wait(early, tour.plannedStartAt); late = wait(late, tour.plannedStartAt); }
        for (const stop of tour.stops.filter(s => !s.completedAt)) {
        const row = await advance({ ...stop, arrivedAt: null, coords: { latitude: stop.latitude, longitude: stop.longitude } });
        rows.push({ tourId: tour.id, stopId: stop.id, earliestArrival: row.earliestArrival, latestArrival: row.latestArrival, risk: row.risk });
        }
      }
      return rows;
    };
    // Each pass starts from the same draft state; queue warnings belong to other tours, not to this draft.
    const draftHadMissingRoute = hadMissingRoute;
    const runPass = async () => { collect = new Set<string>(); hadMissingRoute = draftHadMissingRoute; try { return await projectQueue(); } finally { collect = warnings; } };
    const changed = input.includeQueueImpact && downstream.length ? await runPass() : [];
    early = cloneCursor(baselineEarly); late = cloneCursor(baselineLate); origin = baselineOrigin;
    const baseline = changed.length ? await runPass() : [];
    return { vehicleId: vehicle.id, vehicleNumber: vehicle.vehicleNumber, operationVersion: vehicle.operationVersion,
      tourVersions: tours.map(t => ({ id: t.id, version: t.planVersion })), startMode: ownStart ? 'NOW' as const : input.startMode, ...(ownStart ? { originAddress: input.originAddress } : {}),
      generatedAt: now.toISOString(), startRange, completion, dayEndsAt: dayEnd.toISOString(), finishToday,
      preliminary, stops, legs, geometry: geometry.map(point => [point.longitude, point.latitude] as [number, number]), trafficSegments, distanceMeters, warnings: [...warnings], routingProviders: [...sources],
      requiresDailyRest: draftRequiresDailyRest,
      downstreamQueueImpact: changed.map((row, index) => ({ ...row, previousEarliestArrival: baseline[index]?.earliestArrival ?? null,
        previousLatestArrival: baseline[index]?.latestArrival ?? null,
        delayMinutes: row.latestArrival && baseline[index]?.latestArrival ? Math.round((Date.parse(row.latestArrival) - Date.parse(baseline[index].latestArrival!)) / 60000) : null })) };
  }

  /** Explicit A → B preview ignores the selected vehicle, its hours and its operational queue. */
  private async calculateFree(input: z.output<typeof routeScenarioInputSchema>, now: Date) {
    let origin: Coordinate = input.originCoords ?? await this.locate(input.originAddress!, 'Адрес старта не найден');
    const stopCoords = await geocodeStops(this.routing, input.stops, this.places);
    let early = new Date(Math.max(now.getTime(), input.startAt ? Date.parse(input.startAt) : 0));
    let late = new Date(early);
    const startRange = { earliest: early.toISOString(), latest: late.toISOString() };
    const geometry: Coordinate[] = [];
    const trafficSegments: ScenarioTrafficSegment[] = [];
    const stops: ScenarioStopResult[] = [];
    const warnings = new Set(['Свободный маршрут: часы конкретной машины не учитываются. Паузы 45 мин и суточный отдых посчитаны как у водителя, который начинает смену.']);
    // A driver starting a fresh day: the 45-minute break after 4 h 30 and the daily rest still apply on a long route.
    let earlyEngine: DriveEngine = new ClockEngine(createInitialClockState({ effectiveAt: early }));
    let lateEngine: DriveEngine = new ClockEngine(createInitialClockState({ effectiveAt: late }));
    let rests = false;
    const sources = new Set<string>();
    let distanceMeters = 0;
    const legs: ScenarioLeg[] = [];
    for (const [index, stop] of input.stops.entries()) {
      const coords = stopCoords[index];
      const choice = input.legChoices?.[index];
      let seconds: number;
      if (choice) {
        seconds = choice.durationSeconds;
        distanceMeters += choice.distanceMeters;
      } else {
        const route = await this.routing.calculateRoute(origin, coords, { departureTime: early, traffic: true, source: 'manual', includeInstructions: false, maxAlternatives: 2 });
        sources.add(route.provider);
        const routeNote = routeWarning(route);
        if (routeNote) warnings.add(routeNote);
        appendTraffic(trafficSegments, route, appendGeometry(geometry, route.geometry));
        distanceMeters += route.distanceMeters;
        // No truck is chosen, but a truck will drive it: the same average limit as every other ETA.
        seconds = calculateSimulatedDuration(route.distanceMeters, route.durationSeconds, AVERAGE_SPEED_LIMIT_KMH);
        legs.push({ from: index ? input.stops[index - 1].address : input.originAddress!, to: stop.address, options: routeOptions(index, route, option => calculateSimulatedDuration(option.distanceMeters, option.durationSeconds, AVERAGE_SPEED_LIMIT_KMH)) });
      }
      const deadline = stop.appointmentAt ? new Date(stop.appointmentAt) : stop.appointmentWindowEndAt ? new Date(stop.appointmentWindowEndAt) : null;
      const driveEarly = forecastEta(earlyEngine, seconds, early, deadline);
      const driveLate = forecastEta(lateEngine, seconds, late, deadline);
      earlyEngine = driveEarly.engine; lateEngine = driveLate.engine;
      rests ||= [...driveEarly.pieces, ...driveLate.pieces].some(piece => piece.type === 'DAILY_REST');
      const driveLeftSeconds = earlyEngine.driveLeftAt(driveEarly.endAt);
      const extendedDay = driveEarly.plan.extendedDay || driveLate.plan.extendedDay;
      const arrivalEarly = driveEarly.endAt;
      const arrivalLate = driveLate.endAt;
      const serviceAt = stop.appointmentAt ?? stop.appointmentWindowStartAt;
      const serviceEarly = new Date(Math.max(arrivalEarly.getTime(), serviceAt ? Date.parse(serviceAt) : 0));
      const serviceLate = new Date(Math.max(arrivalLate.getTime(), serviceAt ? Date.parse(serviceAt) : 0));
      const serviceMinMinutes = stop.serviceMinMinutes ?? (stop.type === 'VISIT' ? 0 : 60);
      const serviceMaxMinutes = stop.serviceMaxMinutes ?? (stop.type === 'VISIT' ? 0 : 120);
      early = new Date(serviceEarly.getTime() + serviceMinMinutes * 60000);
      late = new Date(serviceLate.getTime() + serviceMaxMinutes * 60000);
      earlyEngine.idle((early.getTime() - arrivalEarly.getTime()) / 1000, arrivalEarly);
      lateEngine.idle((late.getTime() - arrivalLate.getTime()) / 1000, arrivalLate);
      stops.push({ address: stop.address, type: stop.type, coords,
        earliestArrival: arrivalEarly.toISOString(), latestArrival: arrivalLate.toISOString(),
        earliestServiceStart: serviceEarly.toISOString(), latestServiceStart: serviceLate.toISOString(),
        waitingMinutes: { earliest: Math.round((+serviceEarly - +arrivalEarly) / 60000), latest: Math.round((+serviceLate - +arrivalLate) / 60000) },
        earliestDeparture: early.toISOString(), latestDeparture: late.toISOString(), serviceMinMinutes, serviceMaxMinutes,
        risk: 'UNKNOWN', segments: { earliest: [], latest: [] }, driveLeftSeconds, extendedDay });
      origin = coords;
    }
    return { vehicleId: null, vehicleNumber: null, originAddress: input.originAddress, startMode: 'NOW',
      generatedAt: now.toISOString(), startRange, completion: { earliest: early.toISOString(), latest: late.toISOString() },
      dayEndsAt: berlinDayEnd(now).toISOString(), finishToday: 'UNKNOWN' as Risk, preliminary: true,
      stops, legs, geometry: geometry.map(point => [point.longitude, point.latitude] as [number, number]), trafficSegments, distanceMeters,
      warnings: [...warnings], routingProviders: [...sources], requiresDailyRest: rests, downstreamQueueImpact: [] };
  }
}

function wait(cursor: Cursor, until: Date): Cursor {
  const at = new Date(Math.max(cursor.at.getTime(), until.getTime()));
  if (cursor.engine) {
    // A stay of 45 min counts as a break and one of 9–11 h as a daily rest on the tachograph.
    const engine = cursor.engine.clone();
    if (at > cursor.at) engine.idle((at.getTime() - cursor.at.getTime()) / 1000, cursor.at);
    return { at, clock: cursor.clock, engine };
  }
  return { at, clock: applyStopTime(cursor.clock, Math.max(0, (at.getTime() - Date.parse(cursor.clock.updatedAt)) / 1000), cursor.clock.updatedAt).state, engine: null };
}
function cloneCursor(cursor: Cursor): Cursor {
  return { at: new Date(cursor.at), clock: structuredClone(cursor.clock), engine: cursor.engine?.clone() ?? null };
}
/** One drive on the driver's hours; on the tachograph a 9 h rest is taken instead of 11 h when that saves the Termin. */
/**
 * One drive on the driver's hours: 9 h of driving a day; a 9 h rest or the 10th hour only when the Termin is missed
 * without them (owner, 19.11).
 */
function drive(cursor: Cursor, seconds: number, deadline: Date | null): { cursor: Cursor; segments: VehicleClockSegment[]; warnings: string[]; extendedDay: boolean } {
  if (cursor.engine) {
    const result = forecastEta(cursor.engine, seconds, cursor.at, deadline);
    const segments = result.pieces.filter(piece => piece.type !== 'SERVICE').map(piece => ({ type: piece.type as VehicleClockSegment['type'],
      startAt: piece.startAt.toISOString(), endAt: piece.endAt.toISOString(), durationSeconds: Math.round(piece.durationSeconds) }));
    return { cursor: { at: result.endAt, clock: cursor.clock, engine: result.engine }, segments, warnings: [...result.engine.warnings], extendedDay: result.plan.extendedDay };
  }
  const result = forecastDrive(cursor.clock, seconds, cursor.at);
  return { cursor: { at: new Date(result.endAt), clock: result.state, engine: null }, segments: result.segments, warnings: result.warnings, extendedDay: false };
}
function classify(early: Date, late: Date, deadline: Date): Risk { return early > deadline ? 'LATE' : late > deadline ? 'RISK' : 'ON_TIME'; }
export function berlinDayEnd(now: Date): Date {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  // Search for the next local calendar date: handles 23- and 25-hour DST days.
  let low = now.getTime(), high = low + 27 * 3600000;
  const format = (stamp: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(stamp);
  while (high - low > 1) { const mid = Math.floor((low + high) / 2); if (format(mid) === day) low = mid; else high = mid; }
  return new Date(high - 1);
}

const CLOCK_WARNING_TEXT: Record<string, string | null> = {
  // Already explained by the Russian "Не заполнены исходные часы машины…" line.
  CLOCK_STATE_UNKNOWN: null,
  DUTY_WINDOW_EXCEEDED_BY_STOP: 'Стоянка выходит за рабочее окно смены: может понадобиться ежедневный отдых раньше плана.'
};
/** Clock codes never reach the dispatcher as raw identifiers. */
export function clockWarningText(code: string): string | null {
  if (code in CLOCK_WARNING_TEXT) return CLOCK_WARNING_TEXT[code];
  return /^[A-Z0-9_]+$/.test(code) ? 'Прогноз режима труда и отдыха требует проверки часов машины.' : code;
}
function routeWarning(route: object): string | null {
  const { providerStatus, warning } = route as Partial<TrafficRouteResult>;
  if (providerStatus === 'live-traffic') return null;
  return warning ?? 'Без актуальных пробок и проверки грузовых ограничений на части маршрута.';
}
/** Joins leg geometries without repeating the shared point; returns where point 0 of `points` landed. */
function appendGeometry(target: Coordinate[], points: Coordinate[]): number {
  const last = target[target.length - 1];
  const first = points[0];
  const start = last && first && last.latitude === first.latitude && last.longitude === first.longitude ? 1 : 0;
  const offset = target.length - start;
  for (let index = start; index < points.length; index += 1) target.push(points[index]);
  return offset;
}
type ScenarioTrafficSegment = { from: number; to: number; level: TrafficSection['level']; delaySeconds?: number; speedKmh?: number | null };
/** The best route plus up to two alternatives the router returned in the same request (no extra quota). */
function routeOptions(legIndex: number, route: RouteResult, duration: (option: RouteResult) => number): ScenarioRouteOption[] {
  const primary = route as RouteResult & Partial<TrafficRouteResult>;
  const all: Array<RouteResult & Partial<TrafficRouteResult>> = [primary, ...(primary.alternatives ?? [])];
  return all.slice(0, 3).map((option, index) => ({
    id: `${legIndex}-${index}`,
    mainRoads: option.mainRoads ?? [],
    distanceMeters: Math.round(option.distanceMeters),
    durationSeconds: Math.round(duration(option)),
    trafficDelaySeconds: Math.max(0, Math.round(option.trafficDelaySeconds ?? 0)),
    hasRoadClosure: Boolean(option.hasRoadClosure),
    // Five decimals is ~1 m: keeps three long variants small enough for a phone.
    geometry: option.geometry.map(point => [round5(point.longitude), round5(point.latitude)] as [number, number]),
    trafficSegments: (option.trafficSections ?? []).map(section => ({ from: section.start, to: section.end, level: section.level, delaySeconds: section.delaySeconds, speedKmh: section.speedKmh })),
    roadSegments: (option.roadSections ?? []).map(section => ({ from: section.start, to: section.end, road: section.road }))
  }));
}
function round5(value: number) { return Math.round(value * 1e5) / 1e5; }
function appendTraffic(target: ScenarioTrafficSegment[], route: object, offset: number) {
  const sections = (route as Partial<TrafficRouteResult>).trafficSections ?? [];
  for (const section of sections) target.push({ from: offset + section.start, to: offset + section.end, level: section.level, delaySeconds: section.delaySeconds, speedKmh: section.speedKmh });
}
async function geocodeAddress(routing: RoutingProvider, address: string, notFound: string, places?: Pick<PlaceSearch, 'findPlace'>): Promise<Coordinate> {
  const printed = address.match(/\b\d{5}\b/)?.[0];
  const found = await places?.findPlace?.(address).catch(() => null);
  // An answer in another postal region is a namesake elsewhere: the free geocoder gets its turn.
  if (found && (!printed || !found.postalCode || found.postalCode.slice(0, 2) === printed.slice(0, 2))) return { latitude: found.latitude, longitude: found.longitude };
  try {
    const result = await routing.geocode(address);
    return { latitude: result.latitude, longitude: result.longitude };
  } catch (error) {
    // 422, not 5xx: the hosting proxies replace a 502 with their own page and the dispatcher saw no reason at all.
    if (error instanceof RoutingError && error.statusCode < 500) throw new RoutingError(`${notFound}: «${address}». Проверьте адрес.`, 404);
    throw new RoutingError(`${notFound}: «${address}» — сервис адресов сейчас не отвечает. Выберите адрес из подсказок или повторите через минуту.`, 422);
  }
}
async function geocodeStops(routing: RoutingProvider, stops: Array<{ address: string; coords?: Coordinate }>, places?: Pick<PlaceSearch, 'findPlace'>): Promise<Coordinate[]> {
  const result: Coordinate[] = [];
  for (const stop of stops) result.push(stop.coords ?? await geocodeAddress(routing, stop.address, 'Адрес точки не найден', places));
  return result;
}
