import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '../src/generated/sqlite-client/index.js';
import { PushService } from '../src/services/push.js';
import { TerminDigestService, digestHorizon, digestPush, dueDigestSlot } from '../src/services/termin-digest.js';
import { asAppDatabase, migrateTestDatabase } from './test-database.js';

let directory: string;
let sqlite: PrismaClient;
const db = () => asAppDatabase(sqlite);
// Monday 14.12.2026, winter time: Berlin = UTC+1.
const monday = (time: string) => new Date(`2026-12-14T${time}:00+01:00`);
const ids: Record<string, string> = {};

async function tour(vehicle: string, orderNumber: string, status: string, stops: Array<Partial<{ company: string; terminRequired: boolean; appointmentAt: Date; plannedAt: Date; completedAt: Date; latitude: number; address: string }>>, plannedStartAt: Date | null = null) {
  return sqlite.tour.create({ data: { vehicleId: ids[vehicle]!, orderNumber, status, plannedStartAt, trailerPlate: 'GÖ-FX 503',
    stops: { create: stops.map((stop, index) => ({ sequence: index + 1, type: index ? 'UNLOAD' : 'LOAD', company: stop.company ?? 'Volkswagen AG', address: stop.address ?? `Werkstraße ${index + 1}, 38440 Wolfsburg`, city: 'Wolfsburg',
      latitude: stop.latitude ?? 52 + index, longitude: 10, terminRequired: stop.terminRequired ?? false, appointmentAt: stop.appointmentAt ?? null, plannedAt: stop.plannedAt ?? null, completedAt: stop.completedAt ?? null })) } } });
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ops-termin-digest-'));
  sqlite = new PrismaClient({ datasources: { db: { url: `file:${join(directory, 'test.db')}` } } });
  await migrateTestDatabase(sqlite);
  for (const number of ['101', '102', '103']) ids[number] = (await sqlite.vehicle.create({ data: { vehicleNumber: number } })).id;
}, 20000);
beforeEach(async () => { await sqlite.tour.deleteMany(); await sqlite.integrationSyncState.deleteMany(); await sqlite.pushSubscription.deleteMany(); });
afterAll(async () => { await sqlite?.$disconnect(); if (directory) await rm(directory, { recursive: true, force: true }); });

describe('when the reminder is due', () => {
  it('four slots on a weekday, none before 16:15 and none on the weekend', () => {
    expect(dueDigestSlot(monday('16:14'))).toBeNull();
    expect(dueDigestSlot(monday('16:15'))?.key).toBe('2026-12-14T16:15');
    expect(dueDigestSlot(monday('16:50'))?.key).toBe('2026-12-14T16:45');
    expect(dueDigestSlot(monday('18:00'))?.key).toBe('2026-12-14T17:00');
    expect(dueDigestSlot(new Date('2026-12-12T16:30:00+01:00'))).toBeNull();
    expect(dueDigestSlot(new Date('2026-12-13T16:30:00+01:00'))).toBeNull();
  });
  it('looks to the end of the next working day; Friday looks to Monday night', () => {
    expect(digestHorizon(monday('16:15')).toISOString()).toBe(new Date('2026-12-16T00:00:00+01:00').toISOString());
    expect(digestHorizon(new Date('2026-12-18T16:15:00+01:00')).toISOString()).toBe(new Date('2026-12-22T00:00:00+01:00').toISOString());
  });
});

