import type { GeocodeResult } from '../domain.js';
import { addressParts, type PlaceSearch, type PostcodeRegister } from './address-check.js';
import { findSiteRule, type AddressRuleRecord } from './address-rules.js';
import { sameStreet } from './address-resolution.js';
import { companyKey, type KnownPlace } from './known-places.js';
import { postcodeOf, sameTownName, townOf } from './postcodes.js';

/** Where a postcode came from when the Auftrag did not print it. */
export type PostcodeSource = 'PRINTED' | 'DOCUMENT' | 'ADDRESS_BOOK' | 'RULE' | 'REGISTER' | 'GEOCODER';
export type PostcodeFound = { postalCode: string; source: PostcodeSource };
export type PostcodeMissing = { postalCode: null; reason: 'NO_TOWN' | 'NOT_FOUND' | 'AMBIGUOUS' | 'UNAVAILABLE'; candidates: string[] };
export type PostcodeAnswer = PostcodeFound | PostcodeMissing;

export type PostcodeQuery = {
  address: string;
  city?: string | null;
  company?: string | null;
  /** «87» of «87 Wolfertschwenden» in a Tourbemerkung: the first digits of the postcode. */
  postalPrefix?: string | null;
};
export type PostcodeContext = {
  rules?: AddressRuleRecord[];
  places?: KnownPlace[];
  /** The other stops of the same Auftrag: a row of the same street or company often prints the postcode. */
  siblings?: PostcodeQuery[];
};

const MAX_CANDIDATES = 5;

/** What the dispatcher reads next to the address when OPS filled in the postcode. */
export const POSTCODE_SOURCE_TEXT: Record<Exclude<PostcodeSource, 'PRINTED'>, string> = {
  DOCUMENT: 'по другой строке этого Auftrag',
  ADDRESS_BOOK: 'в адресной книге OPS',
  RULE: 'в выученном адресе',
  REGISTER: 'в справочнике индексов',
  GEOCODER: 'по карте'
};

/**
 * Finds the postcode of a stop that does not print one (owner, 02.12.2026): the same Auftrag, the fleet's address book
 * and learned places, then the official register by street and town, and only when the register leaves several
 * postcodes the house number or the company on the map decides. Never a guess: several left means the dispatcher picks.
 */
export class PostcodeFinder {
  constructor(private readonly sources: { register?: PostcodeRegister; places?: PlaceSearch; routing?: { geocodePostcode?(postalCode: string): Promise<GeocodeResult | null> } } = {}) {}

  async find(query: PostcodeQuery, context: PostcodeContext = {}): Promise<PostcodeAnswer> {
    const printed = postcodeOf(query.address, query.city);
    if (printed) return { postalCode: printed, source: 'PRINTED' };
    const town = townOf(query.address, query.city);
    if (!town) return { postalCode: null, reason: 'NO_TOWN', candidates: [] };
    const prefix = /^\d{1,4}$/.test(query.postalPrefix ?? '') ? query.postalPrefix! : null;
    const fits = (code: string) => !prefix || code.startsWith(prefix);
    const parts = addressParts(query.address, town);
    const street = parts.street;
    const company = companyKey(query.company);

    const sameDoor = (other: { street?: string | null; company?: string | null }) => street
      ? Boolean(other.street) && sameStreet(street, other.street!)
      : company.length >= 4 && companyKey(other.company) === company;

    const fromDocument = new Set<string>();
    for (const sibling of context.siblings ?? []) {
      const code = postcodeOf(sibling.address, sibling.city);
      if (!code || !fits(code) || !sameTownName(townOf(sibling.address, sibling.city), town)) continue;
      if (sameDoor({ street: addressParts(sibling.address, sibling.city).street, company: sibling.company })) fromDocument.add(code);
    }
    if (fromDocument.size === 1) return found([...fromDocument][0]!, 'DOCUMENT');

    const fromBook = new Set<string>();
    for (const place of context.places ?? []) {
      if (!place.postalCode || !fits(place.postalCode) || !sameTownName(place.city, town)) continue;
      const placeStreet = place.street ? addressParts(place.street).street ?? place.street.replace(/\s+\d.*$/, '') : null;
      if (sameDoor({ street: placeStreet, company: place.name })) fromBook.add(place.postalCode);
    }
    if (fromBook.size === 1) return found([...fromBook][0]!, 'ADDRESS_BOOK');

    const rule = context.rules ? findSiteRule(query.company, town, context.rules) : null;
    const fromRule = rule?.postalCode && fits(rule.postalCode) && (!rule.city || sameTownName(rule.city, town)) ? rule.postalCode : null;
    if (fromRule && !fromBook.size) return found(fromRule, 'RULE');

    const known = new Set([...fromDocument, ...fromBook, ...(fromRule ? [fromRule] : [])]);
    const register = this.sources.register;
    let candidates: string[] = [];
    let unavailable = !register;

    if (register && street) {
      const codes = await register.streetPostcodes(street, town);
      if (codes === null) unavailable = true;
      else {
        candidates = codes.filter(fits);
        if (candidates.length === 1) return found(candidates[0]!, 'REGISTER');
      }
    }
    if (register && !candidates.length) {
      const codes = await register.townPostcodes(town);
      if (codes === null) unavailable = true;
      else {
        unavailable = false;
        candidates = codes.filter(fits);
        if (candidates.length === 1) return found(candidates[0]!, 'REGISTER');
      }
    }

    if (candidates.length > 1) {
      // A long street or a big town has several postcodes: what the fleet already knows of this place picks one of them.
      const agreed = candidates.filter((code) => known.has(code));
      if (agreed.length === 1) return found(agreed[0]!, fromDocument.has(agreed[0]!) ? 'DOCUMENT' : fromBook.has(agreed[0]!) ? 'ADDRESS_BOOK' : 'RULE');
      const mapped = await this.fromMap({ street, houseNumber: parts.houseNumber, town, company: query.company, candidates });
      if (mapped) return found(mapped, 'GEOCODER');
    }

    const left = candidates.length ? candidates : [...known].sort();
    if (left.length > 1) return { postalCode: null, reason: 'AMBIGUOUS', candidates: left.slice(0, MAX_CANDIDATES) };
    return { postalCode: null, reason: unavailable ? 'UNAVAILABLE' : 'NOT_FOUND', candidates: left };
  }

  /** The house on its street, or the company in its town, as the map knows it: its postcode must be one of the candidates. */
  private async fromMap(input: { street?: string; houseNumber?: string; town: string; company?: string | null; candidates: string[] }): Promise<string | null> {
    const search = this.sources.places;
    if (!search) return null;
    if (input.street && input.houseNumber && search.findStructured) {
      const hit = await search.findStructured({ street: input.street, houseNumber: input.houseNumber, city: input.town }).catch(() => null);
      if (hit?.postalCode && input.candidates.includes(hit.postalCode) && hit.street && sameStreet(input.street, hit.street)) return hit.postalCode;
    }
    if (!input.street && input.company?.trim() && this.sources.routing?.geocodePostcode) {
      const area = await this.sources.routing.geocodePostcode(input.candidates[0]!).catch(() => null);
      const hit = area ? await search.findCompany(input.company, area).catch(() => null) : null;
      if (hit?.postalCode && input.candidates.includes(hit.postalCode)) return hit.postalCode;
    }
    return null;
  }
}

function found(postalCode: string, source: PostcodeSource): PostcodeFound {
  return { postalCode, source };
}
