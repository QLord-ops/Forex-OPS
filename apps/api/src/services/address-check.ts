import type { GeocodeResult } from "../domain.js";

export type AddressCheckStatus = "OK" | "UNKNOWN_POSTCODE" | "POSTCODE_NOT_IN_CITY" | "STREET_NOT_IN_POSTCODE";
export type AddressCheck = { status: AddressCheckStatus; message?: string; cities?: string[] };

export interface AddressChecker {
  check(input: { address: string; city?: string | null }): Promise<AddressCheck | null>;
}

export interface PlaceSearch {
  findCompany(company: string, near: { latitude: number; longitude: number }): Promise<(GeocodeResult & { postalCode?: string }) | null>;
  /** The same address asked of a second, independent source; null when it has no street-level answer or is off. */
  findAddress?(query: string): Promise<(GeocodeResult & { postalCode?: string; exact?: boolean }) | null>;
  /** The address asked field by field (street, house number, postcode, town): no guessing which word is the town. */
  findStructured?(parts: StructuredAddress): Promise<(GeocodeResult & { postalCode?: string; exact?: boolean }) | null>;
  /** Any place a dispatcher types for a route preview — a town, a postcode, a street; null when nothing or off. */
  findPlace?(query: string): Promise<(GeocodeResult & { postalCode?: string }) | null>;
}

export type StructuredAddress = { street: string; houseNumber?: string | null; postalCode?: string | null; city?: string | null };

/** A town of the official register with its postcode: «37120 Bovenden». */
export type PostcodeTown = { postalCode: string; city: string; district: string | null };

/** The towns of a postcode, or of the first digits of one, for the address field. Null means the register did not answer. */
export interface PostcodeTowns {
  postcodeTowns(postcode: string, town?: string): Promise<PostcodeTown[] | null>;
}

/** Which postcodes a street or a town has, from the official register. Null means the register did not answer. */
export interface PostcodeRegister {
  streetPostcodes(street: string, town: string): Promise<string[] | null>;
  townPostcodes(town: string): Promise<string[] | null>;
}

type Fetch = typeof fetch;
const TIMEOUT_MS = 5_000;
type RegisterRow = { name?: string; postalCode?: string; postalcode?: string; locality?: string };

/** Official German postcodes and streets (openplzapi.org, free, no key). Any failure means "not checked", never an alarm. */
export class OpenPlzChecker implements AddressChecker, PostcodeRegister, PostcodeTowns {
  private readonly cache = new Map<string, Promise<unknown>>();
  private readonly baseUrl: string;

  constructor(private readonly fetchImpl: Fetch = fetch, baseUrl = process.env.OPENPLZ_BASE_URL || "https://openplzapi.org/") {
    this.baseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  }

  async check(input: { address: string; city?: string | null }): Promise<AddressCheck | null> {
    const parts = addressParts(input.address, input.city);
    if (!parts.postalCode) return null;
    try {
      const localities = await this.get<Array<{ name: string }>>("de/Localities", { postalCode: parts.postalCode, pageSize: "50" });
      const cities = [...new Set(localities.map((item) => item.name))];
      if (!cities.length) return { status: "UNKNOWN_POSTCODE", message: `Индекса ${parts.postalCode} нет в справочнике Германии. Проверьте индекс.` };
      if (parts.city && !cities.some((name) => sameTown(name, parts.city!))) {
        return { status: "POSTCODE_NOT_IN_CITY", cities,
          message: `Индекс ${parts.postalCode} — это ${cities.slice(0, 3).join(", ")}, а не ${parts.city}. Проверьте индекс или город.` };
      }
      const stem = parts.street ? streetStem(parts.street) : "";
      if (stem.length >= 3) {
        const streets = await this.get<Array<{ name: string }>>("de/Streets", { name: stem.slice(0, 6), postalCode: parts.postalCode, pageSize: "50" });
        const wanted = streetKey(parts.street!);
        if (!streets.some((item) => { const key = streetKey(item.name); return key.startsWith(wanted) || wanted.startsWith(key); })) {
          return { status: "STREET_NOT_IN_POSTCODE", cities,
            message: `Улицы «${parts.street}» нет при индексе ${parts.postalCode} (${cities[0]}). Проверьте улицу или индекс.` };
        }
      }
      return { status: "OK", cities };
    } catch {
      return null;
    }
  }

