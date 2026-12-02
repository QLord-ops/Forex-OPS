import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrismaClient as PostgresPrismaClient } from '@prisma/client';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PrismaClient } from '../src/generated/sqlite-client/index.js';
import { registerDispatcherRoutes } from '../src/routes/dispatchers.js';
import { registerVehicleAssignmentRoutes } from '../src/routes/vehicle-assignment.js';
import { startCover, teamOverview } from '../src/services/covers.js';
import { CustomerService } from '../src/services/customers.js';
import { hashDispatcherPassword, registerDispatcherAuth } from '../src/services/dispatcher-auth.js';
import { asAppDatabase, migrateTestDatabase } from './test-database.js';

// Owner, 02.12.2026: accounting and IT get accounts of their own; only the dispatch desk runs trucks, lines and covers.
const ORIGIN = 'https://ops.test';
const adminPasswordHash = hashDispatcherPassword('break glass admin');
let directory: string;
let sqlite: PrismaClient;
let app: FastifyInstance;
const db = () => asAppDatabase(sqlite);

async function login(body: Record<string, string>) {
  const response = await app.inject({ method: 'POST', url: '/auth/login', headers: { origin: ORIGIN }, payload: body });
  const cookie = String(response.headers['set-cookie'] ?? '').split(';')[0];
  return { body: response.json(), headers: { origin: ORIGIN, cookie, 'x-csrf-token': response.json().csrfToken ?? '' } };
}

const assign = (headers: Record<string, string>, vehicleId: string, payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: `/vehicles/${vehicleId}/assignment`, headers, payload });

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ops-staff-departments-'));
  sqlite = new PrismaClient({ datasources: { db: { url: `file:${join(directory, 'test.db')}` } } });
  await migrateTestDatabase(sqlite);
  app = Fastify();
  registerDispatcherAuth(app, sqlite as never, { adminPasswordHash, dispatcherPasswordHash: hashDispatcherPassword('shared dispatcher'), secret: 's'.repeat(32), origins: [ORIGIN] });
  registerDispatcherRoutes(app, sqlite as unknown as PostgresPrismaClient);
  registerVehicleAssignmentRoutes(app, sqlite as unknown as PostgresPrismaClient);
  app.setErrorHandler((error, _request, reply) => {
    const status = error instanceof z.ZodError ? 400 : (error as { statusCode?: number }).statusCode ?? 500;
    reply.status(status).send({ error: error instanceof Error ? error.message : 'error' });
  });
  await app.ready();
}, 20_000);

