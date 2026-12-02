import { describe, expect, it, vi } from 'vitest';
import { checkAddressesAgainstText, NOT_IN_DOCUMENT } from '../src/services/document-text-check.js';
import { finishModelAnswer, importPdfPreview, needsPageLayout, sanitizeModelAnswer } from '../src/services/pdf-order-import.js';

// Owner, 02.12.2026: «сделай анализ по распознаванию Auftrag — как это можно улучшить». What the analysis found, fixed.

const stop = (sequence: number, extra: Record<string, unknown> = {}) => ({
  sequence, type: sequence === 1 ? 'LOAD' : 'UNLOAD', company: `Firma ${sequence}`, address: `Hauptstraße ${sequence}, 10115 Berlin`, city: 'Berlin', postalCode: null,
  appointmentLocal: null, appointmentWindowStartLocal: null, appointmentWindowEndLocal: null, appointmentDateLocal: null, loadingMeters: null,
  referenceNumbers: [], instructions: null, sourcePage: 1, sourceExcerpt: null, confidence: 0.9, ...extra
});
const answer = (stops: unknown[], extra: Record<string, unknown> = {}) => ({ documentKind: 'ORDER', appointment: null, documentIssuer: null, customerKey: null, warnings: [], drafts: [{
  orderNumber: '71123999', vehicleNumber: null, vehiclePlate: null, trailerPlate: null, departmentCompany: null, departmentAddress: null, departmentCity: null,
  departmentSourcePage: null, carrierAddress: null, tourRemarks: null, tourRemarksSourcePage: null, warnings: [], stops, ...extra
}] });

describe('a postcode belongs to its own street', () => {
  const filler = Array.from({ length: 8 }, (_, index) => `Position ${index + 1}   Gitterbox   12 Stück`);
  const text = { chars: 900, pages: [[
    'Ladestelle   Hydro Aluminium   Robert-Koch-Str. 4   08451 Crimmitschau', ...filler,
    'Entladestelle   Seifert Logistics   Hafenstraße 5   28197 Bremen'
  ].join('\n')] };
  const check = (stops: Array<{ address: string; city?: string; provenance?: string }>) => checkAddressesAgainstText({ drafts: [{ stops, warnings: [] as Array<{ code: string; message: string; stopIndex?: number }> }] }, text).drafts[0].warnings;

  it('flags the postcode of the stop next to it, though the document prints it', () => {
    const warnings = check([{ address: 'Robert-Koch-Str. 4, 28197 Crimmitschau', provenance: 'TABLE' }, { address: 'Hafenstraße 5, 28197 Bremen', provenance: 'TABLE' }]);
    expect(warnings.map((warning) => [warning.code, warning.stopIndex])).toEqual([[NOT_IN_DOCUMENT, 0]]);
    expect(warnings[0]!.message).toContain('«28197 рядом с Robert-Koch-Str»');
  });

  it('finds the street after the company and «Werk» in the address, and checks the town of the city field', () => {
    expect(check([{ address: 'Hydro Werk 2, Robert-Koch-Str. 4, 08451 Crimmitschau', provenance: 'TABLE' }])).toEqual([]);
    const warnings = check([{ address: 'Hafenstraße 5, 28197 Bremen', city: 'Hamburg', provenance: 'TABLE' }]);
    expect(warnings[0]!.message).toContain('«Hamburg»');
  });
});

