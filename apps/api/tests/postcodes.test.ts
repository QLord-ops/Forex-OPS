import { describe, expect, it, vi } from 'vitest';
import { OpenPlzChecker, type PostcodeRegister } from '../src/services/address-check.js';
import { applyRulesToStop, type AddressRuleRecord } from '../src/services/address-rules.js';
import { resolveAddressWithFallback } from '../src/services/address-resolution.js';
import { PostcodeFinder } from '../src/services/postcode-finder.js';
import { placeAddress, placeLesson, postcodeOf, requirePostcodes, sameTownName, stopsMissingPostcode, streetPartOf, townOf, withoutCompany, withPostcode } from '../src/services/postcodes.js';
import { RoutingError, type RoutingProvider } from '../src/services/routing.js';
import type { KnownPlace } from '../src/services/known-places.js';

// Owner, 02.12.2026: every address carries its postcode, and every lookup goes with it.

describe('reading and writing a postcode', () => {
  it('reads the German postcode of the address or its city field', () => {
    expect(postcodeOf('Industriestraße 5, D-38239 Salzgitter')).toBe('38239');
    expect(postcodeOf('Industriestraße 5, Salzgitter', 'D 38239 Salzgitter')).toBe('38239');
    expect(postcodeOf('Industriestraße 5, Salzgitter', 'Salzgitter')).toBeNull();
    expect(postcodeOf('ul. Fabryczna 5, 44-100 Gliwice')).toBeNull();
  });

  it('finds the town without its postcode', () => {
    expect(townOf('Werkstraße 1, Berlin')).toBe('Berlin');
    expect(townOf('Industriestraße 5, 38239 Salzgitter')).toBe('Salzgitter');
    expect(townOf('Salzgitter')).toBe('Salzgitter');
    expect(townOf('Werkstraße 1', '38239 Salzgitter')).toBe('Salzgitter');
    expect(townOf('Werkstraße 1')).toBeNull();
  });

  it('writes the postcode before the town and leaves a printed one alone', () => {
    expect(withPostcode('Lange Str. 5, Petershagen', '32469')).toBe('Lange Str. 5, 32469 Petershagen');
    expect(withPostcode('Salzgitter', '38239', 'Salzgitter')).toBe('38239 Salzgitter');
    expect(withPostcode('Werk Kassel, Tor 3', '34117', 'Kassel')).toBe('Werk Kassel, Tor 3, 34117 Kassel');
    expect(withPostcode('Werkstraße 1, 10115 Berlin', '10117', 'Berlin')).toBe('Werkstraße 1, 10115 Berlin');
  });

  it('knows «Frankfurt» is «Frankfurt am Main» but «Halle» is not «Hallenberg»', () => {
    expect(sameTownName('Frankfurt', 'Frankfurt am Main')).toBe(true);
    expect(sameTownName('Halle', 'Halle (Saale)')).toBe(true);
    expect(sameTownName('Halle', 'Hallenberg')).toBe(false);
  });
});

const register = (streets: Record<string, string[] | null>, towns: Record<string, string[] | null> = {}): PostcodeRegister & { streetPostcodes: ReturnType<typeof vi.fn>; townPostcodes: ReturnType<typeof vi.fn> } => ({
  streetPostcodes: vi.fn(async (street: string, town: string) => (`${street}|${town}` in streets ? streets[`${street}|${town}`]! : [])),
  townPostcodes: vi.fn(async (town: string) => (town in towns ? towns[town]! : []))
});
const place = (extra: Partial<KnownPlace>): KnownPlace => ({ name: 'Firma', street: null, postalCode: null, city: null, latitude: 52, longitude: 10, provider: 'ops-address', ...extra });

