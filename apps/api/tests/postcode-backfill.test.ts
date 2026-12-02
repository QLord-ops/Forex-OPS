import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PostcodeBackfill } from '../src/services/postcode-backfill.js';
import { PostcodeFinder } from '../src/services/postcode-finder.js';
import { PrismaClient } from '../src/generated/sqlite-client/index.js';
import { asAppDatabase, migrateTestDatabase } from './test-database.js';

// Owner, 02.12.2026: addresses saved before every address had its postcode are completed by the admin's button.

describe('«Адреса без индекса»', () => {
  let directory: string;
  let db: PrismaClient;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ops-postcode-backfill-'));
    db = new PrismaClient({ datasources: { db: { url: `file:${join(directory, 'test.db')}` } } });
    await migrateTestDatabase(db);
  });
  afterEach(async () => { await db.$disconnect(); await rm(directory, { recursive: true, force: true }); });

  const register = {
    streetPostcodes: vi.fn(async (street: string) => (street.startsWith('Hafen') ? ['28197'] : [])),
    townPostcodes: vi.fn(async (town: string) => (town === 'Bremen' ? ['28195', '28197', '28199'] : town === 'Bovenden' ? ['37120'] : []))
  };

  it('proposes postcodes, writes only what the admin sends, and leaves begun stops and history alone', async () => {
    const vehicle = await db.vehicle.create({ data: { vehicleNumber: '187' } });
    const tour = await db.tour.create({ data: { vehicleId: vehicle.id, orderNumber: '71125151', status: 'ACTIVE', stops: { create: [
      { sequence: 1, type: 'LOAD', company: 'Lager', city: 'Bovenden', address: 'Lager Bovenden', latitude: 51.58, longitude: 9.92, arrivedAt: new Date('2026-12-02T06:00:00Z') },
      { sequence: 2, type: 'UNLOAD', company: 'Seifert', city: 'Bremen', address: 'Hafenstraße 5, Bremen', latitude: 53.1, longitude: 8.8 },
      { sequence: 3, type: 'UNLOAD', company: 'BLG', city: 'Bremen', address: 'Bremen', latitude: 53.1, longitude: 8.8 },
      { sequence: 4, type: 'UNLOAD', company: 'Hydro', city: 'Crimmitschau', address: 'Robert-Koch-Str. 4, 08451 Crimmitschau', latitude: 50.8, longitude: 12.4 }
    ] } }, include: { stops: { orderBy: { sequence: 'asc' } } } });
    const rule = await db.addressRule.create({ data: { pattern: 'forex bovenden', kind: 'SITE', company: 'Forex', street: 'Mühlenweg 78', city: 'Bovenden', latitude: 51.58, longitude: 9.92 } });
    const changed = vi.fn();
    const backfill = new PostcodeBackfill(asAppDatabase(db), new PostcodeFinder({ register }), async () => [], async () => [], changed);

    const gaps = await backfill.check();
    expect(gaps.map((gap) => [gap.kind, gap.title, gap.proposal?.postalCode ?? null, gap.candidates])).toEqual([
      ['RULE', 'Правило «forex bovenden»', '37120', []],
      ['STOP', 'LKW 187 · 71125151 · точка 2', '28197', []],
      ['STOP', 'LKW 187 · 71125151 · точка 3', null, ['28195', '28197', '28199']]
    ]);

    const [, seifert, blg] = tour.stops;
    const result = await backfill.fill([
      { kind: 'RULE', id: rule.id, postalCode: '37120' },
      { kind: 'STOP', id: seifert!.id, postalCode: '28197' },
      { kind: 'STOP', id: blg!.id, postalCode: '28199' },
      { kind: 'STOP', id: tour.stops[0]!.id, postalCode: '37120' }
    ], { role: 'admin', sessionId: 's1' }, new Date('2026-12-02T10:00:00Z'));
    expect(result).toEqual({ filled: 3, skipped: [{ id: tour.stops[0]!.id, reason: 'точка уже начата или тур завершён' }] });
    expect(changed).toHaveBeenCalledTimes(1);

    const stops = await db.stop.findMany({ where: { tourId: tour.id }, orderBy: { sequence: 'asc' } });
    expect(stops.map((stop) => stop.address)).toEqual(['Lager Bovenden', 'Hafenstraße 5, 28197 Bremen', '28199 Bremen', 'Robert-Koch-Str. 4, 08451 Crimmitschau']);
    expect(stops[1]).toMatchObject({ latitude: 53.1, longitude: 8.8 });
    expect((await db.addressRule.findUniqueOrThrow({ where: { id: rule.id } })).postalCode).toBe('37120');
    const audit = await db.auditLog.findMany({ where: { action: 'POSTCODE_FILLED' } });
    expect(audit).toHaveLength(3);
    expect(audit.find((row) => row.entityId === seifert!.id)).toMatchObject({ entityType: 'Stop', tourId: tour.id });

    // Filled once, never twice.
    expect(await backfill.fill([{ kind: 'STOP', id: seifert!.id, postalCode: '28195' }], undefined)).toEqual({ filled: 0, skipped: [{ id: seifert!.id, reason: 'уже с индексом' }] });
    expect(await backfill.check()).toEqual([]);
  });
});
