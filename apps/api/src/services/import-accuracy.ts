import type { PrismaClient } from '@prisma/client';
import { fieldOutcomes, STOP_FIELDS, type StopField } from './field-confidence.js';
import { pickDraft } from './import-learning.js';
import { postcodeOf } from './postcodes.js';

export type ImportAccuracy = {
  /** Saved Auftrag the numbers are taken from (the last ones with their reading kept). */
  documents: number;
  /** Saved as recognised: no scored field changed, no stop added or removed. */
  withoutEdits: number;
  /** Per field of the stops: how many were shown and how many the dispatcher changed before saving. */
  fields: Array<{ field: StopField; shown: number; changed: number }>;
  /** Postcodes OPS filled in itself, how many of them the dispatcher changed, and postcodes the dispatcher added. */
  postcodes: { foundByOps: number; changedByDispatcher: number; addedByDispatcher: number };
  /** Customers whose Auftrag were edited most, by share (at least three saved Auftrag each). */
  customers: Array<{ name: string; documents: number; edited: number }>;
};

type PreviewStop = { address?: string | null; city?: string | null } & Parameters<typeof fieldOutcomes>[0][number];
type ConfirmedStop = { address?: string | null; draftStopIndex?: number | null } & Parameters<typeof fieldOutcomes>[1][number];

/**
 * What the dispatchers changed in the readings before saving them (owner, 02.12.2026: «сделай анализ по распознаванию
 * Auftrag»): the share saved untouched, the fields corrected most, and how the postcodes OPS found held up. Only the
 * stored preview and what was saved are compared; nothing is asked of the model.
 */
export function summarizeAccuracy(rows: Array<{ previewJson: string; confirmedJson: string | null; customerName: string | null }>): ImportAccuracy {
  const fields = new Map<StopField, { shown: number; changed: number }>(STOP_FIELDS.map((field) => [field, { shown: 0, changed: 0 }]));
  const postcodes = { foundByOps: 0, changedByDispatcher: 0, addedByDispatcher: 0 };
  const customers = new Map<string, { documents: number; edited: number }>();
  let documents = 0, withoutEdits = 0;
  for (const row of rows) {
    let confirmed: { orderNumber?: string; stops?: ConfirmedStop[] } | null;
    let preview: unknown;
    try { confirmed = JSON.parse(row.confirmedJson ?? 'null'); preview = JSON.parse(row.previewJson); } catch { continue; }
    const draft = pickDraft(preview, confirmed?.orderNumber ?? '') as ({ stops: PreviewStop[]; warnings?: Array<{ code?: string; stopIndex?: number }> } | null);
    if (!draft || !confirmed?.stops?.length) continue;
    documents += 1;
    const outcomes = fieldOutcomes(draft.stops, confirmed.stops);
    for (const outcome of outcomes) {
      const total = fields.get(outcome.field)!;
      total.shown += 1;
      if (outcome.changed) total.changed += 1;
    }
    const added = confirmed.stops.some((stop) => typeof stop.draftStopIndex !== 'number');
    const edited = added || outcomes.some((outcome) => outcome.changed);
    if (!edited) withoutEdits += 1;
    const byIndex = new Map(confirmed.stops.flatMap((stop) => typeof stop.draftStopIndex === 'number' ? [[stop.draftStopIndex, stop] as const] : []));
    const found = new Set((draft.warnings ?? []).flatMap((warning) => warning.code === 'POSTCODE_FOUND' && typeof warning.stopIndex === 'number' ? [warning.stopIndex] : []));
    draft.stops.forEach((stop, index) => {
      const saved = byIndex.get(index);
      const before = postcodeOf(stop.address, stop.city);
      const after = saved ? postcodeOf(saved.address, saved.city) : null;
      if (found.has(index)) {
        postcodes.foundByOps += 1;
        if (saved && after !== before) postcodes.changedByDispatcher += 1;
      } else if (saved && !before && after) postcodes.addedByDispatcher += 1;
    });
    if (row.customerName) {
      const customer = customers.get(row.customerName) ?? { documents: 0, edited: 0 };
      customer.documents += 1;
      if (edited) customer.edited += 1;
      customers.set(row.customerName, customer);
    }
  }
  return {
    documents, withoutEdits,
    fields: [...fields.entries()].filter(([, total]) => total.shown > 0).map(([field, total]) => ({ field, ...total }))
      .sort((a, b) => b.changed / b.shown - a.changed / a.shown || b.changed - a.changed),
    postcodes,
    customers: [...customers.entries()].filter(([, total]) => total.documents >= 3).map(([name, total]) => ({ name, ...total }))
      .sort((a, b) => b.edited / b.documents - a.edited / a.documents || b.documents - a.documents).slice(0, 5)
  };
}

/** The last saved Auftrag with their reading kept, for the admin's card «Точность распознавания». */
export async function importAccuracy(db: Pick<PrismaClient, 'orderDocument' | 'customer'>, take = 100): Promise<ImportAccuracy> {
  const rows = await db.orderDocument.findMany({
    where: { status: 'ATTACHED', confirmedJson: { not: null } }, orderBy: { attachedAt: 'desc' }, take,
    select: { previewJson: true, confirmedJson: true, customerId: true }
  });
  const ids = [...new Set(rows.flatMap((row) => row.customerId ? [row.customerId] : []))];
  const names = new Map((ids.length ? await db.customer.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : []).map((customer) => [customer.id, customer.name]));
  return summarizeAccuracy(rows.map((row) => ({ previewJson: row.previewJson, confirmedJson: row.confirmedJson, customerName: row.customerId ? names.get(row.customerId) ?? null : null })));
}