// Owner, 02.12.2026: «Schnellecke Transportlogistik GmbH Büttenstraße 4 D 08058 Zwickau, 08058 Zwickau» and München
// with the Dachau address of a rule learned under the town «Avis».
describe('the street, the town and the company of an address', () => {
  it('takes the company written before the street out of the address', () => {
    expect(withoutCompany('Schnellecke Transportlogistik GmbH Büttenstraße 4 D 08058 Zwickau', 'Schnellecke Transportlogistik GmbH')).toBe('Büttenstraße 4 D 08058 Zwickau');
    expect(withoutCompany('MAN Truck & Bus AG Max-Planck-Straße 1 D 85221 Dachau', 'MAN Truck & Bus SE')).toBe('Max-Planck-Straße 1 D 85221 Dachau');
    expect(withoutCompany('Schnellecke GmbH, Büttenstraße 4, 08058 Zwickau')).toBe('Büttenstraße 4, 08058 Zwickau');
    expect(withoutCompany('Büttenstraße 4, 08058 Zwickau', 'Schnellecke')).toBe('Büttenstraße 4, 08058 Zwickau');
    expect(withoutCompany('Werk Kassel, Tor 3, 34117 Kassel')).toBe('Werk Kassel, Tor 3, 34117 Kassel');
  });

  it('reads the street with its house number alone', () => {
    expect(streetPartOf('Schnellecke Transportlogistik GmbH Büttenstraße 4 D 08058 Zwickau')).toBe('Büttenstraße 4');
    expect(streetPartOf('Max-Planck-Straße 1, 85221 Dachau')).toBe('Max-Planck-Straße 1');
    expect(streetPartOf('Hafenstraße 5')).toBe('Hafenstraße 5');
  });

  it('learns a place with the town printed after its postcode, never with another town in the town field', () => {
    expect(placeLesson('MAN Truck & Bus AG Max-Planck-Straße 1 D 85221 Dachau', 'MAN Truck & Bus SE', 'Dachau')).toEqual({ street: 'Max-Planck-Straße 1', postalCode: '85221', city: 'Dachau' });
    expect(placeLesson('MAN Truck & Bus AG Max-Planck-Straße 1 D 85221 Dachau', 'MAN Truck & Bus SE', 'Avis')).toBeNull();
    expect(placeLesson('Lange Str. 5', null, '32469 Petershagen')).toEqual({ street: 'Lange Str. 5', postalCode: '32469', city: 'Petershagen' });
    expect(placeLesson('Zwickau', null, '08058 Zwickau')).toBeNull();
  });

  it('writes the town once', () => {
    expect(placeAddress('Büttenstraße 4', '08058 Zwickau')).toBe('Büttenstraße 4, 08058 Zwickau');
    expect(placeAddress('Schnellecke Transportlogistik GmbH Büttenstraße 4 D 08058 Zwickau', '08058 Zwickau')).toBe('Schnellecke Transportlogistik GmbH Büttenstraße 4 D 08058 Zwickau');
    expect(placeAddress('Büttenstraße 4, Zwickau', '08058 Zwickau')).toBe('Büttenstraße 4, 08058 Zwickau');
    expect(placeAddress('Büttenstraße 4', null)).toBe('Büttenstraße 4');
  });

  it('a rule kept with the whole address as its street gives it without a second town', () => {
    const rule: AddressRuleRecord = { pattern: 'schnellecke divers', kind: 'SITE', company: 'Schnellecke Transportlogistik GmbH', street: 'Schnellecke Transportlogistik GmbH Büttenstraße 4 D 08058 Zwickau',
      postalCode: '08058', city: 'Zwickau', latitude: 50.7, longitude: 12.5, requiresTermin: false };
    expect(applyRulesToStop({ company: 'Schnellecke', address: 'divers', city: 'divers', appointmentLocal: null }, [rule]).address).toBe('Schnellecke Transportlogistik GmbH Büttenstraße 4 D 08058 Zwickau');
  });
});

