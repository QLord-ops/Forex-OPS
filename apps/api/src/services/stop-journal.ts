import type { PrismaClient } from '@prisma/client';
import { writeAuditLog, type AuditActor } from './audit-log.js';
import { distanceMeters } from './webfleet.js';
import { stopActivityOf, type StopActivityKind } from './rest-at-stop.js';
import { autoWindowStart } from './stop-window.js';
import { mayChangeVehicle, NOT_YOUR_VEHICLE } from './vehicle-ownership.js';
import type { WebfleetLiveStore } from './webfleet-live.js';

/** A standstill shorter than this is traffic lights, a gate or a quick stop: not on the boss's list (owner, 30.11.2026). */
export const MIN_STOP_SECONDS = 15 * 60;
export const DEFAULT_STOP_HISTORY_RETENTION_DAYS = 90;
const STOPPED_KMH = 5;
const SLOW_KMH = 15;
/** Moving points between standing ones that still count as the same standstill (GPS jitter, rolling forward at the gate). */
const GAP_ROWS = 2;
const GAP_SECONDS = 4 * 60;
const SPREAD_METERS = 300;
/** A tour stop's zone plus a margin, as for the automatic arrival. */
const ZONE_METERS = 1_000;
const ZONE_MARGIN_METERS = 150;
const AROUND_MS = 10 * 60_000;
const RUN_EVERY_MS = 5 * 60_000;
const PURGE_EVERY_MS = 6 * 3600_000;
const LOOKBACK_MS = 3 * 3600_000;
const FIRST_LOOKBACK_MS = 5 * 24 * 3600_000;
/** One pass never adds more tachograph time than this: after a pause of the server the gap is unknown. */
const MAX_SAMPLE_MS = 15 * 60_000;
const BREAK_MAX_SECONDS = 75 * 60;
const BREAK_MIN_SECONDS = 40 * 60;
const DAILY_REST_SECONDS = 9 * 3600;

export const STOP_KINDS = ['AT_STOP', 'DAILY_REST', 'BREAK', 'BREAK_LONG', 'WAITING', 'WORK', 'TRAFFIC', 'UNKNOWN'] as const;
export type StopKind = (typeof STOP_KINDS)[number];
export const STOP_REASONS = ['BREAKDOWN', 'FUEL', 'CHECK', 'WAITING_FOR_LOAD', 'TRAFFIC', 'DRIVER_CHANGE', 'OTHER'] as const;
export type StopReason = (typeof STOP_REASONS)[number];
export const STOP_SYSTEM_ACTOR: AuditActor = { role: 'system', sessionId: 'stop-journal' };

export type JournalRow = { latitude: number; longitude: number; speedKmh: number | null; recordedAt: Date; receivedAt: Date; rawJson: string | null };
export type StandstillSpan = { startAt: Date; endAt: Date; seconds: number; latitude: number; longitude: number; open: boolean; place: string | null; slowAround: boolean };
export type Tacho = { breakSec: number; restSec: number; workSec: number; waitSec: number; driveSec: number };

const parse = (raw: string | null): Record<string, unknown> => { try { const value = raw ? JSON.parse(raw) as unknown : null; return value && typeof value === 'object' ? value as Record<string, unknown> : {}; } catch { return {}; } };
const median = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); const middle = Math.floor(sorted.length / 2); return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2; };

function stoppedOf(row: JournalRow, payload: Record<string, unknown>) {
  if (payload.standstill === true) return true;
  if (payload.standstill === false) return false;
  return typeof row.speedKmh === 'number' && row.speedKmh <= STOPPED_KMH;
}
const slowOf = (row: JournalRow, payload: Record<string, unknown>) => !stoppedOf(row, payload) && typeof row.speedKmh === 'number' && row.speedKmh < SLOW_KMH;

/**
 * The standstills in a stored GPS history (any order), oldest first. A parked truck keeps one row with the moment it stopped
 * (Webfleet repeats that position), so a standstill ends when the next row moves, or — while it still stands — at the
 * last contact. Unlike the arrival check a single row is enough.
 */