  /** The postcodes of a street in a town, asked without a postcode: «Industriestraße» in Salzgitter. */
  async streetPostcodes(street: string, town: string): Promise<string[] | null> {
    const stem = streetStem(street).replace(/[-\s]+$/, "");
    if (stem.length < 3 || !town.trim()) return [];
    try {
      const rows = await this.get<RegisterRow[]>("de/Streets", { name: literal(stem.slice(0, 40)), locality: literal(town.trim()), pageSize: "50" });
      const wanted = streetKey(street);
      return codesOf(inTown(rows.filter((row) => {
        const key = streetKey(row.name ?? "");
        return Boolean(key) && (key.startsWith(wanted) || wanted.startsWith(key));
      }), (row) => row.locality, town));
    } catch {
      return null;
    }
  }

  /** Every postcode of a town: one for «Bovenden», many for «Salzgitter». */
  async townPostcodes(town: string): Promise<string[] | null> {
    if (!town.trim()) return [];
    try {
      const rows = await this.get<RegisterRow[]>("de/Localities", { name: literal(town.trim()), pageSize: "50" });
      return codesOf(inTown(rows, (row) => row.name, town));
    } catch {
      return null;
    }
  }

  /** «37120» → Bovenden; «371» → every town whose postcode starts so; «37120 Bov» keeps the towns starting with «Bov». */
  async postcodeTowns(postcode: string, town = ""): Promise<PostcodeTown[] | null> {
    if (!/^\d{3,5}$/.test(postcode)) return [];
    try {
      const rows = await this.get<Array<RegisterRow & { district?: { name?: string }; municipality?: { name?: string } }>>("de/Localities",
        { postalCode: postcode.length === 5 ? postcode : `^${postcode}`, pageSize: "50" });
      const wanted = normalize(town);
      const seen = new Set<string>();
      return rows.flatMap((row) => {
        const postalCode = row.postalCode ?? row.postalcode ?? "", city = row.name?.trim() ?? "";
        const key = `${postalCode} ${normalize(city)}`;
        if (!/^\d{5}$/.test(postalCode) || !city || seen.has(key) || (wanted && !normalize(city).startsWith(wanted))) return [];
        seen.add(key);
        const district = row.district?.name?.trim() || row.municipality?.name?.trim() || null;
        return [{ postalCode, city, district: district && normalize(district) !== normalize(city) ? district : null }];
      }).sort((a, b) => a.postalCode.localeCompare(b.postalCode) || a.city.localeCompare(b.city, "de"));
    } catch {
      return null;
    }
  }

  private get<T>(path: string, query: Record<string, string>): Promise<T> {
    const url = new URL(path, this.baseUrl);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const key = url.toString();
    let request = this.cache.get(key) as Promise<T> | undefined;
    if (!request) {
      request = fetchJson<T>(this.fetchImpl, url);
      request.catch(() => this.cache.delete(key));
      if (this.cache.size > 2_000) this.cache.delete(this.cache.keys().next().value as string);
      this.cache.set(key, request);
    }
    return request;
  }
}

/** Company search near the stop's town (TomTom Search, same server key as routing). Off without the key. */
export class TomTomPlaceSearch implements PlaceSearch {
  private readonly cache = new Map<string, Promise<(GeocodeResult & { postalCode?: string }) | null>>();
  private day = "";
  private used = 0;

  constructor(
    private readonly fetchImpl: Fetch = fetch,
    private readonly config: { apiKey?: string; enabled?: boolean; baseUrl?: string; dailyCap?: number } = {}
  ) {}