describe('finding a postcode the Auftrag does not print', () => {
  it('takes the printed one without asking anybody', async () => {
    const plz = register({});
    expect(await new PostcodeFinder({ register: plz }).find({ address: 'Werkstraße 1, 10115 Berlin' })).toEqual({ postalCode: '10115', source: 'PRINTED' });
    expect(plz.streetPostcodes).not.toHaveBeenCalled();
  });

  it('takes it from another row of the same Auftrag before the register', async () => {
    const plz = register({});
    const answer = await new PostcodeFinder({ register: plz }).find({ address: 'Industriestraße 5, Salzgitter', company: 'Bosch' },
      { siblings: [{ address: 'Industriestr. 5, 38239 Salzgitter', company: 'Bosch' }, { address: 'Hafenstraße 1, 28197 Bremen' }] });
    expect(answer).toEqual({ postalCode: '38239', source: 'DOCUMENT' });
    expect(plz.streetPostcodes).not.toHaveBeenCalled();
  });

  it('takes it from the address book or a learned place of the same door', async () => {
    const finder = new PostcodeFinder({ register: register({}) });
    expect(await finder.find({ address: 'Industriestraße 5, Salzgitter' }, { places: [place({ street: 'Industriestraße 5', postalCode: '38239', city: 'Salzgitter' })] }))
      .toEqual({ postalCode: '38239', source: 'ADDRESS_BOOK' });
    const rule: AddressRuleRecord = { pattern: 'seifert bremen', kind: 'SITE', company: 'Seifert Logistics', street: 'Senator-Bortscheller-Straße 1', postalCode: '28197', city: 'Bremen', latitude: 53.1, longitude: 8.7, requiresTermin: true };
    expect(await finder.find({ address: 'Bremen', city: 'Bremen', company: 'Seifert' }, { rules: [rule] })).toEqual({ postalCode: '28197', source: 'RULE' });
  });

  it('asks the register for the street in its town, then for the town', async () => {
    const plz = register({ 'Wolfsburger Straße|Braunschweig': ['38106'] }, { Bovenden: ['37120'] });
    const finder = new PostcodeFinder({ register: plz });
    expect(await finder.find({ address: 'Wolfsburger Straße 12, Braunschweig' })).toEqual({ postalCode: '38106', source: 'REGISTER' });
    expect(await finder.find({ address: 'Lager', city: 'Bovenden', company: 'Forex' })).toEqual({ postalCode: '37120', source: 'REGISTER' });
  });

  it('lets the first digits of the Tourbemerkung pick among the town\'s postcodes', async () => {
    const plz = register({}, { Wolfertschwenden: ['87787', '13000'] });
    expect(await new PostcodeFinder({ register: plz }).find({ address: 'Wolfertschwenden', city: 'Wolfertschwenden', postalPrefix: '87' }))
      .toEqual({ postalCode: '87787', source: 'REGISTER' });
  });

  it('lets the house number decide on a long street, the company on the map in a big town', async () => {
    const plz = register({ 'Hauptstraße|Berlin': ['10827', '13158'] }, { Salzgitter: ['38226', '38239', '38259'] });
    const findStructured = vi.fn(async () => ({ label: 'Hauptstraße 9, 13158 Berlin', latitude: 52.6, longitude: 13.4, provider: 'tomtom-structured', postalCode: '13158', street: 'Hauptstraße', houseNumber: '9' }));
    const findCompany = vi.fn(async () => ({ label: 'Salzgitter AG, 38239 Salzgitter', latitude: 52.1, longitude: 10.4, provider: 'tomtom-search', postalCode: '38239' }));
    const geocodePostcode = vi.fn(async (code: string) => ({ label: code, latitude: 52.15, longitude: 10.33, provider: 'nominatim', postalCode: code }));
    const finder = new PostcodeFinder({ register: plz, places: { findCompany, findStructured }, routing: { geocodePostcode } });
    expect(await finder.find({ address: 'Hauptstraße 9, Berlin' })).toEqual({ postalCode: '13158', source: 'GEOCODER' });
    expect(await finder.find({ address: 'Salzgitter', city: 'Salzgitter', company: 'Salzgitter AG' })).toEqual({ postalCode: '38239', source: 'GEOCODER' });
  });

  it('never guesses: several left, none, or no answer from the register go to the dispatcher', async () => {
    const plz = register({}, { Salzgitter: ['38226', '38239', '38259'], Nirgendwo: [] });
    const finder = new PostcodeFinder({ register: plz });
    expect(await finder.find({ address: 'Salzgitter', city: 'Salzgitter' })).toEqual({ postalCode: null, reason: 'AMBIGUOUS', candidates: ['38226', '38239', '38259'] });
    expect(await finder.find({ address: 'Nirgendwo', city: 'Nirgendwo' })).toEqual({ postalCode: null, reason: 'NOT_FOUND', candidates: [] });
    expect(await new PostcodeFinder({ register: register({ 'Hafenstraße|Bremen': null }, { Bremen: null }) }).find({ address: 'Hafenstraße 1, Bremen' }))
      .toEqual({ postalCode: null, reason: 'UNAVAILABLE', candidates: [] });
    expect(await finder.find({ address: 'Werkstraße 1' })).toEqual({ postalCode: null, reason: 'NO_TOWN', candidates: [] });
  });
});

