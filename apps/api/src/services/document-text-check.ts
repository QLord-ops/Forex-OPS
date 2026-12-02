import { addressParts as printedParts } from './address-check.js';
import type { PdfText } from './pdf-text.js';

/**
 * The model reads an Auftrag; this checks it did not invent the address (owner, 15.11.2026: addresses must be right
 * after reading). For a PDF with a text layer every part of a stop's address — postcode, street, house number, town — must
 * be printed in the document, and the postcode near its street: a postcode of the stop next to it is printed too, just
 * not for this one (owner, 02.12.2026). What is not there was made up or taken from elsewhere, and the dispatcher must
 * look. Stops whose address came from a learned rule, a placeholder or another stop's note are not the model's reading.
 */
export const NOT_IN_DOCUMENT = 'ADDRESS_NOT_IN_DOCUMENT';

type Stop = { address?: string | null; city?: string | null; provenance?: string; ruleApplied?: boolean };
type Warning = { code: string; message: string; stopIndex?: number; field?: string };
type Draft = { stops: Stop[]; warnings: Warning[] };
type DocumentText = { folded: string; raw: string; lines: string[] };

/** A postcode belongs to the street printed this many lines above or below it at most (a block, a table row). */
const NEAR_LINES = 4;

const fold = (value: string) => value.toLowerCase()
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .normalize('NFKD').replace(/\p{M}/gu, '')
  .replace(/strasse/g, 'str')
  .replace(/[^a-z0-9]+/g, '');

const printsCode = (text: string, code: string) => new RegExp(`(^|\\D)${code}(\\D|$)`).test(text);

/** The street of the address: the part with a house number, named like a street when there are several. */
function streetOf(address: string): { name: string; number: string | null } | null {
  const parts = printedParts(address);
  if (parts.street) return { name: parts.street.replace(/[\s,.-]+$/, ''), number: parts.houseNumber ?? null };
  const head = address.split(',')[0].trim();
  if (/\b\d{5}\b/.test(head)) return null;
  return { name: head.replace(/[\s,.-]+$/, ''), number: null };
}

/** The parts of an address the document must print, with the text to show when one is missing. */
export function addressParts(address: string, city?: string | null): Array<{ label: string; found: (text: DocumentText) => boolean }> {
  const parts: Array<{ label: string; found: (text: DocumentText) => boolean }> = [];
  const postcodes = address.replace(/\bD\s*[-–]?\s*(?=\d{5}\b)/gi, '').match(/\b\d{5}\b/g) ?? [];
  const street = streetOf(address);
  const streetKey = street ? fold(street.name) : '';
  // A street only when the model put one first; a bare town ("Bremen", an Abteilung found by its town) has none to look for.
  const checksStreet = Boolean(street) && streetKey.length >= 4 && Boolean(street!.number || postcodes.length);
  const streetLines = (text: DocumentText) => text.lines.flatMap((line, index) => (fold(line).includes(streetKey) ? [index] : []));

  for (const code of postcodes) {
    parts.push({ label: code, found: (text) => printsCode(text.raw, code) });
    if (!checksStreet) continue;
    parts.push({ label: `${code} рядом с ${street!.name}`, found: (text) => {
      const near = streetLines(text);
      // The street itself is missing: that is its own finding, the postcode is not judged against it.
      if (!near.length || !printsCode(text.raw, code)) return true;
      return near.some((at) => text.lines.slice(Math.max(0, at - NEAR_LINES), at + NEAR_LINES + 1).some((line) => printsCode(line, code)));
    } });
  }
  if (checksStreet) {
    parts.push({ label: street!.name, found: (text) => text.folded.includes(streetKey) });
    if (street!.number) {
      const number = fold(street!.number);
      parts.push({ label: `${street!.name} ${street!.number}`, found: (text) => {
        if (text.folded.includes(streetKey + number)) return true;
        // Tables put the number in its own column: it must follow the street closely.
        let at = text.folded.indexOf(streetKey);
        while (at >= 0) {
          if (text.folded.slice(at + streetKey.length, at + streetKey.length + 40).includes(number)) return true;
          at = text.folded.indexOf(streetKey, at + 1);
        }
        return false;
      } });
    }
  }
  const postcode = postcodes[0];
  const cleaned = address.replace(/\bD\s*[-–]?\s*(?=\d{5}\b)/gi, '');
  const town = postcode ? cleaned.slice(cleaned.indexOf(postcode) + 5).split(',')[0].trim() : '';
  const towns = [town, (city ?? '').replace(/\b\d{5}\b/g, '').trim()].filter(Boolean);
  const seen = new Set<string>();
  for (const name of towns) {
    const firstWord = fold(name.split(/[\s/(]/)[0] ?? '');
    if (firstWord.length < 3 || seen.has(firstWord)) continue;
    seen.add(firstWord);
    parts.push({ label: name, found: (text) => text.folded.includes(firstWord) });
  }
  return parts;
}

/** Adds a warning on the address of every stop whose address is not printed in the document. */
export function checkAddressesAgainstText<T extends { drafts: Draft[] }>(preview: T, text: PdfText): T {
  const raw = text.pages.join('\n');
  const document: DocumentText = { raw, folded: fold(raw), lines: raw.split('\n') };
  return { ...preview, drafts: preview.drafts.map((draft) => {
    const warnings = [...draft.warnings];
    draft.stops.forEach((stop, index) => {
      if (!stop.address || stop.ruleApplied || stop.provenance === 'PLACEHOLDER' || stop.provenance === 'OTHER_STOP_NOTE') return;
      if (warnings.some((warning) => warning.code === NOT_IN_DOCUMENT && warning.stopIndex === index)) return;
      const missing = addressParts(stop.address, stop.city).filter((part) => !part.found(document)).map((part) => part.label);
      if (!missing.length) return;
      warnings.push({ code: NOT_IN_DOCUMENT, stopIndex: index, field: 'address',
        message: `Точка ${index + 1}: в тексте Auftrag нет «${missing.join('», «')}» — адрес мог быть додуман или взят у другой точки. Проверьте по документу.` });
    });
    return { ...draft, warnings };
  }) };
}
