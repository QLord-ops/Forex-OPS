import { describe, expect, it, vi } from 'vitest';
import { buildAddressCandidates, ortsteilOf, resolveAddressWithFallback } from '../src/services/address-resolution.js';
import { PostcodeFinder } from '../src/services/postcode-finder.js';
import { RoutingError, type RoutingProvider } from '../src/services/routing.js';

// Owner, 16.11.2026: «Zachower Str. 4, Ketzin OT Tremmen» — «Адрес не найден». The free geocoder knows the Ortsteil
// «Tremmen», but neither the street nor «Ketzin OT Tremmen» written together.
const TREMMEN = { latitude: 52.509, longitude: 12.789 };
const input = { address: 'Zachower Str. 4, Ketzin OT Tremmen', city: 'Ketzin OT Tremmen', company: 'Lorberg Quality Plants GmbH & Co. KG' };
// The Auftrag prints no postcode: the register knows the street's one, and every lookup goes with it (owner, 02.12.2026).
const register = { streetPostcodes: vi.fn(async () => ['14669']), townPostcodes: vi.fn(async () => ['14669']) };
const sources = (places?: { findCompany: () => Promise<null>; findAddress: () => Promise<unknown> }) => ({ postcodes: new PostcodeFinder({ register }), ...(places ? { places } : {}) }) as never;
const nominatim = () => vi.fn(async (query: string) => {
  if (query === '14669 Tremmen') return { label: 'Tremmen, Ketzin/Havel, Havelland, Brandenburg, Deutschland', city: 'Ketzin/Havel', ...TREMMEN, provider: 'nominatim' };
  throw new RoutingError('Адрес не найден.', 404);
});

describe('a town with its Ortsteil (Ketzin OT Tremmen)', () => {
  it('splits into the town and the Ortsteil', () => {
    expect(ortsteilOf('Ketzin OT Tremmen')).toEqual({ full: 'Ketzin OT Tremmen', town: 'Ketzin', district: 'Tremmen' });
    expect(ortsteilOf('Zachower Str. 4, Ketzin OT Tremmen')).toMatchObject({ town: 'Ketzin', district: 'Tremmen' });
    expect(ortsteilOf('Braunschweig')).toBeNull();
  });

  it('asks the street in the Ortsteil and in the town before falling back to them', () => {
    const queries = buildAddressCandidates('Zachower Str. 4, 14669 Ketzin OT Tremmen', input.city, input.company);
    expect(queries.slice(0, 4).map((item) => item.precision)).toEqual(['EXACT', 'STREET', 'EXACT', 'STREET']);
    expect(queries.map((item) => item.query)).toEqual(expect.arrayContaining(['Zachower straße 4, 14669 Tremmen', 'Zachower straße 4, 14669 Ketzin', '14669 Tremmen', '14669 Ketzin']));
    expect(queries.map((item) => item.query)).not.toContain('Tremmen');
  });

  it('is found at least at the Ortsteil of its postcode instead of «Адрес не найден»', async () => {
    const result = await resolveAddressWithFallback({ geocode: nominatim() } as unknown as RoutingProvider, input, undefined, [], [], sources());
    expect(result).toMatchObject({ ...TREMMEN, precision: 'POSTCODE_CITY', postcode: { postalCode: '14669', source: 'REGISTER' } });
    expect(result.sourceAddress).toBe('Zachower Str. 4, 14669 Ketzin OT Tremmen');
  });

  it('takes the street from TomTom when the free geocoder has only the town', async () => {
    const findAddress = vi.fn(async () => ({ label: 'Zachower Straße 4, 14669 Ketzin/Havel', latitude: 52.511, longitude: 12.792, provider: 'tomtom-geocode', city: 'Ketzin/Havel', postalCode: '14669', exact: true }));
    const result = await resolveAddressWithFallback({ geocode: nominatim() } as unknown as RoutingProvider, input, undefined, [], [], { places: { findCompany: vi.fn(async () => null), findAddress } });
    expect(result).toMatchObject({ latitude: 52.511, provider: 'tomtom-geocode', precision: 'EXACT' });
    expect(findAddress).toHaveBeenCalledTimes(1);
  });

  it('a TomTom answer far from the town is dropped and the town is used', async () => {
    const findAddress = vi.fn(async () => ({ label: 'Zachower Straße 4, 80331 München', latitude: 48.14, longitude: 11.58, provider: 'tomtom-geocode', city: 'München', postalCode: '80331' }));
    const result = await resolveAddressWithFallback({ geocode: nominatim() } as unknown as RoutingProvider, input, undefined, [], [], sources({ findCompany: vi.fn(async () => null), findAddress }));
    expect(result).toMatchObject({ ...TREMMEN });
  });
});