describe('the official register (OpenPLZ)', () => {
  it('asks streets by name and town without a postcode, literally, and keeps only that street in that town', async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: URL) => {
      urls.push(url.toString());
      const rows = url.pathname.endsWith('/de/Streets')
        ? [{ name: 'Industriestraße', postalCode: '38239', locality: 'Salzgitter' }, { name: 'Industriestraße', postalCode: '38226', locality: 'Salzgitter' },
          { name: 'Industrieweg', postalCode: '38259', locality: 'Salzgitter' }, { name: 'Industriestraße', postalCode: '31226', locality: 'Peine' }]
        : [{ name: 'Bovenden', postalcode: '37120' }, { name: 'Bovenden-Nord', postalcode: '37121' }];
      return new Response(JSON.stringify(rows), { status: 200 });
    });
    const checker = new OpenPlzChecker(fetchImpl as unknown as typeof fetch, 'https://plz.test/');
    expect(await checker.streetPostcodes('Industriestr.', 'Salzgitter')).toEqual(['38226', '38239']);
    expect(await checker.townPostcodes('Bovenden')).toEqual(['37120']);
    const street = new URL(urls[0]!);
    expect(street.searchParams.get('name')).toBe('Industrie');
    expect(street.searchParams.get('locality')).toBe('Salzgitter');
    expect(street.searchParams.has('postalCode')).toBe(false);
    expect(await checker.townPostcodes('Halle (Saale)')).toEqual([]);
    expect(new URL(urls.at(-1)!).searchParams.get('name')).toBe('Halle \\(Saale\\)');
  });

  it('says «no answer» instead of «no postcode» when the register is down', async () => {
    const checker = new OpenPlzChecker(vi.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch, 'https://plz.test/');
    expect(await checker.streetPostcodes('Hafenstraße', 'Bremen')).toBeNull();
    expect(await checker.townPostcodes('Bremen')).toBeNull();
  });
});

