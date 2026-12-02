import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { PrismaClient } from '../src/generated/sqlite-client/index.js';
import { migrateTestDatabase } from './test-database.js';

// Owner, 02.12.2026: accounting and IT sign in too, as accounts of their own department.
let db: PrismaClient;
let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ops-staff-department-'));
  db = new PrismaClient({ datasources: { db: { url: `file:${join(directory, 'test.db')}` } } });
  await migrateTestDatabase(db);
}, 20_000);
afterAll(async () => { await db?.$disconnect(); if (directory) await rm(directory, { recursive: true, force: true }); });

it('keeps every account in the dispatch desk unless another department is set', async () => {
  const anna = await db.dispatcher.create({ data: { login: 'anna.dept', displayName: 'Anna', passwordHash: 'x' } });
  expect(anna.department).toBe('dispatch');
  const clara = await db.dispatcher.create({ data: { login: 'clara.dept', displayName: 'Clara', role: 'admin', department: 'accounting', passwordHash: 'x' } });
  expect(clara).toMatchObject({ role: 'admin', department: 'accounting' });
  expect(await db.dispatcher.update({ where: { id: clara.id }, data: { department: 'it' } })).toMatchObject({ department: 'it' });
});
