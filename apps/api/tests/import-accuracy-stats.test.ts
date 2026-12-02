import ExcelJS from 'exceljs';
import { describe, expect, it, vi } from 'vitest';
import { importExcelPreview } from '../src/services/excel-order-import.js';
import { summarizeAccuracy } from '../src/services/import-accuracy.js';
import { importOrdersWithOpenAi } from '../src/services/openai-order-import.js';

// Owner, 02.12.2026: every address with its postcode, from Excel too; and numbers on how well Auftrag are read.

async function workbook(rows: unknown[][]): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Orders');
  rows.forEach((values) => sheet.addRow(values));
  return Buffer.from((await book.xlsx.writeBuffer()) as unknown as ArrayBuffer);
}

describe('Excel with street, postcode and town in their own columns', () => {
  it('puts the address together for loading and unloading, and gives the postcode its lost leading zero back', async () => {
    const result = await importExcelPreview(await workbook([
      ['Auftragsnummer', 'Ladefirma', 'Ladestraße', 'Lade-PLZ', 'Ladeort', 'Entladefirma', 'Entladestraße', 'Entlade-PLZ', 'Entladeort'],
      ['A-7', 'Hydro', 'Robert-Koch-Str. 4', 8451, 'Crimmitschau', 'Seifert', 'Hafenstraße 5', '28197', 'Bremen']
    ]));
    expect(result.usedAi).toBe(false);
    expect(result.drafts[0]!.stops.map((stop) => [stop.type, stop.address, stop.city])).toEqual([
      ['LOAD', 'Robert-Koch-Str. 4, 08451 Crimmitschau', 'Crimmitschau'],
      ['UNLOAD', 'Hafenstraße 5, 28197 Bremen', 'Bremen']
    ]);
  });

  it('reads a sheet with one row per stop and PLZ / Ort columns', async () => {
    const result = await importExcelPreview(await workbook([
      ['Auftrag', 'Typ', 'Firma', 'Straße', 'PLZ', 'Ort'],
      ['B-1', 'Laden', 'Hydro', 'Robert-Koch-Str. 4', '08451', 'Crimmitschau'],
      ['B-1', 'Entladen', 'Seifert', 'Hafenstraße 5', '28197', 'Bremen']
    ]));
    expect(result.drafts[0]!.stops.map((stop) => stop.address)).toEqual(['Robert-Koch-Str. 4, 08451 Crimmitschau', 'Hafenstraße 5, 28197 Bremen']);
  });
});

describe('Excel read by the model', () => {
  const stop = (sequence: number, extra: Record<string, unknown>) => ({ sequence, type: sequence === 1 ? 'LOAD' : 'UNLOAD', company: null, city: null, postalCode: null,
    appointmentLocal: null, appointmentWindowStartLocal: null, appointmentWindowEndLocal: null, appointmentDateLocal: null, loadingMeters: null,
    referenceNumbers: [], instructions: null, sourceRow: 2, confidence: 0.9, ...extra });

  it('asks for town and postcode, writes the postcode into the address, and is asked again after a 503', async () => {
    let calls = 0;
    let body = '';
    const fetchImpl = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
      calls += 1;
      body = String(init?.body);
      if (calls === 1) return new Response('{}', { status: 503 });
      return new Response(JSON.stringify({ output_text: JSON.stringify({ warnings: [], drafts: [{ orderNumber: 'X-1', vehicleNumber: null, warnings: [], stops: [
        stop(1, { address: 'Robert-Koch-Str. 4, Crimmitschau', city: 'Crimmitschau', postalCode: '08451' }),
        stop(2, { address: 'Hafenstraße 5, 28197 Bremen', city: 'Bremen', postalCode: '28197' })
      ] }] }) }), { status: 200 });
    });
    const result = await importOrdersWithOpenAi([{ sheetName: 'Orders', rowNumber: 2, values: ['x'] }], { apiKey: 'test', fetchImpl: fetchImpl as unknown as typeof fetch, retryPauseMs: 1 });
    expect(calls).toBe(2);
    expect(body).toContain('"postalCode"');
    expect(result.drafts[0]!.stops.map((item) => [item.address, item.city])).toEqual([['Robert-Koch-Str. 4, 08451 Crimmitschau', 'Crimmitschau'], ['Hafenstraße 5, 28197 Bremen', 'Bremen']]);
  });
});

describe('«Точность распознавания»', () => {
  const field = (level: string) => ({ score: 0.9, level, reasons: [], evidence: null });
  const previewOf = (stops: Array<Record<string, unknown>>, warnings: Array<Record<string, unknown>> = []) => JSON.stringify({ drafts: [{ orderNumber: '1', warnings, stops: stops.map((stop) => ({
    type: 'LOAD', company: 'Hydro', city: 'Crimmitschau', fieldConfidence: { type: field('OK'), company: field('OK'), address: field('OK'), city: field('OK') }, ...stop })) }] });
  const confirmedOf = (stops: Array<Record<string, unknown>>) => JSON.stringify({ orderNumber: '1', stops: stops.map((stop, index) => ({ type: 'LOAD', company: 'Hydro', city: 'Crimmitschau', draftStopIndex: index, ...stop })) });

  it('counts the Auftrag saved untouched, the fields corrected, and how the postcodes OPS found held up', () => {
    const address = 'Robert-Koch-Str. 4, 08451 Crimmitschau';
    const summary = summarizeAccuracy([
      { previewJson: previewOf([{ address }]), confirmedJson: confirmedOf([{ address }]), customerName: 'Schnellecke' },
      { previewJson: previewOf([{ address }], [{ code: 'POSTCODE_FOUND', stopIndex: 0 }]), confirmedJson: confirmedOf([{ address: 'Robert-Koch-Str. 4, 08452 Crimmitschau' }]), customerName: 'Schnellecke' },
      { previewJson: previewOf([{ address: 'Robert-Koch-Str. 4, Crimmitschau' }]), confirmedJson: confirmedOf([{ address }, { address: 'Hafenstraße 5, 28197 Bremen', draftStopIndex: null }]), customerName: 'Schnellecke' },
      { previewJson: 'not json', confirmedJson: null, customerName: null }
    ]);
    expect(summary).toMatchObject({ documents: 3, withoutEdits: 1, postcodes: { foundByOps: 1, changedByDispatcher: 1, addedByDispatcher: 1 },
      customers: [{ name: 'Schnellecke', documents: 3, edited: 2 }] });
    expect(summary.fields[0]).toEqual({ field: 'address', shown: 3, changed: 2 });
  });
});