describe('stops that still wait for their Termin', () => {
  it('only required, open stops without a Termin, in running and queued tours', async () => {
    await tour('101', 'A-1', 'ACTIVE', [
      { terminRequired: true, completedAt: monday('08:00') },
      { terminRequired: true },
      { terminRequired: true, appointmentAt: monday('20:00') },
      { company: 'Spedition Klein' }
    ]);
    await tour('102', 'A-2', 'QUEUED', [{ terminRequired: true }]);
    await tour('103', 'A-3', 'COMPLETED', [{ terminRequired: true }]);
    const rows = await new TerminDigestService(db()).missing(monday('16:15'));
    expect(rows.map((row) => `${row.vehicleNumber}/${row.orderNumber}/${row.sequence}`)).toEqual(['101/A-1/2', '102/A-2/1']);
    expect(rows[0]).toMatchObject({ company: 'Volkswagen AG', trailerPlate: 'GÖ-FX 503', type: 'UNLOAD' });
  });
  it('a stop served under the Termin of its place does not wait for its own', async () => {
    await tour('101', 'A-1', 'ACTIVE', [
      { terminRequired: true, appointmentAt: monday('20:00'), latitude: 52, address: 'Werkstraße 1, 38440 Wolfsburg' },
      { terminRequired: true, latitude: 52, address: 'Werkstraße 1, 38440 Wolfsburg' }
    ]);
    expect(await new TerminDigestService(db()).missing(monday('16:15'))).toEqual([]);
  });
  it('a stop planned after the next working day is left for later', async () => {
    await tour('101', 'A-1', 'QUEUED', [{ terminRequired: true }], new Date('2026-12-17T08:00:00+01:00'));
    await tour('102', 'A-2', 'QUEUED', [{ terminRequired: true }], new Date('2026-12-15T08:00:00+01:00'));
    expect((await new TerminDigestService(db()).missing(monday('16:15'))).map((row) => row.orderNumber)).toEqual(['A-2']);
  });
});

describe('the push of a slot', () => {
  const keys = { publicKey: 'p', privateKey: 'k', subject: 'mailto:x@example.com' };
  it('goes once per slot, only to the phones whose trucks miss a Termin', async () => {
    await tour('101', 'A-1', 'ACTIVE', [{ terminRequired: true }]);
    const anna = await sqlite.dispatcher.create({ data: { login: 'anna', displayName: 'Anna', role: 'dispatcher', passwordHash: 'x' } });
    const ben = await sqlite.dispatcher.create({ data: { login: 'ben', displayName: 'Ben', role: 'dispatcher', passwordHash: 'x' } });
    await sqlite.pushSubscription.createMany({ data: [
      { endpoint: 'https://push.example/anna', p256dh: 'a', auth: 'a', dispatcherId: anna.id },
      { endpoint: 'https://push.example/ben', p256dh: 'b', auth: 'b', dispatcherId: ben.id }
    ] });
    const sent: Array<{ endpoint: string; payload: { title: string; body: string } }> = [];
    const push = new PushService(db(), keys, async (subscription, payload) => { sent.push({ endpoint: subscription.endpoint, payload: JSON.parse(payload) }); });
    const service = new TerminDigestService(db());
    const run = (at: Date) => service.runIfDue((build, now) => push.broadcast(build, async (dispatcherId) => (vehicleId) => dispatcherId === anna.id && vehicleId === ids['101'], now), at);
    expect(await run(monday('16:14'))).toBe('NOT_DUE');
    expect(await run(monday('16:15'))).toBe('SENT');
    expect(await run(monday('16:16'))).toBe('DONE');
    expect(sent.map((item) => item.endpoint)).toEqual(['https://push.example/anna']);
    expect(sent[0]!.payload.title).toBe('Termin нет: 1 машина');
    expect(sent[0]!.payload.body).toContain('101');
    expect(await run(monday('16:30'))).toBe('SENT');
    await sqlite.stop.updateMany({ data: { appointmentAt: monday('20:00') } });
    expect(await run(monday('16:45'))).toBe('NOTHING_MISSING');
    // A slot the server slept through is not pushed late.
    expect(await run(monday('17:30'))).toBe('NOT_DUE');
    expect(sent).toHaveLength(2);
  });
  it('no text for a dispatcher none of whose trucks waits', () => {
    expect(digestPush([], '2026-12-14T16:15')).toBeNull();
  });
});