export function standstillSpans(history: JournalRow[], now: Date): StandstillSpan[] {
  const rows = [...history].sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime()).map((row) => ({ row, payload: parse(row.rawJson) }));
  const spans: StandstillSpan[] = [];
  let run: typeof rows = [];
  let gap = 0;
  const close = (next: (typeof rows)[number] | null) => {
    if (!run.length) return;
    const first = run[0]!;
    const last = run.at(-1)!;
    const contact = typeof last.payload.lastContactAt === 'string' ? Date.parse(last.payload.lastContactAt) : Number.NaN;
    const open = next === null;
    const endMs = open
      ? Math.min(now.getTime(), Math.max(last.row.recordedAt.getTime(), Number.isFinite(contact) ? contact : last.row.receivedAt.getTime()))
      : next.row.recordedAt.getTime();
    const startIndex = rows.indexOf(first);
    const around = (from: number, to: number) => rows.filter((item) => item.row.recordedAt.getTime() >= from && item.row.recordedAt.getTime() <= to && slowOf(item.row, item.payload)).length;
    const slowBefore = startIndex > 0 ? around(first.row.recordedAt.getTime() - AROUND_MS, first.row.recordedAt.getTime()) : 0;
    const slowAfter = open ? 0 : around(endMs, endMs + AROUND_MS);
    const place = run.map((item) => item.payload.address).find((value): value is string => typeof value === 'string' && value.trim().length > 0) ?? null;
    spans.push({
      startAt: first.row.recordedAt, endAt: new Date(endMs), seconds: Math.max(0, Math.round((endMs - first.row.recordedAt.getTime()) / 1000)),
      latitude: Math.round(median(run.map((item) => item.row.latitude)) * 1e6) / 1e6, longitude: Math.round(median(run.map((item) => item.row.longitude)) * 1e6) / 1e6,
      open, place: place ? place.trim().slice(0, 200) : null, slowAround: slowBefore >= 2 && slowAfter >= 2
    });
    run = [];
    gap = 0;
  };
  let firstMoving: (typeof rows)[number] | null = null;
  for (const item of rows) {
    const last = run.at(-1);
    if (!stoppedOf(item.row, item.payload)) {
      if (!last) continue;
      gap += 1;
      if (gap === 1) firstMoving = item;
      if (gap > GAP_ROWS || item.row.recordedAt.getTime() - last.row.recordedAt.getTime() > GAP_SECONDS * 1000) close(firstMoving);
      continue;
    }
    if (last && (gap && item.row.recordedAt.getTime() - last.row.recordedAt.getTime() > GAP_SECONDS * 1000
      || distanceMeters(item.row.latitude, item.row.longitude, run[0]!.row.latitude, run[0]!.row.longitude) > SPREAD_METERS)) close(gap ? firstMoving : item);
    gap = 0;
    firstMoving = null;
    run.push(item);
  }
  if (run.length) close(gap ? firstMoving : null);
  return spans;
}

/**
 * Why the truck stood, from where it stood, the tachograph shares, the length and the traffic around it; in this order.
 * Crawling into a car park also looks slow, so a standstill at an Autohof, Rastplatz or filling station is never a jam.
 */
export function classifyStop(input: { seconds: number; atTourStop: boolean; tacho: Tacho; slowAround: boolean; trafficNotice: boolean; placeKind?: string | null }): StopKind {
  if (input.atTourStop) return 'AT_STOP';
  const { breakSec, restSec, workSec, waitSec, driveSec } = input.tacho;
  const known = breakSec + restSec + workSec + waitSec + driveSec;
  if (known >= input.seconds / 2 && known > 0) {
    const top = Math.max(breakSec, restSec, workSec, waitSec, driveSec);
    if (top === restSec) return 'DAILY_REST';
    if (top === breakSec) return input.seconds > BREAK_MAX_SECONDS && input.seconds < DAILY_REST_SECONDS ? 'BREAK_LONG' : input.seconds >= DAILY_REST_SECONDS ? 'DAILY_REST' : 'BREAK';
    if (top === driveSec) return 'TRAFFIC';
    if (top === waitSec) return 'WAITING';
    return 'WORK';
  }
  if (input.seconds >= DAILY_REST_SECONDS) return 'DAILY_REST';
  if (input.seconds >= BREAK_MIN_SECONDS && input.seconds <= BREAK_MAX_SECONDS) return 'BREAK';
  if (!input.placeKind && (input.slowAround || input.trafficNotice)) return 'TRAFFIC';
  return 'UNKNOWN';
}

