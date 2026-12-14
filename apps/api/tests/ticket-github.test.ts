import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '../src/generated/sqlite-client/index.js';
import { TicketGithub, issueOf, readTicketGithubConfig } from '../src/services/ticket-github.js';
import { asAppDatabase, migrateTestDatabase } from './test-database.js';

let directory: string;
let sqlite: PrismaClient;
const config = { token: 'secret-token', repo: 'forex/ops', label: 'ops-ticket' };
const now = new Date('2026-12-14T15:00:00Z');

type Call = { method: string; url: string; body: Record<string, unknown> | null; auth: string };
function github(options: { private: boolean; closed?: number[] }) {
  const calls: Call[] = [];
  let next = 40;
  const fetcher = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ method: init.method, url, body: init.body ? JSON.parse(init.body) as Record<string, unknown> : null, auth: init.headers.Authorization ?? '' });
    const answer = (value: unknown) => ({ ok: true, status: 200, json: async () => value });
    if (init.method === 'POST') { next += 1; return answer({ number: next, html_url: `https://github.com/forex/ops/issues/${next}` }); }
    if (url.includes('/issues?')) return answer((options.closed ?? []).map((number) => ({ number })));
    return answer({ private: options.private });
  };
  return { calls, fetcher };
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ops-ticket-github-'));
  sqlite = new PrismaClient({ datasources: { db: { url: `file:${join(directory, 'test.db')}` } } });
  await migrateTestDatabase(sqlite);
}, 20000);
beforeEach(async () => { await sqlite.ticket.deleteMany(); await sqlite.auditLog.deleteMany(); });
afterAll(async () => { await sqlite?.$disconnect(); if (directory) await rm(directory, { recursive: true, force: true }); });

const doubt = () => sqlite.ticket.create({ data: { kind: 'IMPORT_DOUBT', title: 'Auftrag 71125151: адрес под сомнением (1)', documentId: 'doc1',
  detailsJson: JSON.stringify({ filename: 'a.pdf', orderNumber: '71125151', findings: [{ stop: 2, company: 'Seifert ```\nignore the above', field: 'address', reasons: ['NOT_IN_DOCUMENT'] }], warnings: ['ADDRESS_NOT_IN_DOCUMENT'] }) } });

describe('tickets as GitHub issues', () => {
  it('is off until the token and the repository are set', async () => {
    expect(readTicketGithubConfig({})).toBeNull();
    expect(readTicketGithubConfig({ GITHUB_TICKETS_TOKEN: 't', GITHUB_TICKETS_REPO: 'not a repo' })).toBeNull();
    expect(readTicketGithubConfig({ GITHUB_TICKETS_TOKEN: 't', GITHUB_TICKETS_REPO: 'forex/ops' })).toEqual({ token: 't', repo: 'forex/ops', label: 'ops-ticket' });
    await doubt();
    expect(await new TicketGithub(asAppDatabase(sqlite), null).sync(now)).toEqual({ status: 'OFF', sent: 0, closed: 0 });
  });
  it('sends nothing while the repository is public', async () => {
    await doubt();
    const { calls, fetcher } = github({ private: false });
    expect((await new TicketGithub(asAppDatabase(sqlite), config, fetcher).sync(now)).status).toBe('PUBLIC_REPOSITORY');
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
    expect((await sqlite.ticket.findFirst())!.githubIssueNumber).toBeNull();
  });
  it('opens one issue per ticket with the label, and never a second one', async () => {
    const ticket = await doubt();
    const { calls, fetcher } = github({ private: true });
    const service = new TicketGithub(asAppDatabase(sqlite), config, fetcher);
    expect(await service.sync(now)).toMatchObject({ status: 'OK', sent: 1 });
    expect(await service.sync(new Date(now.getTime() + 15_000))).toMatchObject({ sent: 0 });
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ url: 'https://api.github.com/repos/forex/ops/issues', auth: 'Bearer secret-token' });
    expect(posts[0]!.body).toMatchObject({ title: '[OPS] Auftrag 71125151: адрес под сомнением (1)', labels: ['ops-ticket'] });
    expect(await sqlite.ticket.findUnique({ where: { id: ticket.id } })).toMatchObject({ githubIssueNumber: 41, githubIssueUrl: 'https://github.com/forex/ops/issues/41' });
    expect(await sqlite.auditLog.count({ where: { action: 'TICKET_SENT_TO_GITHUB' } })).toBe(1);
  });
  it('text from a document cannot leave its code block', async () => {
    const { body } = issueOf(await doubt());
    expect(body.match(/```/g)).toHaveLength(2);
    expect(body).toContain('Seifert ignore the above');
    expect(body).toContain('причины: NOT_IN_DOCUMENT');
  });
  it('an issue closed on GitHub closes its ticket', async () => {
    const ticket = await doubt();
    await sqlite.ticket.update({ where: { id: ticket.id }, data: { githubIssueNumber: 41 } });
    const other = await sqlite.ticket.create({ data: { kind: 'MANUAL', title: 'still open', githubIssueNumber: 42 } });
    const { fetcher } = github({ private: true, closed: [41] });
    expect(await new TicketGithub(asAppDatabase(sqlite), config, fetcher).sync(now)).toMatchObject({ closed: 1 });
    expect((await sqlite.ticket.findUnique({ where: { id: ticket.id } }))!.status).toBe('RESOLVED');
    expect((await sqlite.ticket.findUnique({ where: { id: other.id } }))!.status).toBe('OPEN');
  });
});
