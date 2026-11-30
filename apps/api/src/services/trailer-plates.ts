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