  private get apiKey() { return this.config.apiKey ?? process.env.TOMTOM_API_KEY ?? process.env.TOMTOM_ROUTING_API_KEY; }
  private get enabled() { return this.config.enabled ?? process.env.TOMTOM_FREE_TIER_CONFIRMED === "true"; }

  async findCompany(company: string, near: { latitude: number; longitude: number }) {
    const name = company.trim();
    if (!name || !this.enabled || !this.apiKey) return null;
    const key = `${normalize(name)}|${near.latitude.toFixed(2)}|${near.longitude.toFixed(2)}`;
    let request = this.cache.get(key);
    if (!request) {
      if (!this.spend()) return null;
      request = this.search(name, near).catch(() => null);
      if (this.cache.size > 1_000) this.cache.delete(this.cache.keys().next().value as string);
      this.cache.set(key, request);
    }
    return request;
  }

  async findAddress(query: string) {
    const text = query.trim();
    if (!text || !this.enabled || !this.apiKey) return null;
    const key = `address|${normalize(text)}`;
    let request = this.cache.get(key);
    if (!request) {
      if (!this.spend()) return null;
      request = this.geocode(text).catch(() => null);
      if (this.cache.size > 1_000) this.cache.delete(this.cache.keys().next().value as string);
      this.cache.set(key, request);
    }
    return request;
  }

  async findPlace(query: string) {
    const text = query.trim();
    if (!text || !this.enabled || !this.apiKey) return null;
    const key = `place|${normalize(text)}`;
    let request = this.cache.get(key);
    if (!request) {
      if (!this.spend()) return null;
      request = this.place(text).catch(() => null);
      if (this.cache.size > 1_000) this.cache.delete(this.cache.keys().next().value as string);
      this.cache.set(key, request);
    }
    return request;
  }

  async findStructured(parts: StructuredAddress) {
    if (!parts.street.trim() || !this.enabled || !this.apiKey) return null;
    const fields = { streetName: parts.street.trim(), streetNumber: parts.houseNumber?.trim() ?? "", postalCode: parts.postalCode?.trim() ?? "", municipality: parts.city?.trim() ?? "" };
    const key = `structured|${normalize(Object.values(fields).join(" "))}`;
    let request = this.cache.get(key);
    if (!request) {
      if (!this.spend()) return null;
      request = this.structured(fields).catch(() => null);
      if (this.cache.size > 1_000) this.cache.delete(this.cache.keys().next().value as string);
      this.cache.set(key, request);
    }
    return request;
  }

  private async structured(fields: Record<string, string>) {
    const base = this.config.baseUrl ?? process.env.TOMTOM_ROUTING_BASE_URL ?? "https://api.tomtom.com/";
    const url = new URL("search/2/structuredGeocode.json", base.endsWith("/") ? base : `${base}/`);
    for (const [k, v] of Object.entries({ key: this.apiKey!, countryCode: "DE", language: "de-DE", limit: "1", ...fields })) if (v) url.searchParams.set(k, v);
    const data = await fetchJson<{ results?: TomTomResult[] }>(this.fetchImpl, url);
    return streetLevelHit(data.results?.[0], fields.streetName, "tomtom-structured");
  }

  private async geocode(query: string) {
    const base = this.config.baseUrl ?? process.env.TOMTOM_ROUTING_BASE_URL ?? "https://api.tomtom.com/";
    const url = new URL(`search/2/geocode/${encodeURIComponent(query)}.json`, base.endsWith("/") ? base : `${base}/`);
    for (const [k, v] of Object.entries({ key: this.apiKey!, countrySet: "DE", language: "de-DE", limit: "1" })) url.searchParams.set(k, v);
    const data = await fetchJson<{ results?: TomTomResult[] }>(this.fetchImpl, url);
    return streetLevelHit(data.results?.[0], query, "tomtom-geocode");
  }