describe('one bad value costs that value, not the whole Auftrag', () => {
  it('drops an unreadable time, a window without its end and LM beyond 100, each with a warning on its stop', () => {
    const preview = finishModelAnswer(answer([
      stop(1, { appointmentLocal: '2026-13-45T25:00' }),
      stop(2, { appointmentWindowStartLocal: '2026-12-03T08:00', appointmentWindowEndLocal: null, loadingMeters: 400 }),
      stop(3, { referenceNumbers: ['x'.repeat(120), '', 'Abl. 131'] })
    ]), { layout: 'PDF' });
    const draft = preview.drafts[0]!;
    expect(draft.stops.map((item) => [item.appointmentLocal, item.appointmentWindowStartLocal ?? null, item.loadingMeters ?? null])).toEqual([[null, null, null], [null, null, null], [null, null, null]]);
    expect(draft.stops[2]!.referenceNumbers).toEqual(['x'.repeat(80), 'Abl. 131']);
    expect(draft.warnings.filter((warning) => warning.code === 'VALUE_DROPPED').map((warning) => [warning.stopIndex, warning.field])).toEqual([[0, 'time'], [1, 'time'], [1, 'loadingMeters']]);
  });

  it('reads up to 25 stops and says when there were more', () => {
    const many = Array.from({ length: 27 }, (_, index) => stop(index + 1));
    expect((sanitizeModelAnswer(answer(many)) as { drafts: Array<{ stops: unknown[] }> }).drafts[0]!.stops).toHaveLength(25);
    const draft = finishModelAnswer(answer(many), { layout: 'PDF' }).drafts[0]!;
    expect(draft.stops).toHaveLength(25);
    expect(draft.warnings.map((warning) => warning.code)).toContain('STOPS_TRUNCATED');
  });
});

describe('the postcode as its own field of the answer', () => {
  it('goes into an address that does not print it, and nowhere else', () => {
    const draft = finishModelAnswer(answer([
      stop(1, { address: 'Robert-Koch-Str. 4, Crimmitschau', city: 'Crimmitschau', postalCode: '08451' }),
      stop(2, { address: 'Hafenstraße 5, 28197 Bremen', city: 'Bremen', postalCode: '28195' }),
      stop(3, { address: 'Bremen', city: 'Bremen', postalCode: 'D-28197' })
    ]), { layout: 'PDF' }).drafts[0]!;
    expect(draft.stops.map((item) => item.address)).toEqual(['Robert-Koch-Str. 4, 08451 Crimmitschau', 'Hafenstraße 5, 28197 Bremen', '28197 Bremen']);
    expect(draft.stops[0]).not.toHaveProperty('postalCode');
  });

  it('is asked of the model', async () => {
    let body = '';
    const fetchImpl = vi.fn(async (_url: unknown, init?: { body?: unknown }) => { body = String(init?.body); return new Response(JSON.stringify({ output_text: JSON.stringify(answer([stop(1), stop(2)])) }), { status: 200 }); });
    await importPdfPreview(Buffer.from('%PDF-1.7'), 'a.pdf', { apiKey: 'test', fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(body).toContain('"postalCode"');
    expect(body).toContain('postalCode: the 5-digit German postcode');
  });
});

describe('the page goes along when the text loses the layout', () => {
  it('two address blocks side by side, or a scanned page among text pages', () => {
    expect(needsPageLayout({ chars: 500, pages: ['Absender                          Empfänger\nRobert-Koch-Str. 4                 Hafenstraße 5\n08451 Crimmitschau                 28197 Bremen'] })).toBe(true);
    expect(needsPageLayout({ chars: 500, pages: ['Seite 1 mit viel Text und Robert-Koch-Str. 4, 08451 Crimmitschau', ' '] })).toBe(true);
    expect(needsPageLayout({ chars: 500, pages: ['Robert-Koch-Str. 4, 08451 Crimmitschau   Tel. 03762 12345 Fax 03762 12346'] })).toBe(false);
  });
});

describe('a busy or cut-off OpenAI', () => {
  it('is asked once more after a 429, and a cut-off answer gets twice the room the second time', async () => {
    const tokens: number[] = [];
    let call = 0;
    const fetchImpl = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
      tokens.push(JSON.parse(String(init?.body)).max_output_tokens as number);
      call += 1;
      if (call === 1) return new Response('{}', { status: 429 });
      if (call === 2) return new Response(JSON.stringify({ status: 'incomplete', output_text: '{"drafts":' }), { status: 200 });
      return new Response(JSON.stringify({ output_text: JSON.stringify(answer([stop(1), stop(2)])) }), { status: 200 });
    });
    const preview = await importPdfPreview(Buffer.from('%PDF-1.7'), 'a.pdf', { apiKey: 'test', fetchImpl: fetchImpl as unknown as typeof fetch, retryPauseMs: 1 });
    expect(preview.drafts[0]!.stops).toHaveLength(2);
    expect(tokens).toEqual([8000, 8000, 16000]);
    expect(preview.readStats?.retried).toBe('INCOMPLETE');
  });
});