/** The kind of place Webfleet names: shown next to the reason, never a reason by itself. */
export function placeKindOf(place: string | null): string | null {
  if (!place) return null;
  if (/autohof/i.test(place)) return 'Autohof';
  if (/rast(stätte|staette|hof|platz|anlage)/i.test(place)) return 'Rastplatz';
  if (/tankstelle|\baral\b|\bshell\b|\besso\b|\btotal\b|\bjet\b|\bomv\b|\bavia\b/i.test(place)) return 'Tankstelle';
  if (/parkplatz|\bp\s*\+\s*r\b/i.test(place)) return 'Parkplatz';
  return null;
}

const TACHO_FIELD: Record<StopActivityKind, keyof Tacho> = { DAILY_REST: 'restSec', BREAK: 'breakSec', WAITING: 'waitSec', WORKING: 'workSec' };
/** Work state 5 is driving: the driver did not switch the tachograph while the truck stood, typical in a queue or a jam. */
const DRIVING_STATE = 5;

type Db = Pick<PrismaClient, 'vehicleIntegration' | 'vehicleTelemetry' | 'vehicleStop' | 'stop' | 'notification' | 'auditLog'>;
type StopRow = { id: string; tourId: string; latitude: number; longitude: number; arrivalRadiusMeters: number | null; arrivedAt: Date | null; completedAt: Date | null;
  appointmentAt: Date | null; appointmentWindowStartAt: Date | null; plannedAt: Date | null };

/**
 * The truck's standstills with why it stood (owner, 30.11.2026). Every 5 minutes the stored Webfleet GPS of each bound truck
 * is cut into standstills of 15 min or more. While one is open, the tachograph state Webfleet already sent (server memory)
 * adds its seconds to the standstill — only the kind of activity, never the driver. No Webfleet call of its own.
 */
export class StopJournal {
  private nextRunAt = 0;
  private nextPurgeAt = 0;
  private firstRun = true;

  constructor(private readonly db: Db, private readonly store: Pick<WebfleetLiveStore, 'driverOn' | 'activity' | 'drivingTimes'> | null, private readonly retentionDays = stopHistoryRetentionDays()) {}

  private tachoNow(objectUid: string, now: Date): { field: keyof Tacho; since: Date | null } | null {
    const driver = this.store?.driverOn(objectUid, now);
    if (!driver?.driverUid) return null;
    const tacho = this.store!.activity(driver.driverUid);
    const since = tacho && tacho.workState === driver.workState && tacho.since ? new Date(tacho.since) : null;
    if (driver.workState === DRIVING_STATE) return { field: 'driveSec', since };
    const activity = stopActivityOf({ workState: driver.workState, activitySince: since?.toISOString() ?? null, times: this.store!.drivingTimes(driver.driverUid), now });
    return activity ? { field: TACHO_FIELD[activity.kind], since } : null;
  }

  private async tourStopAt(vehicleId: string, span: StandstillSpan): Promise<StopRow | null> {
    const stops = await this.db.stop.findMany({
      where: { tour: { vehicleId, status: { in: ['ACTIVE', 'COMPLETED', 'QUEUED'] } }, OR: [{ completedAt: null }, { completedAt: { gte: new Date(span.startAt.getTime() - 3600_000) } }] },
      select: { id: true, tourId: true, latitude: true, longitude: true, arrivalRadiusMeters: true, arrivedAt: true, completedAt: true, appointmentAt: true, appointmentWindowStartAt: true, plannedAt: true },
      take: 50
    });
    return stops.find((stop) => {
      if (stop.latitude === null || stop.longitude === null) return false;
      const radius = (stop.arrivalRadiusMeters ?? ZONE_METERS) + ZONE_MARGIN_METERS;
      if (distanceMeters(span.latitude, span.longitude, stop.latitude, stop.longitude) > radius) return false;
      const from = stop.arrivedAt ?? autoWindowStart(stop);
      return (!from || from.getTime() <= span.endAt.getTime() + 3600_000) && (!stop.completedAt || stop.completedAt.getTime() >= span.startAt.getTime() - 3600_000);
    }) as StopRow | undefined ?? null;
  }