  private async place(query: string) {
    const base = this.config.baseUrl ?? process.env.TOMTOM_ROUTING_BASE_URL ?? "https://api.tomtom.com/";
    const url = new URL(`search/2/geocode/${encodeURIComponent(query)}.json`, base.endsWith("/") ? base : `${base}/`);
    for (const [k, v] of Object.entries({ key: this.apiKey!, countrySet: "DE", language: "de-DE", limit: "1" })) url.searchParams.set(k, v);
    const hit = (await fetchJson<{ results?: TomTomResult[] }>(this.fetchImpl, url)).results?.[0];
    if (!hit?.position) return null;
    return { label: hit.address?.freeformAddress ?? query, latitude: hit.position.lat, longitude: hit.position.lon, provider: "tomtom-geocode",
      city: hit.address?.municipality, postalCode: hit.address?.postalCode };
  }

  private spend(): boolean {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.day) { this.day = today; this.used = 0; }
    const cap = this.config.dailyCap ?? Number(process.env.TOMTOM_SEARCH_DAILY_CAP || 1_000);
    if (this.used >= cap) return false;
    this.used += 1;
    return true;
  }

  private async search(company: string, near: { latitude: number; longitude: number }) {
    const base = this.config.baseUrl ?? process.env.TOMTOM_ROUTING_BASE_URL ?? "https://api.tomtom.com/";
    const url = new URL(`search/2/search/${encodeURIComponent(company)}.json`, base.endsWith("/") ? base : `${base}/`);
    for (const [k, v] of Object.entries({ key: this.apiKey!, countrySet: "DE", language: "de-DE", limit: "5",
      lat: String(near.latitude), lon: String(near.longitude), radius: "25000", idxSet: "POI" })) url.searchParams.set(k, v);
    const data = await fetchJson<{ results?: TomTomResult[] }>(this.fetchImpl, url);
    const wanted = companyTokens(company);
    const hit = (data.results ?? []).find((item) => {
      const tokens = companyTokens(item.poi?.name ?? "");
      return Boolean(item.position) && wanted.some((token) => tokens.includes(token));
    });
    if (!hit?.position) return null;
    const address = hit.address ?? {};
    const label = [hit.poi?.name, address.freeformAddress].filter(Boolean).join(", ");
    return { label, latitude: hit.position.lat, longitude: hit.position.lon, provider: "tomtom-search",
      city: address.municipality, postalCode: address.postalCode };
  }
}

const STREET_LEVEL = new Set(["Point Address", "Address Range", "Street", "Cross Street"]);
type TomTomResult = { type?: string; poi?: { name?: string }; position?: { lat: number; lon: number };
  address?: { freeformAddress?: string; municipality?: string; postalCode?: string; streetName?: string; streetNumber?: string } };

/** A town or a postcode area is no answer to a street address. «Point Address» is the house itself, a range is interpolated. */
function streetLevelHit(hit: TomTomResult | undefined, fallbackLabel: string, provider: string) {
  if (!hit?.position || !hit.type || !STREET_LEVEL.has(hit.type)) return null;
  return { label: hit.address?.freeformAddress ?? fallbackLabel, latitude: hit.position.lat, longitude: hit.position.lon, provider,
    city: hit.address?.municipality, postalCode: hit.address?.postalCode, street: hit.address?.streetName ?? null,
    houseNumber: hit.address?.streetNumber ?? null, exact: hit.type === "Point Address" || hit.type === "Address Range" };
}

