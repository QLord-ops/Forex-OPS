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