  async run(now = new Date(), force = false) {
    if (!force && now.getTime() < this.nextRunAt) return { saved: 0 };
    this.nextRunAt = now.getTime() + RUN_EVERY_MS;
    const since = new Date(now.getTime() - (this.firstRun ? FIRST_LOOKBACK_MS : LOOKBACK_MS));
    const bindings = await this.db.vehicleIntegration.findMany({ where: { provider: 'WEBFLEET', status: 'ACTIVE' }, select: { vehicleId: true, externalId: true } });
    let saved = 0;
    for (const binding of bindings) saved += await this.vehicle(binding.vehicleId, binding.externalId, since, now);
    this.firstRun = false;
    if (now.getTime() >= this.nextPurgeAt) { this.nextPurgeAt = now.getTime() + PURGE_EVERY_MS; await this.purge(now); }
    return { saved };
  }

  private async vehicle(vehicleId: string, objectUid: string, since: Date, now: Date) {
    const select = { latitude: true, longitude: true, speedKmh: true, recordedAt: true, receivedAt: true, rawJson: true } as const;
    // The row before the window too: a truck parked for hours has one row from the moment it stopped.
    const [before, rows] = await Promise.all([
      this.db.vehicleTelemetry.findFirst({ where: { vehicleId, recordedAt: { lt: since } }, orderBy: { recordedAt: 'desc' }, select }),
      this.db.vehicleTelemetry.findMany({ where: { vehicleId, recordedAt: { gte: since } }, orderBy: { recordedAt: 'asc' }, select, take: 10_000 })
    ]);
    const spans = standstillSpans(before ? [before, ...rows] : rows, now).filter((span) => span.seconds >= MIN_STOP_SECONDS || span.open);
    let saved = 0;
    for (const span of spans) {
      const existing = await this.db.vehicleStop.findFirst({
        where: { vehicleId, startAt: { lte: span.endAt }, endAt: { gte: new Date(span.startAt.getTime() - GAP_SECONDS * 1000) } },
        orderBy: { startAt: 'asc' }
      });
      if (!existing && span.seconds < MIN_STOP_SECONDS) continue;
      const tacho: Tacho = existing
        ? { breakSec: existing.tachoBreakSec, restSec: existing.tachoRestSec, workSec: existing.tachoWorkSec, waitSec: existing.tachoWaitSec, driveSec: existing.tachoDriveSec }
        : { breakSec: 0, restSec: 0, workSec: 0, waitSec: 0, driveSec: 0 };
      let sampledAt = existing?.tachoSampledAt ?? null;
      if (span.open) {
        const current = this.tachoNow(objectUid, now);
        const from = Math.max(span.startAt.getTime(), sampledAt?.getTime() ?? 0, current?.since?.getTime() ?? 0, now.getTime() - MAX_SAMPLE_MS);
        if (current && now.getTime() > from) tacho[current.field] += Math.round((now.getTime() - from) / 1000);
        sampledAt = now;
      }
      const startAt = existing && existing.startAt < span.startAt ? existing.startAt : span.startAt;
      const endAt = existing && existing.endAt > span.endAt ? existing.endAt : span.endAt;
      const seconds = Math.round((endAt.getTime() - startAt.getTime()) / 1000);
      const full = { ...span, startAt, endAt, seconds };
      const atStop = await this.tourStopAt(vehicleId, full);
      const trafficNotice = !atStop && await this.db.notification.count({
        where: { vehicleId, type: 'TRAFFIC_DELAY', createdAt: { gte: new Date(startAt.getTime() - AROUND_MS), lte: endAt } }
      }) > 0;
      const kind = classifyStop({ seconds, atTourStop: Boolean(atStop), tacho, slowAround: span.slowAround, trafficNotice, placeKind: placeKindOf(span.place ?? existing?.place ?? null) });
      const data = {
        startAt, endAt, seconds, open: span.open, latitude: span.latitude, longitude: span.longitude, place: span.place ?? existing?.place ?? null,
        tourId: atStop?.tourId ?? null, stopId: atStop?.id ?? null, kind,
        tachoBreakSec: tacho.breakSec, tachoRestSec: tacho.restSec, tachoWorkSec: tacho.workSec, tachoWaitSec: tacho.waitSec, tachoDriveSec: tacho.driveSec, tachoSampledAt: sampledAt
      };
      if (existing) await this.db.vehicleStop.update({ where: { id: existing.id }, data });
      else await this.db.vehicleStop.upsert({ where: { vehicleId_startAt: { vehicleId, startAt } }, create: { vehicleId, ...data }, update: data });
      saved += 1;
    }
    // A standstill that was open but is no longer in the GPS as standing (the truck drove off between passes) is closed.
    await this.db.vehicleStop.updateMany({ where: { vehicleId, open: true, endAt: { lt: new Date(now.getTime() - 2 * RUN_EVERY_MS) } }, data: { open: false } });
    return saved;
  }

