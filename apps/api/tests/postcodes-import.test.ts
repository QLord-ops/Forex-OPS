import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { SCHNELLECKE_PROFILE } from '../src/services/customer-profile.js';
import { importPdfPreview, type ImportCustomerContext } from '../src/services/pdf-order-import.js';

// Owner, 02.12.2026: every stop leaves the Auftrag reading with its postcode, or with a red field that asks for it.

const hydro = { sequence: 1, type: 'LOAD', company: 'Hydro', address: 'Robert-Koch-Str. 4, 08451 Crimmitschau', city: 'Crimmitschau', appointmentLocal: null, appointmentWindowStartLocal: null,
  appointmentWindowEndLocal: null, appointmentDateLocal: null, loadingMeters: null, referenceNumbers: [], instructions: null, sourcePage: 1, sourceExcerpt: 'Hydro Crimmitschau', confidence: 0.9 };

async function read(draft: Record<string, unknown>, customer: ImportCustomerContext | null = null) {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ output_text: JSON.stringify({ warnings: [], drafts: [{
    orderNumber: '1', vehicleNumber: null, vehiclePlate: null, trailerPlate: null, tourRemarksSourcePage: 1,
    departmentCompany: null, departmentAddress: null, departmentCity: null, departmentSourcePage: null, warnings: [], stops: [hydro], ...draft
  }] }) }), { status: 200 })) as unknown as typeof fetch;
  return (await importPdfPreview(Buffer.from('%PDF-1.7'), 'a.pdf', { apiKey: 'test', fetchImpl, now: new Date('2026-12-02T10:00:00Z'), customer })).drafts[0]!;
}

describe('a Tourbemerkung place without a table row', () => {
  it('keeps a full postcode written before the town in the address', async () => {
    const draft = await read({ tourRemarks: 'Hydro Crimmitschau für 38239 Salzgitter' });
    expect(draft.stops[1]).toMatchObject({ provenance: 'PLACEHOLDER', address: '38239 Salzgitter' });
  });

  it('keeps the first digits of a postcode for the postcode search', async () => {
    const draft = await read({ tourRemarks: 'Hydro Crimmitschau für 87 Wolfertschwenden' });
    expect(draft.stops[1]).toMatchObject({ provenance: 'PLACEHOLDER', address: 'Wolfertschwenden', postalPrefix: '87' });
  });
});

describe('an Abteilung warehouse the Auftrag gives no street for', () => {
  it('takes the address the admin keeps in the customer\'s line', async () => {
    const customer: ImportCustomerContext = { cards: [], selected: { id: 'c1', key: 'schnellecke', name: 'Schnellecke', profile: SCHNELLECKE_PROFILE.import, departments: [],
      warehouses: [{ company: 'Schnellecke Transportlogistik GmbH', address: 'Büttenstraße 4, 08058 Zwickau', city: 'Zwickau' }] } };
    const sese = { ...hydro, sequence: 2, type: 'UNLOAD', company: 'SESE Heilbronn', address: 'Dieselstraße 12, 74076 Heilbronn', city: 'Heilbronn', sourceExcerpt: 'SESE Heilbronn' };
    const draft = await read({ departmentCompany: 'Schnellecke Transportlogistik GmbH', departmentCity: 'Zwickau', departmentSourcePage: 1,
      tourRemarks: 'vorladen/Lager für SESE Heilbronn', stops: [sese] }, customer);
    expect(draft.stops[0]).toMatchObject({ provenance: 'DEPARTMENT', address: 'Büttenstraße 4, 08058 Zwickau', city: 'Zwickau' });
    expect(draft.warnings.map((warning) => warning.code)).toContain('DEPARTMENT_ADDRESS_FROM_PROFILE');
    expect(draft.warnings.map((warning) => warning.code)).not.toContain('DEPARTMENT_ADDRESS_NOT_FOUND');
  });

  it('writes the warehouse kept with its company and without commas once: no company and no second town', async () => {
    // Owner, 02.12.2026: «Schnellecke Transportlogistik GmbH Büttenstraße 4 D 08058 Zwickau, 08058 Zwickau» on the page.
    const customer: ImportCustomerContext = { cards: [], selected: { id: 'c1', key: 'schnellecke', name: 'Schnellecke', profile: SCHNELLECKE_PROFILE.import, departments: [],
      warehouses: [{ company: 'Schnellecke Transportlogistik GmbH', address: 'Schnellecke Transportlogistik GmbH Büttenstraße 4 D 08058 Zwickau', city: 'Zwickau' }] } };
    const sese = { ...hydro, sequence: 2, type: 'UNLOAD', company: 'SESE Heilbronn', address: 'Dieselstraße 12, 74076 Heilbronn', city: 'Heilbronn', sourceExcerpt: 'SESE Heilbronn' };
    const draft = await read({ departmentCompany: 'Schnellecke Transportlogistik GmbH', departmentCity: 'D 08058 Zwickau', departmentSourcePage: 1,
      tourRemarks: 'Lager für SESE Heilbronn', stops: [sese] }, customer);
    expect(draft.stops[0]).toMatchObject({ provenance: 'DEPARTMENT', company: 'Schnellecke Transportlogistik GmbH', address: 'Büttenstraße 4 D 08058 Zwickau' });
  });
});

