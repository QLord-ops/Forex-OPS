import { useSyncExternalStore } from 'react'

/** A problem OPS wrote down (server: `services/tickets.ts`). */
export type Ticket = {
  id: string; kind: 'IMPORT_FAILED' | 'IMPORT_DOUBT' | 'MANUAL'; status: 'OPEN' | 'RESOLVED'; title: string; description: string | null
  details: { filename?: string; orderNumber?: string | null; attempts?: number; noStops?: boolean; warnings?: string[]
    findings?: Array<{ order: string | null; stop: number; company: string | null; field: string; reasons: string[] }> }
  documentId: string | null; vehicleId: string | null; createdBy: string | null; createdAt: string; updatedAt: string; resolvedAt: string | null
  githubIssueUrl: string | null
}

export const TICKET_KIND: Record<Ticket['kind'], string> = { IMPORT_FAILED: 'Auftrag не прочитан', IMPORT_DOUBT: 'Адрес под сомнением', MANUAL: 'Сообщение диспетчера' }

/** What the ticket is about in one or two short lines, from what OPS noted. */
export function ticketLines(ticket: Ticket): string[] {
  if (ticket.description) return [ticket.description]
  const { details } = ticket
  if (ticket.kind === 'IMPORT_FAILED') return [`Файл ${details.filename ?? 'без имени'}${details.attempts && details.attempts > 1 ? ` · не прочитан ${details.attempts} раза` : ''}`]
  if (details.noStops) return ['В документе не найдено ни одной точки.']
  return (details.findings ?? []).slice(0, 4).map((item) => `Точка ${item.stop}${item.company ? ` · ${item.company}` : ''}: ${item.field === 'city' ? 'город' : 'адрес'} не подтверждён`)
}

type State = { tickets: Ticket[]; openCount: number; open: boolean }
let state: State = { tickets: [], openCount: 0, open: false }
const listeners = new Set<() => void>()
const emit = (next: Partial<State>) => { state = { ...state, ...next }; listeners.forEach((listener) => listener()) }

/** Loaded once for the page (`Tickets` in the shell); the summary over the map reads the same copy. */
export const ticketStore = {
  set: (tickets: Ticket[], openCount: number) => emit({ tickets, openCount }),
  open: () => emit({ open: true }),
  close: () => emit({ open: false }),
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  get: () => state
}

export function useTickets() {
  return useSyncExternalStore(ticketStore.subscribe, ticketStore.get)
}