  /** Standstills hold a place: they go after STOP_HISTORY_RETENTION_DAYS (90 by default). */
  async purge(now = new Date(), actor = STOP_SYSTEM_ACTOR) {
    const before = new Date(now.getTime() - this.retentionDays * 86_400_000);
    const { count } = await this.db.vehicleStop.deleteMany({ where: { endAt: { lt: before } } });
    if (count) await writeAuditLog(this.db as unknown as PrismaClient, actor, { action: 'STOP_HISTORY_PURGED', entityType: 'VehicleStop', entityId: 'retention', metadata: { deleted: count, retentionDays: this.retentionDays, before: before.toISOString() } });
    return { deleted: count };
  }
}

export function stopHistoryRetentionDays(env: NodeJS.ProcessEnv = process.env) {
  const value = Number(env.STOP_HISTORY_RETENTION_DAYS);
  return Number.isInteger(value) && value >= 1 && value <= 3650 ? value : DEFAULT_STOP_HISTORY_RETENTION_DAYS;
}

export type StopRecord = {
  id: string; vehicleId: string; vehicleNumber: string; startAt: string; endAt: string; seconds: number; open: boolean;
  latitude: number; longitude: number; place: string | null; placeKind: string | null; kind: StopKind;
  tourId: string | null; orderNumber: string | null;
  tacho: Tacho; reason: StopReason | null; reasonNote: string | null; reasonBy: string | null; reasonAt: string | null;
};
export type StopSummary = { vehicleId: string; vehicleNumber: string; seconds: Record<StopKind, number>; totalSeconds: number; count: number };
export type StopReport = { from: string; to: string; stops: StopRecord[]; truncated: boolean; vehicles: StopSummary[]; totals: Record<StopKind, number> };

const LIST_LIMIT = 2000;
const zeroKinds = () => Object.fromEntries(STOP_KINDS.map((kind) => [kind, 0])) as Record<StopKind, number>;
const kindOf = (value: string): StopKind => (STOP_KINDS as readonly string[]).includes(value) ? value as StopKind : 'UNKNOWN';
const reasonOf = (value: string | null): StopReason | null => value && (STOP_REASONS as readonly string[]).includes(value) ? value as StopReason : null;

