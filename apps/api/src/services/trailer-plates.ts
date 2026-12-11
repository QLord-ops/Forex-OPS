/**
 * Our own trailers carry Göttingen plates "GÖ-FX …" (owner, 30.11.2026: the boss counts only those). The plate in a tour is
 * whatever the Auftrag or the dispatcher wrote: "GÖ-FX 123", "GOE FX123", "gö fx 12", "Trailer GÖ-FX 512 / Kühler".
 * The shared plate helpers drop the "Ö", so the trailer has its own reading.
 */
const GOFX = /(?<![A-Z0-9])G(?:Ö|OE|O)[\s.\-–]*FX[\s.\-–]*(\d{1,4})([EH]?)(?![A-Z0-9])/;

/** The trailer as "GÖ-FX 123" when the text names one of ours; null for any other plate or no plate. */
export function gofxTrailerOf(plate: string | null | undefined): string | null {
  if (!plate) return null;
  const match = GOFX.exec(plate.toLocaleUpperCase('de-DE'));
  if (!match) return null;
  return `GÖ-FX ${Number(match[1])}${match[2] ?? ''}`;
}

export type TrailerId = { key: string; label: string; own: boolean };

/** One spelling for comparing plates: «z-s 3153» and «Z-S3153» are one trailer, «GÖ-FX 12» and «GOE FX12» too. */
export function trailerKey(text: string): string {
  return text.toLocaleUpperCase('de-DE').replace(/Ö/g, 'OE').replace(/Ä/g, 'AE').replace(/Ü/g, 'UE').replace(/ß/g, 'SS').replace(/[^A-Z0-9]/g, '');
}

/** A plate: one to three letters, maybe a second group of letters, then the number («Z-S3153», «M1492», «WOB-AB 123», «PO 12345»). */
const PLATE = /(?<![A-ZÄÖÜ0-9])([A-ZÄÖÜ]{1,3}(?:[\s.\-–]{0,2}[A-ZÄÖÜ]{1,3})?[\s.\-–]*\d{1,5}[A-Z]?)(?![A-ZÄÖÜ0-9])/u;

/**
 * Any trailer written in a tour (owner, 11.12.2026: the boss wants every trailer, not only ours). Text without a number
 * («Plane», «–») names no trailer.
 */
export function trailerOf(text: string | null | undefined): TrailerId | null {
  if (!text?.trim()) return null;
  const own = gofxTrailerOf(text);
  if (own) return { key: trailerKey(own), label: own, own: true };
  const upper = text.toLocaleUpperCase('de-DE');
  const match = PLATE.exec(upper);
  const plate = match?.[1] ?? (/^\s*(\d{3,7})\s*$/.exec(upper)?.[1] ?? null);
  if (!plate) return null;
  const label = plate.replace(/\s+/g, ' ').trim();
  return { key: trailerKey(label), label, own: false };
}

const YARD_PICKUP = /Смена прицепа в Trailer Yard: взять ([^\n]+)/u;

/** The trailer the driver picks up at the Trailer Yard, from the stop's note «Смена прицепа в Trailer Yard: взять M1492». */
export function yardTrailerOf(instructions: string | null | undefined): TrailerId | null {
  const match = instructions ? YARD_PICKUP.exec(instructions) : null;
  return match ? trailerOf(match[1]) : null;
}