async function fetchJson<T>(fetchImpl: Fetch, url: URL): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { signal: controller.signal, headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

/** Street, postcode and city from a printed address: "Industriestr. 5, D-38239 Salzgitter". */
export function addressParts(address: string, city?: string | null): { street?: string; houseNumber?: string; postalCode?: string; city?: string } {
  const text = address.replace(/\bD\s*[-–]?\s*(?=\d{5}\b)/gi, "").replace(/\s+/g, " ").trim();
  const postalCode = text.match(/\b\d{5}\b/)?.[0] ?? (city ?? "").match(/\b\d{5}\b/)?.[0];
  const cityName = (city ?? "").replace(/\bD\s*[-–]?\s*/gi, "").replace(/\b\d{5}\b/, "").replace(/[,.\s]+$/, "").trim()
    || (postalCode && text.includes(postalCode) ? text.slice(text.indexOf(postalCode) + 5).replace(/^[,\s]+/, "").split(",")[0]!.trim() : "");
  const head = (postalCode && text.includes(postalCode) ? text.slice(0, text.indexOf(postalCode)) : text).split(",").map((s) => s.trim()).filter(Boolean);
  // The street is the part with a house number; a line without one ("Werk 2", a company) is not checked. Of «Halle 3,
  // Eichenstraße 2b» the street is the one named like a street, else the last one before the postcode.
  const numbered = head.flatMap((part) => {
    const match = /^(\p{L}.*?\p{L}.*?)\.?\s+(\d+\s*[a-zA-Z]?(?:\s*[-/]\s*\d+[a-zA-Z]?)?)$/u.exec(part);
    return match && /\p{L}{3,}/u.test(match[1]) ? [{ street: match[1].trim(), houseNumber: match[2].replace(/\s+/g, "") }] : [];
  });
  const chosen = numbered.find((item) => STREET_WORD.test(item.street)) ?? numbered.at(-1);
  return { street: chosen?.street || undefined, ...(chosen ? { houseNumber: chosen.houseNumber } : {}), postalCode, city: cityName && !/\d/.test(cityName) ? cityName : undefined };
}

const STREET_WORD = /(stra(ß|ss)e|str\.?|weg|allee|platz|ring|damm|gasse|ufer|chaussee|steig|pfad|markt|wall|graben|kamp|hof|park|berg|feld)$|^(am|an der|an den|auf der|auf dem|im|in der|zum|zur|unter den)\s/iu;

function streetStem(street: string): string {
  return street.replace(/(straße|strasse|str\.?)(?=\s|$)/giu, "").replace(/[^\p{L}\s-]/gu, "").replace(/\s+/g, " ").trim();
}

function streetKey(street: string): string {
  return normalize(street.replace(/(straße|strasse|str\.?)(?=\s|$|-)/giu, "str"));
}

/** The register reads its parameters as regular expressions: a dot or a bracket in a name is meant literally. */
function literal(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Rows of exactly this town; «Frankfurt» may stand for «Frankfurt am Main» only when no town is called just that. */
function inTown(rows: RegisterRow[], nameOf: (row: RegisterRow) => string | undefined, town: string): RegisterRow[] {
  const wanted = normalize(town);
  const exact = rows.filter((row) => normalize(nameOf(row) ?? "") === wanted);
  if (exact.length) return exact;
  return rows.filter((row) => { const name = normalize(nameOf(row) ?? ""); return Boolean(name && wanted) && (name.startsWith(`${wanted} `) || wanted.startsWith(`${name} `)); });
}

function codesOf(rows: RegisterRow[]): string[] {
  return [...new Set(rows.map((row) => row.postalCode ?? row.postalcode ?? "").filter((code) => /^\d{5}$/.test(code)))].sort();
}

function sameTown(a: string, b: string): boolean {
  const x = normalize(a), y = normalize(b);
  return x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `) || x.includes(y) || y.includes(x);
}

const LEGAL = new Set(["gmbh", "co", "kg", "ag", "se", "mbh", "und", "ohg", "logistik", "logistics", "werk", "the", "der", "die", "das"]);
function companyTokens(value: string): string[] {
  return normalize(value).split(" ").filter((token) => token.length >= 3 && !LEGAL.has(token));
}

function normalize(value: string): string {
  return value.toLocaleLowerCase("de-DE").replace(/ß/g, "ss").replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
