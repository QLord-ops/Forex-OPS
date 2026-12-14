import { describe, expect, it } from 'vitest'

import { byTruck, draftTerminRequest, dueDigestSlot, terminPlace, type MissingTermin } from '../src/lib/termin-missing'

const SLOTS = ['16:15', '16:30', '16:45', '17:00']
// Monday 14.12.2026, winter time in Germany.
const at = (time: string, day = '2026-12-14') => new Date(`${day}T${time}:00+01:00`).getTime()
const item = (extra: Partial<MissingTermin> = {}): MissingTermin => ({ vehicleId: 'v131', vehicleNumber: '131', licensePlate: 'GÖ FX 131', trailerPlate: 'GÖ-FX 503',
  tourId: 't1', orderNumber: '71125151', tourStatus: 'ACTIVE', customerId: 'c1', customerName: 'Schnellecke', stopId: 's2', sequence: 2, type: 'UNLOAD',
  company: 'Volkswagen AG', city: '38440 Wolfsburg', address: 'Berliner Ring 2, 38440 Wolfsburg', expectedAt: null, ...extra })

describe('the Termin reminder (owner, 14.12.2026)', () => {
  it('comes up at 16:15, 16:30, 16:45 and 17:00 on weekdays', () => {
    expect(dueDigestSlot(SLOTS, at('16:14'))).toBeNull()
    expect(dueDigestSlot(SLOTS, at('16:15'))).toBe('2026-12-14T16:15')
    expect(dueDigestSlot(SLOTS, at('16:29'))).toBe('2026-12-14T16:15')
    expect(dueDigestSlot(SLOTS, at('16:30'))).toBe('2026-12-14T16:30')
    expect(dueDigestSlot(SLOTS, at('17:40'))).toBe('2026-12-14T17:00')
  })
  it('does not greet a page opened in the evening, and never on the weekend', () => {
    expect(dueDigestSlot(SLOTS, at('18:00'))).toBeNull()
    expect(dueDigestSlot(SLOTS, at('16:30', '2026-12-12'))).toBeNull()
    expect(dueDigestSlot(SLOTS, at('16:30', '2026-12-13'))).toBeNull()
  })
  it('lists the stops under their truck', () => {
    const trucks = byTruck([item(), item({ stopId: 's3', sequence: 3 }), item({ vehicleId: 'v140', vehicleNumber: '140', stopId: 's9' })])
    expect(trucks.map((truck) => [truck.vehicleNumber, truck.stops.length])).toEqual([['131', 2], ['140', 1]])
  })
  it('the letter names the truck, the Auftrag and the plant, in German', () => {
    const draft = draftTerminRequest(item())
    expect(draft.subject).toBe('Termin-Anfrage LKW 131 · Auftrag 71125151')
    expect(draft.body).toContain('für LKW 131 (GÖ FX 131, Auflieger GÖ-FX 503) benötigen wir noch einen Termin für die Entladung bei')
    expect(draft.body).toContain('Wolfsburg')
    expect(draft.body).toContain('Auftrag: 71125151')
    expect(draftTerminRequest(item({ type: 'LOAD', licensePlate: null, trailerPlate: null })).body).toContain('für LKW 131 benötigen wir noch einen Termin für die Beladung')
  })
  it('the plant without the postcode, the town not said twice', () => {
    expect(terminPlace(item({ company: 'Seifert Logistics Ulm', city: '89079 Ulm' }))).toBe('Seifert Logistics Ulm')
    expect(terminPlace(item({ company: null }))).toBe('Wolfsburg')
  })
})
