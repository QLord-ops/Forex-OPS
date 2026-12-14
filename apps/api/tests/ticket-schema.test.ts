import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { PrismaClient } from '../src/generated/sqlite-client/index.js';
import { migrateTestDatabase } from './test-database.js';

let db: PrismaClient;
let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ops-ticket-schema-'));
  db = new PrismaClient({ datasources: { db: { url: `file:${join(directory, 'test.db')}` } } });
  await migrateTestDatabase(db);
}, 20_000);
afterAll(async () => { await db?.$disconnect(); if (directory) await rm(directory, { recursive: true, force: true }); });

it('a ticket starts open, and one cause opens only one', async () => {
  const ticket = await db.ticket.create({ data: { kind: 'IMPORT_DOUBT', title: 'Auftrag 71125151: 2 поля под сомнением', dedupKey: 'import-doubt:doc1', documentId: 'doc1' } });
  expect(ticket).toMatchObject({ status: 'OPEN', detailsJson: '{}', description: null, resolvedAt: null, githubIssueNumber: null, githubIssueUrl: null });
  await expect(db.ticket.create({ data: { kind: 'IMPORT_DOUBT', title: 'again', dedupKey: 'import-doubt:doc1' } })).rejects.toThrow();
  // Reports written by hand carry no key and never collide.
  await db.ticket.create({ data: { kind: 'MANUAL', title: 'a' } });
  await db.ticket.create({ data: { kind: 'MANUAL', title: 'b' } });
  expect(await db.ticket.count({ where: { status: 'OPEN' } })).toBe(3);
});
