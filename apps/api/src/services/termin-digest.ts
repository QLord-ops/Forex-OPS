import type { PrismaClient } from '@prisma/client';

import { berlinLocalToDate } from './appointment-match.js';
import { berlinToday } from './order-dates.js';
import { hasTermin, withTerminGroups } from './termin-groups.js';

/** When the dispatchers are reminded of the Termine still missing (owner, 14.12.2026): four times, weekdays only. */
export const TERMIN_DIGEST_SLOTS = ['16:15', '16:30', '16:45', '17:00'] as const;
/** A slot the server missed by more than this (restart, long tick) is not pushed late. */
const SLOT_GRACE_MS = 10 * 60_000;
const WATERMARK = 'SYSTEM:TERMIN_DIGEST';

export type MissingTermin = {
  vehicleId: string; vehicleNumber: string; licensePlate: string | null; trailerPlate: string | null;
  tourId: string; orderNumber: string; tourStatus: string; customerId: string | null; customerName: string | null;
  stopId: string; sequence: number; type: string; company: string | null; city: string | null; address: string;
  /** When the truck is expected at the stop by the plan; null when nothing in the tour tells. */
  expectedAt: string | null;
};

const weekdayOf = (dayKey: string) => new Date(`${dayKey}T12:00:00Z`).getUTCDay();
const nextDay = (dayKey: string) => new Date(new Date(`${dayKey}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
const isWorkday = (dayKey: string) => { const day = weekdayOf(dayKey); return day >= 1 && day <= 5; };

/** The end of the next working day in Germany: Friday looks as far as Monday night. */
export function digestHorizon(now: Date): Date {
  let day = nextDay(berlinToday(now));
  while (!isWorkday(day)) day = nextDay(day);
  return berlinLocalToDate(`${nextDay(day)}T00:00`)!;
}

/** The slot that is due at `now`: the latest one already reached today, null on a weekend or before 16:15. */
export function dueDigestSlot(now: Date): { key: string; at: Date } | null {
  const dayKey = berlinToday(now);
  if (!isWorkday(dayKey)) return null;
  let due: { key: string; at: Date } | null = null;
  for (const slot of TERMIN_DIGEST_SLOTS) {
    const at = berlinLocalToDate(`${dayKey}T${slot}`)!;
    if (now >= at) due = { key: `${dayKey}T${slot}`, at };
  }
  return due;
}

type Push = (build: (visible: (vehicleId: string) => boolean) => { title: string; body: string; tag: string; url: string } | null, now: Date) => Promise<unknown>;

/**
 * Stops whose customer always sends a Termin (`Stop.terminRequired`) and that still have none, in tours that run or wait
 * in the queue. A stop served under the Termin of its place never waits for its own.
 */
export class TerminDigestService {
  constructor(private readonly db: PrismaClient) {}

  /** `horizon`: stops planned later are left out; a stop nobody can date stays in — the truck may be on its way. */
  async missing(now = new Date(), horizon: Date | null = digestHorizon(now)): Promise<MissingTermin[]> {
    const tours = await this.db.tour.findMany({
      where: { status: { in: ['ACTIVE', 'QUEUED'] } },
      orderBy: [{ vehicleId: 'asc' }, { queueIndex: 'asc' }],
      select: {
        id: true, orderNumber: true, status: true, trailerPlate: true, plannedStartAt: true, customerId: true,
        customer: { select: { name: true } },
        vehicle: { select: { id: true, vehicleNumber: true, licensePlate: true, currentTrailerPlate: true } },
        stops: { orderBy: { sequence: 'asc' } }
      }
    });
    const rows: MissingTermin[] = [];
    for (const tour of tours) {
      const stops = withTerminGroups(tour.stops);
      let known: Date | null = tour.plannedStartAt;
      for (const stop of stops) {
        const own = stop.appointmentAt ?? stop.appointmentWindowStartAt ?? stop.plannedAt;
        if (own) known = own;
        if (stop.completedAt || !stop.terminRequired || hasTermin(stop) || stop.terminSharedWithStopId) continue;
        if (horizon && known && known >= horizon) continue;
        rows.push({
          vehicleId: tour.vehicle.id, vehicleNumber: tour.vehicle.vehicleNumber, licensePlate: tour.vehicle.licensePlate,
          trailerPlate: tour.trailerPlate ?? tour.vehicle.currentTrailerPlate, tourId: tour.id, orderNumber: tour.orderNumber, tourStatus: tour.status,
          customerId: tour.customerId, customerName: tour.customer?.name ?? null,
          stopId: stop.id, sequence: stop.sequence, type: stop.type, company: stop.company, city: stop.city, address: stop.address,
          expectedAt: known ? known.toISOString() : null
        });
      }
    }
    return rows.sort((a, b) => a.vehicleNumber.localeCompare(b.vehicleNumber, 'de', { numeric: true }));
  }

  /**
   * Pushes the reminder of the slot that is due, once per slot, to the phones whose trucks still miss a Termin.
   * The watermark row is the lock: of two servers only one claims the slot.
   */
  async runIfDue(push: Push, now = new Date()): Promise<'NOT_DUE' | 'DONE' | 'SENT' | 'NOTHING_MISSING'> {
    const slot = dueDigestSlot(now);
    if (!slot || now.getTime() - slot.at.getTime() > SLOT_GRACE_MS) return 'NOT_DUE';
    await this.db.integrationSyncState.upsert({ where: { id: WATERMARK }, create: { id: WATERMARK, provider: 'SYSTEM' }, update: {} });
    const claimed = await this.db.integrationSyncState.updateMany({
      where: { id: WATERMARK, OR: [{ lastSnapshotAt: null }, { lastSnapshotAt: { lt: slot.at } }] }, data: { lastSnapshotAt: slot.at }
    });
    if (!claimed.count) return 'DONE';
    const rows = await this.missing(now);
    if (!rows.length) return 'NOTHING_MISSING';
    await push((visible) => digestPush(rows.filter((row) => visible(row.vehicleId)), slot.key), now);
    return 'SENT';
  }
}

/** The text of the reminder on the phone; null when none of the trucks is this dispatcher's. */
export function digestPush(rows: MissingTermin[], slotKey: string) {
  const trucks = [...new Set(rows.map((row) => row.vehicleNumber))];
  if (!trucks.length) return null;
  const shown = trucks.slice(0, 6).join(', ');
  return {
    title: `Termin нет: ${trucks.length} ${trucks.length === 1 ? 'машина' : 'маш.'}`,
    body: `${shown}${trucks.length > 6 ? ` и ещё ${trucks.length - 6}` : ''}. Сводка ${slotKey.slice(11)}: запросите Termin.`,
    tag: 'termin-digest',
    url: '/?termin=missing'
  };
}
