import { useSyncExternalStore } from 'react'

import { firmName } from './format'

/** A stop whose customer always sends a Termin and that still has none (server: `services/termin-digest.ts`). */
export type MissingTermin = {
  vehicleId: string; vehicleNumber: string; licensePlate: string | null; trailerPlate: string | null
  tourId: string; orderNumber: string; tourStatus: string; customerId: string | null; customerName: string | null
  stopId: string; sequence: number; type: string; company: string | null; city: string | null; address: string
  expectedAt: string | null
}

/** The reminder stays up for an hour after its time: a page opened in the evening does not greet with it. */
export const DIGEST_SHOWN_MS = 60 * 60_000

const PARTS = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** The slot whose reminder is due now: «2026-12-14T16:30» from 16:30 on a weekday in Germany, null at any other time. */
export function dueDigestSlot(slots: readonly string[], now = Date.now()): string | null {
  const parts = Object.fromEntries(PARTS.formatToParts(new Date(now)).map((part) => [part.type, part.value]))
  if (parts.weekday === 'Sat' || parts.weekday === 'Sun') return null
  const minutes = Number(parts.hour) * 60 + Number(parts.minute)
  const minutesOf = (slot: string) => Number(slot.slice(0, 2)) * 60 + Number(slot.slice(3, 5))
  const reached = slots.filter((slot) => minutesOf(slot) <= minutes).sort()
  const slot = reached[reached.length - 1]
  if (!slot || (minutes - minutesOf(slot)) * 60_000 >= DIGEST_SHOWN_MS) return null
  return `${parts.year}-${parts.month}-${parts.day}T${slot}`
}

/** One line per truck, its waiting stops under it. */
export function byTruck(items: MissingTermin[]): Array<{ vehicleId: string; vehicleNumber: string; licensePlate: string | null; stops: MissingTermin[] }> {
  const trucks = new Map<string, { vehicleId: string; vehicleNumber: string; licensePlate: string | null; stops: MissingTermin[] }>()
  for (const item of items) {
    const truck = trucks.get(item.vehicleId) ?? { vehicleId: item.vehicleId, vehicleNumber: item.vehicleNumber, licensePlate: item.licensePlate, stops: [] }
    truck.stops.push(item)
    trucks.set(item.vehicleId, truck)
  }
  return [...trucks.values()]
}

/** «Volkswagen AG Wolfsburg»: the plant the Termin is for. */
export function terminPlace(item: Pick<MissingTermin, 'company' | 'city' | 'address'>) {
  const firm = firmName(item.company)
  const town = (item.city ?? '').replace(/^\d{4,5}\s+/, '').trim()
  if (!firm) return town || item.address
  return town && !firm.toLowerCase().includes(town.toLowerCase()) ? `${firm} ${town}` : firm
}

/**
 * The request for a Termin, ready to send (owner, 14.12.2026): which truck, which Auftrag, for which plant. German, as
 * the dispatchers write to the customer; the mail program adds the signature.
 */
export function draftTerminRequest(item: MissingTermin) {
  const truck = [item.licensePlate, item.trailerPlate ? `Auflieger ${item.trailerPlate}` : null].filter(Boolean).join(', ')
  const work = item.type === 'LOAD' ? 'Beladung' : 'Entladung'
  return {
    subject: `Termin-Anfrage LKW ${item.vehicleNumber} · Auftrag ${item.orderNumber}`,
    body: [
      'Hallo,',
      '',
      `für LKW ${item.vehicleNumber}${truck ? ` (${truck})` : ''} benötigen wir noch einen Termin für die ${work} bei ${terminPlace(item)}.`,
      '',
      `Auftrag: ${item.orderNumber}`,
      `${item.type === 'LOAD' ? 'Ladestelle' : 'Entladestelle'}: ${[firmName(item.company), item.address].filter(Boolean).join(', ')}`,
      '',
      'Bitte teilen Sie uns den Termin mit. Vielen Dank!'
    ].join('\n')
  }
}

type State = { items: MissingTermin[]; slots: readonly string[]; open: boolean }
let state: State = { items: [], slots: [], open: false }
const listeners = new Set<() => void>()
const emit = (next: Partial<State>) => { state = { ...state, ...next }; listeners.forEach((listener) => listener()) }

/** The list is loaded once for the page (`TerminDigest` in the shell); the summary over the map reads the same copy. */
export const terminMissingStore = {
  set: (items: MissingTermin[], slots: readonly string[]) => emit({ items, slots }),
  open: () => emit({ open: true }),
  close: () => emit({ open: false }),
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  get: () => state
}

export function useMissingTermins() {
  return useSyncExternalStore(terminMissingStore.subscribe, terminMissingStore.get)
}
