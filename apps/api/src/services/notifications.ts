import type { PrismaClient } from '@prisma/client';
import { ANSWER_REQUIRED_TYPES, prioritize, stackByTruck } from './notification-priority.js';
import type { TourService } from './tours.js';

const LIST_LIMIT = 300;

export type DwellSeverity = 'NONE' | 'WARNING' | 'CRITICAL';

type DwellStop = {
  arrivedAt: Date | null;
  completedAt?: Date | null;
  serviceMinMinutes: number;
  serviceMaxMinutes: number;
};

export function calculateDwellState(stop: DwellStop | null | undefined, now = new Date()): {
  dwellMinutes: number | null;
  dwellSeverity: DwellSeverity;
} {
  if (!stop?.arrivedAt || stop.completedAt) return { dwellMinutes: null, dwellSeverity: 'NONE' };

  const dwellMinutes = Math.max(0, Math.floor((now.getTime() - stop.arrivedAt.getTime()) / 60_000));
  if (now.getTime() - stop.arrivedAt.getTime() > stop.serviceMaxMinutes * 60_000) {
    return { dwellMinutes, dwellSeverity: 'CRITICAL' };
  }
  if (now.getTime() - stop.arrivedAt.getTime() > stop.serviceMinMinutes * 60_000) {
    return { dwellMinutes, dwellSeverity: 'WARNING' };
  }
  return { dwellMinutes, dwellSeverity: 'NONE' };
}

/** Durable notifications, not browser timers: missed arrivals survive app restarts. */
export class NotificationService {
  constructor(private readonly db: PrismaClient, private readonly tours: TourService,
    private readonly restingAt: (vehicleId: string, stopId: string) => boolean = () => false) {}

  async refresh(now = new Date()) {
    const vehicles = await this.db.vehicle.findMany({
      where: { tours: { some: { status: 'ACTIVE' } } },
      include: { tours: { where: { status: 'ACTIVE' }, include: { stops: { orderBy: { sequence: 'asc' } } } } }
    });
    for (const vehicle of vehicles) {
      const stop = vehicle.tours[0]?.stops.find(item => !item.completedAt);
      if (!stop || this.restingAt(vehicle.id, stop.id)) continue;
      // Arrival comes only from the GPS zone; a calculated position never raises an arrival prompt.
      const dwell = calculateDwellState(stop, now);
      if (dwell.dwellSeverity !== 'NONE') {
        const dedupKey = `dwell:${stop.id}`;
        const existing = await this.db.notification.findUnique({ where: { dedupKey } });
        const previousSeverity = existing ? getPayloadSeverity(existing.payloadJson) : null;
        await this.publish({
          dedupKey, vehicleId: vehicle.id, stopId: stop.id, type: 'LONG_DWELL',
          message: dwell.dwellSeverity === 'CRITICAL'
            ? `Грузовик ${vehicle.vehicleNumber}: критическая стоянка в ${stop.city || stop.address} — более ${stop.serviceMaxMinutes} минут.`
            : `Грузовик ${vehicle.vehicleNumber}: стоянка в ${stop.city || stop.address} превысила ${stop.serviceMinMinutes} минут.`,
          payload: {
            arrivedAt: stop.arrivedAt,
            serviceMinMinutes: stop.serviceMinMinutes,
            serviceMaxMinutes: stop.serviceMaxMinutes,
            dwellMinutes: dwell.dwellMinutes,
            severity: dwell.dwellSeverity
          }
        }, previousSeverity !== null && previousSeverity !== dwell.dwellSeverity);
      }
    }
  }

  async publish(input: { dedupKey: string; vehicleId: string; stopId?: string; type: string; message: string; payload: unknown }, reopen = false) {
    const { payload, ...data } = input;
    // Reopened for everybody: also for an admin who had set it aside.
    if (reopen) await this.db.notificationRead.deleteMany({ where: { notification: { dedupKey: input.dedupKey } } });
    return this.db.notification.upsert({
      where: { dedupKey: input.dedupKey },
      create: { ...data, payloadJson: JSON.stringify(payload) },
      update: {
        message: input.message,
        payloadJson: JSON.stringify(payload),
        ...(reopen ? { acknowledgedAt: null } : {})
      }
    });
  }