describe('POST /imports/pdf/preview fills in postcodes', () => {
  const apps: Array<Awaited<ReturnType<typeof buildApp>>> = [];
  afterAll(async () => { await Promise.all(apps.map((app) => app.close())); });

  const boundary = 'ops-boundary';
  const pdf = {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="auftrag.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
      Buffer.from('%PDF-1.7\n%%EOF'), Buffer.from(`\r\n--${boundary}--\r\n`)])
  };

  it('writes a postcode another row of the Auftrag prints, and asks for one nobody knows', async () => {
    const stop = (sequence: number, type: 'LOAD' | 'UNLOAD', company: string, address: string, city: string) => ({ sequence, type, company, address, city, appointmentLocal: null, sourcePage: 1, confidence: 0.9 });
    const pdfImport = vi.fn(async () => ({ source: 'OPENAI' as const, detectedLayout: 'PDF' as const, aiAvailable: true as const, usedAi: true as const, warnings: [],
      drafts: [{ orderNumber: 'PLZ-1', vehicleNumber: null, warnings: [], stops: [
        stop(1, 'UNLOAD', 'Bosch', 'Industriestraße 5, Salzgitter', 'Salzgitter'),
        stop(2, 'LOAD', 'Bosch', 'Industriestr. 5, 38239 Salzgitter', 'Salzgitter'),
        stop(3, 'UNLOAD', 'Werk Nord', 'Hafenstraße 1, Nirgendwo', 'Nirgendwo')
      ] }] }));
    const app = await buildApp({ pdfImport, auth: { disabled: true } });
    apps.push(app);
    const response = await app.inject({ method: 'POST', url: '/imports/pdf/preview', ...pdf });
    expect(response.statusCode).toBe(200);
    const draft = (response.json() as { drafts: Array<{ stops: Array<{ address: string; fieldConfidence: Record<string, { level: string; reasons: string[] }> }>; warnings: Array<{ code: string; stopIndex?: number; message: string }> }> }).drafts[0]!;
    expect(draft.stops[0]!.address).toBe('Industriestraße 5, 38239 Salzgitter');
    expect(draft.stops[0]!.fieldConfidence.address).toMatchObject({ level: 'CHECK', reasons: expect.arrayContaining(['POSTCODE_FOUND']) });
    expect(draft.warnings.find((warning) => warning.code === 'POSTCODE_FOUND')).toMatchObject({ stopIndex: 0, message: expect.stringContaining('по другой строке этого Auftrag') });
    expect(draft.stops[2]!.address).toBe('Hafenstraße 1, Nirgendwo');
    expect(draft.stops[2]!.fieldConfidence.address).toMatchObject({ level: 'DOUBT', reasons: expect.arrayContaining(['ADDRESS_NO_POSTCODE']) });
    expect(draft.warnings.find((warning) => warning.code === 'POSTCODE_MISSING')).toMatchObject({ stopIndex: 2 });
  });
});
