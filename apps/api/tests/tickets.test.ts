import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '../src/generated/sqlite-client/index.js';
import { TicketError, TicketService, doubtFindings } from '../src/services/tickets.js';
import { asAppDatabase, migrateTestDatabase } from './test-database.js';

let directory: string;
let sqlite: PrismaClient;
let service: TicketService;
let anna: { role: 'dispatcher'; sessionId: string; dispatcherId: string };
const file = { buffer: Buffer.from('%PDF-1.7 broken'), filename: 'Auftrag 71125151.pdf', mimeType: 'application/pdf' };
const red = { level: 'DOUBT', reasons: ['NOT_IN_DOCUMENT'] };
const fine = { level: 'OK', reasons: [] as string[] };
const draft = (address = red, time = fine) => ({ orderNumber: '71125151', warnings: [{ code: 'ADDRESS_NOT_IN_DOCUMENT', message: 'x' }],
  stops: [{ company: 'Seifert Logistics', fieldConfidence: { address, city: fine, time } }, { company: 'Volkswagen AG', fieldConfidence: { address: fine, city: fine } }] });

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ops-tickets-'));
  sqlite = new PrismaClient({ datasources: { db: { url: `file:${join(directory, 'test.db')}` } } });
  await migrateTestDatabase(sqlite);
  service = new TicketService(asAppDatabase(sqlite));
  const person = await sqlite.dispatcher.create({ data: { login: 'anna', displayName: 'Anna Schmidt', role: 'dispatcher', passwordHash: 'x' } });
  anna = { role: 'dispatcher', sessionId: 's-anna', dispatcherId: person.id };
}, 20000);
beforeEach(async () => { await sqlite.ticket.deleteMany(); await sqlite.auditLog.deleteMany(); });
afterAll(async () => { await sqlite?.$disconnect(); if (directory) await rm(directory, { recursive: true, force: true }); });

describe('an Auftrag that was not read', () => {
  it('opens one ticket per file and counts the attempts; the error text of the outside API is not kept', async () => {
    const error = Object.assign(new Error('secret upstream text'), { name: 'ModelAnswerError' });
    const first = await service.importFailed(file, error, anna);
    const second = await service.importFailed(file, error, anna);
    expect(second).toBe(first);
    const { open, tickets } = await service.list();
    expect(open).toBe(1);
    expect(tickets[0]).toMatchObject({ kind: 'IMPORT_FAILED', status: 'OPEN', title: 'Auftrag не прочитан: Auftrag 71125151.pdf', createdBy: 'Anna Schmidt' });
    expect(tickets[0]!.details).toMatchObject({ errorType: 'ModelAnswerError', attempts: 2, bytes: file.buffer.length });
    expect(JSON.stringify(tickets[0])).not.toContain('secret upstream text');
    expect(await sqlite.auditLog.count({ where: { action: 'TICKET_OPENED' } })).toBe(1);
  });
  it('a closed ticket opens again when the same file fails again', async () => {
    const id = await service.importFailed(file, new Error('x'));
    await service.resolve(id, anna);
    expect(await service.importFailed(file, new Error('x'))).toBe(id);
    expect((await service.list()).open).toBe(1);
  });
});

describe('an Auftrag with a red address', () => {
  it('only a red address or town is a ticket; a red time is the dispatcher\'s to fix', () => {
    expect(doubtFindings([draft()]).findings).toEqual([{ order: '71125151', stop: 1, company: 'Seifert Logistics', field: 'address', reasons: ['NOT_IN_DOCUMENT'] }]);
    expect(doubtFindings([draft(fine, red)]).findings).toEqual([]);
    expect(doubtFindings([{ orderNumber: '1', stops: [] }]).noStops).toBe(true);
  });
  it('one ticket per document; a clean reading of the same document closes it', async () => {
    expect(await service.importRead('doc1', [draft(fine)], file)).toBeNull();
    const id = await service.importRead('doc1', [draft()], file, anna);
    expect(await service.importRead('doc1', [draft()], file, anna)).toBe(id);
    const ticket = (await service.list()).tickets[0]!;
    expect(ticket).toMatchObject({ kind: 'IMPORT_DOUBT', title: 'Auftrag 71125151: адрес под сомнением (1)', documentId: 'doc1' });
    expect(ticket.details).toMatchObject({ warnings: ['ADDRESS_NOT_IN_DOCUMENT'], noStops: false });
    await service.importRead('doc1', [draft(fine)], file);
    expect(await service.list()).toMatchObject({ open: 0, tickets: [{ id, status: 'RESOLVED' }] });
  });
  it('a ticket a person closed does not come back when the document is read again', async () => {
    const id = await service.importRead('doc2', [draft()], file);
    await service.resolve(id!, anna);
    expect(await service.importRead('doc2', [draft()], file)).toBeNull();
    expect((await service.list()).open).toBe(0);
  });
  it('an Auftrag read without a single stop is a ticket', async () => {
    await service.importRead('doc3', [{ orderNumber: null, stops: [] }], file);
    expect((await service.list()).tickets[0]!.title).toBe('Auftrag 71125151.pdf: точки не прочитаны');
  });
});

describe('«Сообщить о проблеме»', () => {
  it('a dispatcher reports and closes a ticket, both with an audit record', async () => {
    const ticket = await service.report({ title: 'Карта не показывает машину 131', description: 'С утра' }, anna);
    expect(ticket).toMatchObject({ kind: 'MANUAL', status: 'OPEN', createdBy: 'Anna Schmidt', description: 'С утра' });
    expect(await service.resolve(ticket.id, anna)).toMatchObject({ status: 'RESOLVED' });
    expect((await sqlite.auditLog.findMany({ orderBy: { createdAt: 'asc' } })).map((row) => row.action)).toEqual(['TICKET_REPORTED', 'TICKET_RESOLVED']);
    await expect(service.resolve('missing', anna)).rejects.toBeInstanceOf(TicketError);
  });
});