  /**
   * Open notifications, most important first: decisions, then risks, then information and what no longer applies; one
   * lead per truck. `readerId`: without those this person set aside for themselves.
   */
  async list(now = new Date(), readerId?: string | null) {
    const where = { acknowledgedAt: null, ...(readerId ? { reads: { none: { dispatcherId: readerId } } } : {}) };
    // The newest ones: with more than LIST_LIMIT open, the oldest 300 hid every new notification (26.11). Questions that
    // wait for their own answer stay however old they are.
    const newest = await this.db.notification.findMany({ where, orderBy: { createdAt: 'desc' }, take: LIST_LIMIT });
    const waiting = newest.length < LIST_LIMIT ? [] : await this.db.notification.findMany({ where: { ...where, type: { in: [...ANSWER_REQUIRED_TYPES] }, id: { notIn: newest.map((item) => item.id) } }, orderBy: { createdAt: 'desc' }, take: LIST_LIMIT });
    const items = [...waiting, ...newest].sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
    const legIds = new Set<string>();
    const stopIds = new Set<string>();
    for (const item of items) {
      if (item.stopId) stopIds.add(item.stopId);
      const payload = parsePayload(item.payloadJson);
      if (typeof payload.legId === 'string') legIds.add(payload.legId);
      if (typeof payload.openStopId === 'string') stopIds.add(payload.openStopId);
    }
    const legs = legIds.size ? await this.db.leg.findMany({ where: { id: { in: [...legIds] } }, select: { id: true, toStopId: true } }) : [];
    for (const leg of legs) stopIds.add(leg.toStopId);
    const stops = stopIds.size ? await this.db.stop.findMany({ where: { id: { in: [...stopIds] } },
      select: { id: true, type: true, arrivedAt: true, completedAt: true, appointmentAt: true, appointmentWindowStartAt: true } }) : [];
    // The badge shows the whole number: «B WY 8242» was cut to «B» at its first space (02.12.2026).
    const vehicleIds = [...new Set(items.map((item) => item.vehicleId))];
    const numbers = new Map((vehicleIds.length ? await this.db.vehicle.findMany({ where: { id: { in: vehicleIds } }, select: { id: true, vehicleNumber: true } }) : [])
      .map((vehicle) => [vehicle.id, vehicle.vehicleNumber]));
    const numbered = items.map((item) => ({ ...item, vehicleNumber: numbers.get(item.vehicleId) ?? null }));
    return stackByTruck(prioritize(numbered, { stops: new Map(stops.map((stop) => [stop.id, stop])), legTarget: new Map(legs.map((leg) => [leg.id, leg.toStopId])) }, now));
  }

  acknowledge(id: string, now = new Date()) {
    return this.db.notification.updateMany({ where: { id, acknowledgedAt: null }, data: { acknowledgedAt: now } });
  }

  acknowledgeMany(ids: string[], now = new Date()) {
    return this.db.notification.updateMany({ where: { id: { in: ids }, acknowledgedAt: null }, data: { acknowledgedAt: now } });
  }

  /** Sets open notifications aside for one person; for everybody else they stay as they are. */
  async setAside(ids: string[], dispatcherId: string, now = new Date()) {
    const open = await this.db.notification.findMany({ where: { id: { in: ids }, acknowledgedAt: null, reads: { none: { dispatcherId } } }, select: { id: true } });
    for (const item of open) {
      await this.db.notificationRead.upsert({ where: { notificationId_dispatcherId: { notificationId: item.id, dispatcherId } }, create: { notificationId: item.id, dispatcherId, readAt: now }, update: {} });
    }
    return { count: open.length };
  }
}

function getPayloadSeverity(payloadJson: string): DwellSeverity | null {
  try {
    const payload = JSON.parse(payloadJson) as { severity?: unknown };
    return payload.severity === 'WARNING' || payload.severity === 'CRITICAL' ? payload.severity : null;
  } catch {
    return null;
  }
}

function parsePayload(payloadJson: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(payloadJson);
    return value && typeof value === 'object' ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}