/** Standstills that touch the period: the list (newest first) and, per truck, how long it stood for each reason. */
export async function stopReport(db: Pick<PrismaClient, 'vehicleStop' | 'tour' | 'dispatcher'>, period: { from: string; to: string; start: Date; end: Date }, filter: { vehicleId?: string; kinds?: StopKind[] } = {}): Promise<StopReport> {
  const where = { startAt: { lt: period.end }, endAt: { gt: period.start }, ...(filter.vehicleId ? { vehicleId: filter.vehicleId } : {}) };
  const rows = await db.vehicleStop.findMany({ where, orderBy: { startAt: 'desc' }, include: { vehicle: { select: { vehicleNumber: true } } } });
  const summaries = new Map<string, StopSummary>();
  const totals = zeroKinds();
  for (const row of rows) {
    const kind = kindOf(row.kind);
    const summary = summaries.get(row.vehicleId) ?? { vehicleId: row.vehicleId, vehicleNumber: row.vehicle.vehicleNumber, seconds: zeroKinds(), totalSeconds: 0, count: 0 };
    summary.seconds[kind] += row.seconds;
    summary.totalSeconds += row.seconds;
    summary.count += 1;
    totals[kind] += row.seconds;
    summaries.set(row.vehicleId, summary);
  }
  const listed = rows.filter((row) => !filter.kinds?.length || filter.kinds.includes(kindOf(row.kind)));
  const shown = listed.slice(0, LIST_LIMIT);
  const tourIds = [...new Set(shown.map((row) => row.tourId).filter((id): id is string => Boolean(id)))];
  const dispatcherIds = [...new Set(shown.map((row) => row.reasonByDispatcherId).filter((id): id is string => Boolean(id)))];
  const [tours, dispatchers] = await Promise.all([
    tourIds.length ? db.tour.findMany({ where: { id: { in: tourIds } }, select: { id: true, orderNumber: true } }) : [],
    dispatcherIds.length ? db.dispatcher.findMany({ where: { id: { in: dispatcherIds } }, select: { id: true, displayName: true } }) : []
  ]);
  const orderOf = new Map(tours.map((tour) => [tour.id, tour.orderNumber]));
  const nameOf = new Map(dispatchers.map((dispatcher) => [dispatcher.id, dispatcher.displayName]));
  return {
    from: period.from, to: period.to, truncated: listed.length > shown.length,
    stops: shown.map((row) => ({
      id: row.id, vehicleId: row.vehicleId, vehicleNumber: row.vehicle.vehicleNumber, startAt: row.startAt.toISOString(), endAt: row.endAt.toISOString(),
      seconds: row.seconds, open: row.open, latitude: row.latitude, longitude: row.longitude, place: row.place, placeKind: placeKindOf(row.place), kind: kindOf(row.kind),
      tourId: row.tourId, orderNumber: row.tourId ? orderOf.get(row.tourId) ?? null : null,
      tacho: { breakSec: row.tachoBreakSec, restSec: row.tachoRestSec, workSec: row.tachoWorkSec, waitSec: row.tachoWaitSec, driveSec: row.tachoDriveSec },
      reason: reasonOf(row.reason), reasonNote: row.reasonNote, reasonBy: row.reasonByDispatcherId ? nameOf.get(row.reasonByDispatcherId) ?? null : row.reason ? 'общий вход' : null,
      reasonAt: row.reasonAt?.toISOString() ?? null
    })),
    vehicles: [...summaries.values()].sort((a, b) => a.vehicleNumber.localeCompare(b.vehicleNumber, 'de', { numeric: true })),
    totals
  };
}

export class StopReasonError extends Error {
  constructor(message: string, readonly statusCode: number) { super(message); }
}

/**
 * A dispatcher says why the truck stood. Only the one who leads the truck (taken, free on their line, or covering), the admin
 * and the shared login; clearing the reason is the same change.
 */
export async function setStopReason(db: PrismaClient, id: string, input: { reason: StopReason | null; note?: string | null },
  actor: { role: 'admin' | 'dispatcher'; sessionId: string; dispatcherId?: string | null }, now = new Date()) {
  const stop = await db.vehicleStop.findUnique({ where: { id }, select: { id: true, vehicleId: true, reason: true } });
  if (!stop) throw new StopReasonError('Стоянка не найдена: возможно, она старше 90 дней.', 404);
  if (actor.dispatcherId && actor.role !== 'admin' && !await mayChangeVehicle(db, actor.dispatcherId, stop.vehicleId, now)) throw new StopReasonError(NOT_YOUR_VEHICLE, 403);
  const updated = await db.vehicleStop.update({
    where: { id },
    data: { reason: input.reason, reasonNote: input.reason ? input.note || null : null, reasonByDispatcherId: input.reason ? actor.dispatcherId ?? null : null, reasonAt: input.reason ? now : null }
  });
  await writeAuditLog(db, { role: actor.role, sessionId: actor.sessionId, dispatcherId: actor.dispatcherId ?? undefined }, {
    action: 'STOP_REASON_SET', entityType: 'VehicleStop', entityId: id,
    metadata: { vehicleId: stop.vehicleId, previous: stop.reason, reason: input.reason, withNote: Boolean(updated.reasonNote) }
  });
  return { id, reason: reasonOf(updated.reason), reasonNote: updated.reasonNote, reasonAt: updated.reasonAt?.toISOString() ?? null };
}
