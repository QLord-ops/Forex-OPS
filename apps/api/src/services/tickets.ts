import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';

import { writeAuditLog, type AuditActor } from './audit-log.js';

/**
 * Tickets (owner, 14.12.2026): what OPS could not solve by itself is written down instead of being lost with the page —
 * an Auftrag that was not read, an Auftrag whose address stayed red, or a problem a dispatcher reports by hand.
 */
export type TicketKind = 'IMPORT_FAILED' | 'IMPORT_DOUBT' | 'MANUAL';
export type TicketView = {
  id: string; kind: TicketKind; status: 'OPEN' | 'RESOLVED'; title: string; description: string | null; details: Record<string, unknown>;
  documentId: string | null; vehicleId: string | null; createdBy: string | null; createdAt: string; updatedAt: string; resolvedAt: string | null;
  githubIssueUrl: string | null;
};

export const ticketReportInput = z.object({
  title: z.string().trim().min(3).max(140),
  description: z.string().trim().max(4000).optional(),
  vehicleId: z.string().trim().min(1).max(64).optional(),
  documentId: z.string().trim().min(1).max(64).optional()
}).strict();

export class TicketError extends Error {
  constructor(message: string, readonly statusCode: number) { super(message); }
}

const SYSTEM: AuditActor = { role: 'system', sessionId: 'tickets' };
/** The fields whose doubt means «the place was not found»: a red time or reference is the dispatcher's to fix on the page. */
const PLACE_FIELDS = ['address', 'city'];

type Scored = { level?: string; reasons?: string[] };
type DraftLike = {
  orderNumber?: string | null;
  stops?: Array<{ company?: string | null; fieldConfidence?: Record<string, Scored | undefined> }>;
  warnings?: Array<{ code: string; message?: string }>;
};

export type DoubtFinding = { order: string | null; stop: number; company: string | null; field: string; reasons: string[] };

/** The places of a reading that stayed red, stop by stop; an Auftrag read without a single stop is a finding too. */
export function doubtFindings(drafts: DraftLike[]): { findings: DoubtFinding[]; noStops: boolean; warnings: string[] } {
  const findings: DoubtFinding[] = [];
  for (const draft of drafts) {
    (draft.stops ?? []).forEach((stop, index) => {
      for (const field of PLACE_FIELDS) {
        const score = stop.fieldConfidence?.[field];
        if (score?.level === 'DOUBT') findings.push({ order: draft.orderNumber ?? null, stop: index + 1, company: stop.company ?? null, field, reasons: score.reasons ?? [] });
      }
    });
  }
  return {
    findings,
    noStops: drafts.length > 0 && drafts.every((draft) => !(draft.stops ?? []).length),
    warnings: [...new Set(drafts.flatMap((draft) => (draft.warnings ?? []).map((warning) => warning.code)))]
  };
}

export class TicketService {
  constructor(private readonly db: PrismaClient) {}

  /** The reading of a file failed (422 on the page). The same file failing again is the same ticket, counted. */
  async importFailed(file: { buffer: Buffer; filename: string; mimeType: string }, error: unknown, actor?: AuditActor) {
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const dedupKey = `import-failed:${sha256}`;
    const before = await this.db.ticket.findUnique({ where: { dedupKey } });
    const attempts = before ? Number((parse(before.detailsJson).attempts as number | undefined) ?? 1) + 1 : 1;
    // Only the kind of the error: the raw text of an outside API never reaches a page (CLAUDE.md, rule 1).
    const details = { filename: file.filename, mimeType: file.mimeType, bytes: file.buffer.length, sha256, errorType: error instanceof Error ? error.name : 'unknown', attempts };
    const data = { kind: 'IMPORT_FAILED', status: 'OPEN', title: `Auftrag не прочитан: ${file.filename}`.slice(0, 140), detailsJson: JSON.stringify(details), resolvedAt: null, resolvedByDispatcherId: null };
    const ticket = await this.db.ticket.upsert({ where: { dedupKey }, create: { ...data, dedupKey, createdByDispatcherId: actor?.dispatcherId ?? null }, update: data });
    if (!before || before.status !== 'OPEN') await writeAuditLog(this.db, SYSTEM, { action: 'TICKET_OPENED', entityType: 'Ticket', entityId: ticket.id, metadata: { kind: 'IMPORT_FAILED', errorType: details.errorType } });
    return ticket.id;
  }

