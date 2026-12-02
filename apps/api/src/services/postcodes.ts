/**
 * Every stop address carries a German postcode (owner, 02.12.2026): one reading of it for the whole server, and one way
 * of writing it into the address, «Straße Nr, PLZ Ort».
 */

const PREFIX = /\bD\s*[-–]?\s*(?=\d{5}\b)/gi;

/** The postcode printed in the address or in its city field: «38239», «D-38239», «D 38239 Salzgitter». */
export function postcodeOf(address?: string | null, city?: string | null): string | null {
  for (const text of [address, city]) {
    const code = (text ?? '').replace(PREFIX, '').match(/\b\d{5}\b/)?.[0];
    if (code) return code;
  }
  return null;
}

function fold(value: string): string {
  return value.toLocaleLowerCase('de-DE').replace(/ß/g, 'ss').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** «Frankfurt» is «Frankfurt am Main», «Halle» is «Halle (Saale)»; «Halle» is not «Hallenberg». */
export function sameTownName(left: string | null | undefined, right: string | null | undefined): boolean {
  const a = fold(left ?? ''), b = fold(right ?? '');
  return Boolean(a && b) && (a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `));
}

/** The town of a stop without its postcode: the city field, else the part after the postcode, else the last part without digits. */
export function townOf(address?: string | null, city?: string | null): string | null {
  const clean = (value: string) => value.replace(PREFIX, '').replace(/\b\d{5}\b/g, '').replace(/^[,\s]+|[,.\s]+$/g, '').trim();
  const named = clean(city ?? '');
  if (named && !/\d/.test(named)) return named;
  const text = (address ?? '').replace(PREFIX, '');
  const code = text.match(/\b\d{5}\b/)?.[0];
  if (code) {
    const after = clean(text.slice(text.indexOf(code) + 5).split(',')[0] ?? '');
    if (after && !/\d/.test(after)) return after;
  }
  const parts = text.split(',').map((part) => part.trim()).filter(Boolean);
  const last = parts.at(-1);
  if (last && !/\d/.test(last) && (parts.length > 1 || !/\s\d/.test(text))) return last;
  return null;
}

type CityField = string | null | undefined | { postalCode?: string | null; name?: string | null };
const cityText = (city: CityField) => typeof city === 'object' && city ? [city.postalCode, city.name].filter(Boolean).join(' ') : city ?? null;

/** Stops (by number, 1-based) that are new, or whose place changed against the saved ones, and print no postcode. */
export function stopsMissingPostcode(stops: Array<{ id?: string | null; address: string; city?: CityField }>, saved: Array<{ id: string; address: string; city: string | null }> = []): number[] {
  return stops.flatMap((stop, index) => {
    const city = cityText(stop.city);
    const before = stop.id ? saved.find((item) => item.id === stop.id) : undefined;
    const unchanged = before && before.address.trim() === stop.address.trim() && (before.city ?? '').trim() === (city ?? '').trim();
    return unchanged || postcodeOf(stop.address, city) ? [] : [index + 1];
  });
}

export function missingPostcodesText(numbers: number[]): string {
  return numbers.length === 1 ? `Точка ${numbers[0]}: в адресе нет индекса (5 цифр).` : `Точки ${numbers.join(', ')}: в адресе нет индекса (5 цифр).`;
}

/** A new stop, or one whose place changed, is saved only with its postcode (owner, 02.12.2026); old untouched ones may wait. */
export function requirePostcodes(stops: Parameters<typeof stopsMissingPostcode>[0], saved: Parameters<typeof stopsMissingPostcode>[1] = []): void {
  const missing = stopsMissingPostcode(stops, saved);
  if (missing.length) throw Object.assign(new Error(missingPostcodesText(missing)), { statusCode: 400 });
}

/** The dispatcher's reading of a postcode OPS could not settle. */
export function postcodeMissingText(answer: { reason: 'NO_TOWN' | 'NOT_FOUND' | 'AMBIGUOUS' | 'UNAVAILABLE'; candidates: string[] }, label: string): string {
  if (answer.reason === 'NO_TOWN') return `У точки «${label}» нет ни индекса, ни города — впишите адрес с индексом.`;
  if (answer.reason === 'AMBIGUOUS') return `Индекс для «${label}» не напечатан, а подходят несколько: ${answer.candidates.join(', ')}. Выберите или впишите индекс.`;
  if (answer.reason === 'UNAVAILABLE') return `Индекс для «${label}» не напечатан, а справочник индексов сейчас не отвечает — впишите индекс.`;
  return `Индекс для «${label}» не напечатан и не найден — впишите индекс.`;
}

/**
 * The address with the postcode written before its town: «Lange Str. 5, Petershagen» → «Lange Str. 5, 32469 Petershagen»,
 * «Salzgitter» → «38239 Salzgitter», «Werk Kassel, Tor 3» of Kassel → «Werk Kassel, Tor 3, 34117 Kassel». An address
 * that already prints a postcode is left as it is.
 */
export function withPostcode(address: string, postalCode: string, city?: string | null): string {
  const text = address.trim();
  if (postcodeOf(text)) return text;
  const town = townOf(text, city);
  const parts = text.split(',').map((part) => part.trim()).filter(Boolean);
  if (town) {
    const at = parts.map(fold).lastIndexOf(fold(town));
    if (at >= 0) {
      parts[at] = `${postalCode} ${parts[at]}`;
      return parts.join(', ');
    }
    return parts.length ? `${parts.join(', ')}, ${postalCode} ${town}` : `${postalCode} ${town}`;
  }
  return parts.length ? `${parts.join(', ')}, ${postalCode}` : postalCode;
}

// Legal forms that end a company name written before the street: «… GmbH Büttenstraße 4», «… AG Max-Planck-Straße 1».
const LEGAL_FORM = /^(?:gmbh|ag|se|kg|kgaa|mbh|ug|ohg|gbr|ek|co|ltd|bv|sa|sro)$/u;

/**
 * «Schnellecke Transportlogistik GmbH Büttenstraße 4 D 08058 Zwickau» → «Büttenstraße 4 D 08058 Zwickau»: the company
 * written before the street belongs in the company field, not in the address. An address without one stays as it is.
 */
export function withoutCompany(address: string, company?: string | null): string {
  const text = address.trim();
  const segments = text.split(',').map((part) => part.trim());
  const first = segments[0] ?? '';
  const legalAt = (words: string[]) => words.reduce((at, word, index) => (LEGAL_FORM.test(fold(word).replace(/\s+/g, '')) ? index : at), -1);
  // «Schnellecke GmbH, Büttenstraße 4, …»: the first part is the company alone.
  if (segments.length > 1 && !/\d/.test(first) && (legalAt(first.split(/\s+/)) >= 0 || (company && fold(first) === fold(company)))) return segments.slice(1).join(', ');
  const words = first.split(/\s+/);
  const named = company ? fold(company).split(' ').filter(Boolean) : [];
  let cut = named.length && words.length > named.length && named.every((word, index) => fold(words[index] ?? '') === word) ? named.length : -1;
  if (cut < 0) { const at = legalAt(words); cut = at >= 0 ? at + 1 : -1; }
  if (cut <= 0 || !/\d/.test(words.slice(cut).join(' '))) return text;
  return [words.slice(cut).join(' '), ...segments.slice(1)].join(', ');
}

/** «Firma GmbH Büttenstraße 4 D 08058 Zwickau» → «Büttenstraße 4»: the street with its house number, nothing around it. */
export function streetPartOf(address: string, company?: string | null): string {
  const text = withoutCompany(address, company).replace(PREFIX, '');
  const code = /\b\d{5}\b/.exec(text);
  const head = (code ? text.slice(0, code.index) : text).split(',').map((part) => part.trim()).filter(Boolean);
  return (head.find((part) => /\d/.test(part)) ?? head[0] ?? '').trim();
}

/**
 * What a confirmed place teaches: its street, postcode and the town printed after the postcode. Nothing when the street
 * has no house number, or the stop's town field names another town than the address (owner, 02.12.2026: «MAN München
 * Avis» was learned with the town «Avis» and a Dachau street, and gave München the Dachau address).
 */
export function placeLesson(address: string, company?: string | null, city?: string | null): { street: string; postalCode: string; city: string | null } | null {
  const postalCode = postcodeOf(address, city);
  const street = streetPartOf(address, company);
  if (!postalCode || !street || !/\d/.test(street) || street.includes(postalCode)) return null;
  const printed = postcodeOf(address) ? townOf(address) : null;
  const named = city?.trim() ? townOf(null, city) : null;
  if (printed && named && !sameTownName(printed, named)) return null;
  return { street, postalCode, city: printed ?? named };
}

/**
 * «Büttenstraße 4» and «08058 Zwickau» → «Büttenstraße 4, 08058 Zwickau». An address that already prints its postcode
 * keeps it as it is, one that names the town gets only the postcode: the town is never written twice.
 */
export function placeAddress(address: string, town: string | null | undefined): string {
  const text = address.trim();
  const place = (town ?? '').trim();
  if (!place) return text;
  if (!text) return place;
  if (postcodeOf(text)) return text;
  const name = townOf(null, place);
  if (name && ` ${fold(text)} `.includes(` ${fold(name)} `)) {
    const code = postcodeOf(null, place);
    return code ? withPostcode(text, code, name) : text;
  }
  return `${text}, ${place}`;
}
