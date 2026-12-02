/**
 * Every stop address carries its German postcode (owner, 02.12.2026). The postcode lives inside the address text,
 * «Straße Nr, PLZ Ort»; the server reads and writes it the same way (apps/api/src/services/postcodes.ts).
 */

const PREFIX = /\bD\s*[-–]?\s*(?=\d{5}\b)/gi

export function postcodeOf(address?: string | null, city?: string | null): string | null {
  for (const text of [address, city]) {
    const code = (text ?? '').replace(PREFIX, '').match(/\b\d{5}\b/)?.[0]
    if (code) return code
  }
  return null
}

const fold = (value: string) => value.toLocaleLowerCase('de-DE').replace(/ß/g, 'ss').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

function townOf(address: string, city?: string | null): string | null {
  const named = (city ?? '').replace(PREFIX, '').replace(/\b\d{5}\b/g, '').replace(/^[,\s]+|[,.\s]+$/g, '').trim()
  if (named && !/\d/.test(named)) return named
  const parts = address.split(',').map((part) => part.trim()).filter(Boolean)
  const last = parts.at(-1)
  return last && !/\d/.test(last) && parts.length > 1 ? last : null
}

/**
 * The address with this postcode: a printed one is replaced, a missing one goes before the town.
 * «Werkstraße 1, Berlin» + 10115 → «Werkstraße 1, 10115 Berlin»; an empty postcode removes it.
 */
export function addressWithPostcode(address: string, postalCode: string, city?: string | null): string {
  const text = address.trim()
  const current = postcodeOf(text)
  if (current) {
    const replaced = text.replace(PREFIX, '').replace(current, postalCode).replace(/\s{2,}/g, ' ').replace(/,\s*,/g, ',').trim()
    return replaced.replace(/^[,\s]+|[,\s]+$/g, '')
  }
  if (!postalCode) return text
  const town = townOf(text, city)
  const parts = text.split(',').map((part) => part.trim()).filter(Boolean)
  if (town) {
    const at = parts.map(fold).lastIndexOf(fold(town))
    if (at >= 0) { parts[at] = `${postalCode} ${parts[at]}`; return parts.join(', ') }
    return parts.length ? `${parts.join(', ')}, ${postalCode} ${town}` : `${postalCode} ${town}`
  }
  return parts.length ? `${parts.join(', ')}, ${postalCode}` : postalCode
}

/** What the dispatcher reads next to a postcode OPS filled in itself. */
export const POSTCODE_SOURCE_LABEL: Record<string, string> = {
  DOCUMENT: 'по другой строке Auftrag',
  ADDRESS_BOOK: 'в адресной книге',
  RULE: 'в выученном адресе',
  REGISTER: 'в справочнике индексов',
  GEOCODER: 'по карте'
}

/** Stops without a postcode, by their number on the page (1-based). */
export function stopsWithoutPostcode(stops: Array<{ address: string; city?: string | null }>): number[] {
  return stops.flatMap((stop, index) => (postcodeOf(stop.address, stop.city) ? [] : [index + 1]))
}

export function missingPostcodeText(numbers: number[]): string {
  return numbers.length === 1 ? `Нет индекса у точки ${numbers[0]}: впишите 5 цифр.` : `Нет индекса у точек ${numbers.join(', ')}: впишите 5 цифр.`
}