  /**
   * A stored reading: a ticket while an address or a town is red or no stop was read; a later clean reading of the same
   * document closes the ticket OPS opened.
   */
  async importRead(documentId: string, drafts: DraftLike[], file: { filename: string }, actor?: AuditActor) {
    const dedupKey = `import-doubt:${documentId}`;
    const { findings, noStops, warnings } = doubtFindings(drafts);
    const before = await this.db.ticket.findUnique({ where: { dedupKey } });
    if (!findings.length && !noStops) {
      if (before?.status === 'OPEN') {
        await this.db.ticket.update({ where: { id: before.id }, data: { status: 'RESOLVED', resolvedAt: new Date() } });
        await writeAuditLog(this.db, SYSTEM, { action: 'TICKET_RESOLVED', entityType: 'Ticket', entityId: before.id, metadata: { reason: 'READ_CLEAN' } });
      }
      return null;
    }
    // A ticket a person closed stays closed: the same document read again is not a new problem.
    if (before?.status === 'RESOLVED') return null;
    const order = drafts.map((draft) => draft.orderNumber).find(Boolean) ?? null;
    const name = order ? `Auftrag ${order}` : file.filename;
    const title = noStops ? `${name}: точки не прочитаны` : `${name}: адрес под сомнением (${findings.length})`;
    const data = { kind: 'IMPORT_DOUBT', title: title.slice(0, 140), documentId, detailsJson: JSON.stringify({ filename: file.filename, orderNumber: order, findings, noStops, warnings }) };
    const ticket = await this.db.ticket.upsert({ where: { dedupKey }, create: { ...data, dedupKey, createdByDispatcherId: actor?.dispatcherId ?? null }, update: data });
    if (!before) await writeAuditLog(this.db, SYSTEM, { action: 'TICKET_OPENED', entityType: 'Ticket', entityId: ticket.id, metadata: { kind: 'IMPORT_DOUBT', findings: findings.length, noStops } });
    return ticket.id;
  }

  /** «Сообщить о проблеме»: a dispatcher's own words. */
  async report(input: z.infer<typeof ticketReportInput>, actor?: AuditActor) {
    const ticket = await this.db.ticket.create({ data: { kind: 'MANUAL', title: input.title, description: input.description || null,
      vehicleId: input.vehicleId ?? null, documentId: input.documentId ?? null, createdByDispatcherId: actor?.dispatcherId ?? null } });
    await writeAuditLog(this.db, actor, { action: 'TICKET_REPORTED', entityType: 'Ticket', entityId: ticket.id, vehicleId: ticket.vehicleId });
    return (await this.views([ticket]))[0]!;
  }

  async resolve(id: string, actor?: AuditActor) {
    const ticket = await this.db.ticket.findUnique({ where: { id } });
    if (!ticket) throw new TicketError('Тикет не найден.', 404);
    if (ticket.status === 'RESOLVED') return (await this.views([ticket]))[0]!;
    const saved = await this.db.ticket.update({ where: { id }, data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedByDispatcherId: actor?.dispatcherId ?? null } });
    await writeAuditLog(this.db, actor, { action: 'TICKET_RESOLVED', entityType: 'Ticket', entityId: id });
    return (await this.views([saved]))[0]!;
  }

  /** Open tickets, the newest first, and the ones closed in the last week under them. */
  async list(now = new Date()): Promise<{ open: number; tickets: TicketView[] }> {
    const rows = await this.db.ticket.findMany({
      where: { OR: [{ status: 'OPEN' }, { resolvedAt: { gte: new Date(now.getTime() - 7 * 86_400_000) } }] },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], take: 200
    });
    return { open: await this.db.ticket.count({ where: { status: 'OPEN' } }), tickets: await this.views(rows) };
  }

  private async views(rows: Array<{ id: string; kind: string; status: string; title: string; description: string | null; detailsJson: string; documentId: string | null; vehicleId: string | null;
    createdByDispatcherId: string | null; createdAt: Date; updatedAt: Date; resolvedAt: Date | null; githubIssueUrl: string | null }>): Promise<TicketView[]> {
    const authors = [...new Set(rows.map((row) => row.createdByDispatcherId).filter((id): id is string => Boolean(id)))];
    const names = new Map((authors.length ? await this.db.dispatcher.findMany({ where: { id: { in: authors } }, select: { id: true, displayName: true } }) : []).map((person) => [person.id, person.displayName]));
    return rows.map((row) => ({
      id: row.id, kind: row.kind as TicketKind, status: row.status === 'RESOLVED' ? 'RESOLVED' : 'OPEN', title: row.title, description: row.description, details: parse(row.detailsJson),
      documentId: row.documentId, vehicleId: row.vehicleId, createdBy: row.createdByDispatcherId ? names.get(row.createdByDispatcherId) ?? null : null,
      createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(), resolvedAt: row.resolvedAt?.toISOString() ?? null, githubIssueUrl: row.githubIssueUrl
    }));
  }
}

function parse(json: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}