afterAll(async () => {
  await app?.close();
  await sqlite?.$disconnect();
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe('accounts of accounting and IT', () => {
  it('signs them in with their department and keeps them away from trucks, lines and covers', async () => {
    const chef = await login({ password: 'break glass admin' });
    const create = (payload: Record<string, string>) => app.inject({ method: 'POST', url: '/dispatchers', headers: chef.headers, payload: { password: 'a long enough password', ...payload } });

    const ben = await create({ login: 'ben.h', displayName: 'Ben Hoffmann', role: 'dispatcher' });
    expect(ben.json()).toMatchObject({ department: 'dispatch' });
    const clara = await create({ login: 'clara.b', displayName: 'Clara Buch', role: 'admin', department: 'accounting' });
    expect(clara.statusCode).toBe(201);
    expect(clara.json()).toMatchObject({ role: 'admin', department: 'accounting' });
    expect((await create({ login: 'ivo.it', displayName: 'Ivo Technik', role: 'admin', department: 'it' })).json()).toMatchObject({ department: 'it' });
    expect((await create({ login: 'x.y', displayName: 'Falsch', role: 'admin', department: 'sales' })).statusCode).toBe(400);
    expect(await sqlite.auditLog.findFirst({ where: { action: 'DISPATCHER_CREATED', entityId: clara.json().id } })).toMatchObject({ metadataJson: expect.stringContaining('"department":"accounting"') });

    // Only the dispatch desk is offered when a truck is handed over.
    expect((await app.inject({ method: 'GET', url: '/dispatchers/directory', headers: chef.headers })).json()).toEqual([{ id: ben.json().id, displayName: 'Ben Hoffmann' }]);

    const claraSession = await login({ login: 'clara.b', password: 'a long enough password' });
    expect(claraSession.body).toMatchObject({ role: 'admin', department: 'accounting', displayName: 'Clara Buch' });
    expect((await app.inject({ method: 'GET', url: '/auth/session', headers: claraSession.headers })).json()).toMatchObject({ department: 'accounting' });

    const truck = await sqlite.vehicle.create({ data: { vehicleNumber: '214' } });
    const refused = await assign(claraSession.headers, truck.id, { action: 'take', expectedDispatcherId: null });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toContain('бухгалтерии или IT');

    const benSession = await login({ login: 'ben.h', password: 'a long enough password' });
    expect((await assign(benSession.headers, truck.id, { action: 'take', expectedDispatcherId: null })).statusCode).toBe(200);
    const handover = await assign(benSession.headers, truck.id, { action: 'handover', toDispatcherId: clara.json().id, expectedDispatcherId: ben.json().id });
    expect(handover.statusCode).toBe(400);
    expect(handover.json().error).toContain('Clara Buch — бухгалтерия, не диспетчер');
    expect((await assign(chef.headers, truck.id, { action: 'reassign', toDispatcherId: clara.json().id, expectedDispatcherId: ben.json().id })).statusCode).toBe(400);
    expect(await sqlite.vehicle.findUnique({ where: { id: truck.id } })).toMatchObject({ assignedDispatcherId: ben.json().id });

    const customers = new CustomerService(db());
    const actor = { role: 'admin' as const, sessionId: 's-chef' };
    const geis = await customers.create({ name: 'Geis' }, actor);
    const nord = await customers.addLine(geis.id, { code: 'NORD', name: 'Nord' }, actor);
    await expect(customers.setDispatcherLines(clara.json().id, [nord.id], null, actor)).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('не диспетчер') });
    expect(await customers.setDispatcherLines(clara.json().id, [], null, actor)).toEqual([]);
    await customers.setDispatcherLines(ben.json().id, [nord.id], nord.id, actor);

    const now = new Date();
    await expect(startCover(db(), { absentDispatcherId: ben.json().id, coverDispatcherId: clara.json().id, lineIds: null, endsAt: new Date(now.getTime() + 3_600_000) }, actor, now))
      .rejects.toMatchObject({ message: expect.stringContaining('Clara Buch — бухгалтерия') });
    expect((await teamOverview(db(), null, now)).dispatchers.map((person) => person.name)).toEqual(['Ben Hoffmann']);
  });

  it('moves a dispatcher to accounting only once nothing is left to run', async () => {
    const chef = await login({ password: 'break glass admin' });
    const dora = await app.inject({ method: 'POST', url: '/dispatchers', headers: chef.headers, payload: { login: 'dora.k', displayName: 'Dora Kurz', role: 'dispatcher', password: 'a long enough password' } });
    const truck = await sqlite.vehicle.create({ data: { vehicleNumber: '301', assignedDispatcherId: dora.json().id } });
    const move = () => app.inject({ method: 'PATCH', url: `/dispatchers/${dora.json().id}`, headers: chef.headers, payload: { department: 'accounting', role: 'admin' } });

    const blocked = await move();
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toContain('взятые машины');
    expect(await sqlite.dispatcher.findUnique({ where: { id: dora.json().id } })).toMatchObject({ department: 'dispatch', role: 'dispatcher' });

    await sqlite.vehicle.update({ where: { id: truck.id }, data: { assignedDispatcherId: null } });
    expect((await move()).json()).toMatchObject({ department: 'accounting', role: 'admin' });
    expect(await sqlite.auditLog.findFirst({ where: { action: 'DISPATCHER_UPDATED', entityId: dora.json().id } })).toMatchObject({ metadataJson: expect.stringContaining('"to":"accounting"') });
    expect((await app.inject({ method: 'GET', url: '/dispatchers/directory', headers: chef.headers })).json().map((person: { displayName: string }) => person.displayName)).not.toContain('Dora Kurz');
    // Back to the desk needs no check.
    expect((await app.inject({ method: 'PATCH', url: `/dispatchers/${dora.json().id}`, headers: chef.headers, payload: { department: 'dispatch' } })).json()).toMatchObject({ department: 'dispatch' });
  });
});
