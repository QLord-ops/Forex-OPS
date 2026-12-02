import type { PrismaClient } from '@prisma/client';
import type { AddressRuleRecord } from './address-rules.js';
import { writeAuditLog, type AuditActor } from './audit-log.js';
import type { KnownPlace } from './known-places.js';
import type { PostcodeFinder, PostcodeSource } from './postcode-finder.js';
import { postcodeOf, withPostcode } from './postcodes.js';

export type PostcodeGapKind = 'RULE' | 'PLACE' | 'STOP';
export type PostcodeGap = {
  kind: PostcodeGapKind;
  id: string;
  /** What the admin reads: the rule's label, the address book entry, or the truck, tour and stop. */
  title: string;
  address: string;
  /** The postcode OPS would write, and where it came from; null when it found none or several. */
  proposal: { postalCode: string; source: Exclude<PostcodeSource, 'PRINTED'> } | null;
  candidates: string[];
};
export type PostcodeFill = { kind: PostcodeGapKind; id: string; postalCode: string };

const OPEN_TOURS = ['ACTIVE', 'QUEUED'];
const MAX_GAPS = 300;

/**
 * Addresses saved before every address had to carry its postcode (owner, 02.12.2026): learned places, the fleet's own
 * address book and stops not yet begun. The check proposes the postcode OPS finds; only the admin's «Дополнить» writes
 * it. Begun and finished stops, Webfleet's own addresses and history stay as they are.
 */
export class PostcodeBackfill {
  constructor(
    private readonly db: PrismaClient,
    private readonly finder: PostcodeFinder,
    private readonly rules: () => Promise<AddressRuleRecord[]>,
    private readonly places: () => Promise<KnownPlace[]>,
    private readonly changed: () => void = () => undefined
  ) {}

  async check(): Promise<PostcodeGap[]> {
    const [rules, places] = await Promise.all([this.rules().catch(() => []), this.places().catch(() => [])]);
    const [siteRules, book, stops] = await Promise.all([
      this.db.addressRule.findMany({ where: { kind: 'SITE', postalCode: null }, orderBy: { pattern: 'asc' }, take: MAX_GAPS }),
      this.db.knownAddress.findMany({ where: { active: true, postalCode: null, source: { in: ['OPS', 'GPS_STAY'] } }, orderBy: { name: 'asc' }, take: MAX_GAPS }),
      this.db.stop.findMany({ where: { arrivedAt: null, completedAt: null, tour: { status: { in: OPEN_TOURS } } },
        include: { tour: { select: { orderNumber: true, vehicle: { select: { vehicleNumber: true } } } } }, orderBy: [{ tourId: 'asc' }, { sequence: 'asc' }], take: 2000 })
    ]);
    const asked: Array<{ gap: Omit<PostcodeGap, 'proposal' | 'candidates'>; query: { address: string; city: string | null; company: string | null } }> = [
      ...siteRules.flatMap((rule) => rule.city ? [{ gap: { kind: 'RULE' as const, id: rule.id, title: `Правило «${rule.pattern}»`, address: [rule.street, rule.city].filter(Boolean).join(', ') },
        query: { address: [rule.street, rule.city].filter(Boolean).join(', '), city: rule.city, company: rule.company } }] : []),
      ...book.flatMap((place) => place.city ? [{ gap: { kind: 'PLACE' as const, id: place.id, title: place.name, address: [place.street, place.city].filter(Boolean).join(', ') },
        query: { address: [place.street, place.city].filter(Boolean).join(', '), city: place.city, company: place.name } }] : []),
      ...stops.filter((stop) => !postcodeOf(stop.address, stop.city)).map((stop) => ({
        gap: { kind: 'STOP' as const, id: stop.id, title: `LKW ${stop.tour.vehicle.vehicleNumber} · ${stop.tour.orderNumber} · точка ${stop.sequence}`, address: [stop.company, stop.address].filter(Boolean).join(', ') },
        query: { address: stop.address, city: stop.city, company: stop.company }
      }))
    ].slice(0, MAX_GAPS);
    const gaps: PostcodeGap[] = [];
    for (const { gap, query } of asked) {
      const answer = await this.finder.find(query, { rules, places }).catch(() => null);
      gaps.push({ ...gap,
        proposal: answer?.postalCode && answer.source !== 'PRINTED' ? { postalCode: answer.postalCode, source: answer.source } : null,
        candidates: answer && answer.postalCode === null ? answer.candidates : [] });
    }
    return gaps;
  }

  /** Writes the postcodes the admin accepted or picked. A row that got one meanwhile, or a stop that has begun, is left alone. */
  async fill(items: PostcodeFill[], actor: AuditActor | undefined, now = new Date()): Promise<{ filled: number; skipped: Array<{ id: string; reason: string }> }> {
    const skipped: Array<{ id: string; reason: string }> = [];
    let filled = 0;
    for (const item of items) {
      const reason = await this.fillOne(item, actor, now);
      if (reason) skipped.push({ id: item.id, reason }); else filled += 1;
    }
    if (filled) this.changed();
    return { filled, skipped };
  }

  private async fillOne(item: PostcodeFill, actor: AuditActor | undefined, now: Date): Promise<string | null> {
    const metadata = { kind: item.kind, postalCode: item.postalCode };
    if (item.kind === 'RULE') {
      const rule = await this.db.addressRule.findUnique({ where: { id: item.id } });
      if (!rule) return 'правило удалено';
      if (rule.postalCode) return 'уже с индексом';
      await this.db.$transaction(async (tx) => {
        await tx.addressRule.update({ where: { id: rule.id }, data: { postalCode: item.postalCode } });
        await writeAuditLog(tx, actor, { action: 'POSTCODE_FILLED', entityType: 'AddressRule', entityId: rule.id, metadata, createdAt: now });
      });
      return null;
    }
    if (item.kind === 'PLACE') {
      const place = await this.db.knownAddress.findUnique({ where: { id: item.id } });
      if (!place) return 'адрес удалён';
      if (place.postalCode) return 'уже с индексом';
      await this.db.$transaction(async (tx) => {
        await tx.knownAddress.update({ where: { id: place.id }, data: { postalCode: item.postalCode } });
        await writeAuditLog(tx, actor, { action: 'POSTCODE_FILLED', entityType: 'KnownAddress', entityId: place.id, metadata, createdAt: now });
      });
      return null;
    }
    const stop = await this.db.stop.findUnique({ where: { id: item.id }, include: { tour: { select: { status: true, vehicleId: true } } } });
    if (!stop) return 'точка удалена';
    if (stop.arrivedAt || stop.completedAt || !OPEN_TOURS.includes(stop.tour.status)) return 'точка уже начата или тур завершён';
    if (postcodeOf(stop.address, stop.city)) return 'уже с индексом';
    // Only the text gains its postcode: the point on the map stays where it is (the coordinate check moves points).
    const address = withPostcode(stop.address, item.postalCode, stop.city);
    await this.db.$transaction(async (tx) => {
      await tx.stop.update({ where: { id: stop.id }, data: { address } });
      await writeAuditLog(tx, actor, { action: 'POSTCODE_FILLED', entityType: 'Stop', entityId: stop.id, tourId: stop.tourId, stopId: stop.id, vehicleId: stop.tour.vehicleId,
        metadata: { ...metadata, before: stop.address, after: address }, createdAt: now });
    });
    return null;
  }
}