describe('every lookup goes with the postcode', () => {
  it('searches with the postcode it found and says where it came from', async () => {
    const geocode = vi.fn(async (query: string) => ({ label: `${query}, Deutschland`, latitude: 52.27, longitude: 10.52, provider: 'nominatim', city: 'Braunschweig', postalCode: '38106', street: 'Wolfsburger Straße', houseNumber: '12' }));
    const result = await resolveAddressWithFallback({ geocode } as unknown as RoutingProvider, { address: 'Wolfsburger Straße 12, Braunschweig' }, undefined, [], [],
      { postcodes: new PostcodeFinder({ register: register({ 'Wolfsburger Straße|Braunschweig': ['38106'] }) }) });
    expect(geocode.mock.calls[0]![0]).toContain('38106');
    expect(result).toMatchObject({ precision: 'EXACT', postcode: { postalCode: '38106', source: 'REGISTER' }, sourceAddress: 'Wolfsburger Straße 12, 38106 Braunschweig' });
  });

  it('searches nothing without a postcode and tells the dispatcher why', async () => {
    const geocode = vi.fn();
    const lookup = resolveAddressWithFallback({ geocode } as unknown as RoutingProvider, { address: 'Salzgitter', city: 'Salzgitter' }, undefined, [], [],
      { postcodes: new PostcodeFinder({ register: register({}, { Salzgitter: ['38226', '38239'] }) }) });
    await expect(lookup).rejects.toMatchObject({ statusCode: 422, message: expect.stringContaining('38226, 38239') });
    await expect(lookup).rejects.toBeInstanceOf(RoutingError);
    expect(geocode).not.toHaveBeenCalled();
  });

  it('drops the company found under another postcode far from the printed one', async () => {
    const area = { label: '38239 Salzgitter', latitude: 52.15, longitude: 10.33, provider: 'nominatim', postalCode: '38239' };
    const routing = { geocode: vi.fn(async () => area), geocodePostcode: vi.fn(async () => area) } as unknown as RoutingProvider;
    const findCompany = vi.fn(async () => ({ label: 'Bosch, 70469 Stuttgart', latitude: 48.8, longitude: 9.18, provider: 'tomtom-search', city: 'Stuttgart', postalCode: '70469' }));
    const result = await resolveAddressWithFallback(routing, { address: '38239 Salzgitter', city: 'Salzgitter', company: 'Bosch' }, undefined, [], [], { places: { findCompany } });
    expect(result.provider).not.toBe('tomtom-search');
    expect(result.attempts.join(' ')).toContain('индекс 70469, а не 38239, отброшено');
  });
});

describe('a learned place without a postcode', () => {
  const rule: AddressRuleRecord = { pattern: 'bosch salzgitter', kind: 'SITE', company: 'Bosch', street: 'Am Werk 1', postalCode: null, city: 'Salzgitter', latitude: 52.1, longitude: 10.4, requiresTermin: false };
  const stop = (address: string) => ({ company: 'Bosch', address, city: 'Salzgitter', appointmentLocal: null });

  it('no longer replaces a printed street with its house number', () => {
    expect(applyRulesToStop(stop('Industriestraße 5, Salzgitter'), [rule])).toMatchObject({ address: 'Industriestraße 5, Salzgitter', ruleApplied: false });
  });

  it('still fills a stop that printed only the town', () => {
    expect(applyRulesToStop(stop('Salzgitter'), [rule])).toMatchObject({ address: 'Am Werk 1, Salzgitter', ruleApplied: true });
  });
});

describe('saving a stop needs its postcode', () => {
  const saved = [{ id: 's1', address: 'Hafenstraße 1, Bremen', city: 'Bremen' }];

  it('asks it of new stops and of changed places, not of old ones nobody touched', () => {
    expect(stopsMissingPostcode([{ id: 's1', address: 'Hafenstraße 1, Bremen', city: 'Bremen' }], saved)).toEqual([]);
    expect(stopsMissingPostcode([{ id: 's1', address: 'Hafenstraße 2, Bremen', city: 'Bremen' }], saved)).toEqual([1]);
    expect(stopsMissingPostcode([{ address: 'Werkstraße 1, Berlin' }, { address: 'Werkstraße 1', city: { postalCode: '10115', name: 'Berlin' } }, { address: 'Am Hafen 2', city: '28197 Bremen' }])).toEqual([1]);
  });

  it('refuses the save with the stops to fix', () => {
    expect(() => requirePostcodes([{ address: 'Werkstraße 1, 10115 Berlin' }, { address: 'Werkstraße 1, Berlin' }, { address: 'Kassel' }]))
      .toThrow('Точки 2, 3: в адресе нет индекса (5 цифр).');
    try { requirePostcodes([{ address: 'Kassel' }]); } catch (error) { expect(error).toMatchObject({ statusCode: 400 }); }
  });
});
