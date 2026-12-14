import { describe, expect, it } from 'vitest'

import { ticketLines, type Ticket } from '../src/lib/tickets'

const ticket = (extra: Partial<Ticket>): Ticket => ({ id: 't1', kind: 'IMPORT_DOUBT', status: 'OPEN', title: 'Auftrag 71125151: адрес под сомнением (1)', description: null, details: {},
  documentId: 'doc1', vehicleId: null, createdBy: null, createdAt: '2026-12-14T15:00:00.000Z', updatedAt: '2026-12-14T15:00:00.000Z', resolvedAt: null, githubIssueUrl: null, ...extra })

describe('what a ticket says about itself', () => {
  it('names the stops whose address or town stayed red', () => {
    expect(ticketLines(ticket({ details: { findings: [
      { order: '71125151', stop: 2, company: 'Seifert Logistics', field: 'address', reasons: ['NOT_IN_DOCUMENT'] },
      { order: '71125151', stop: 3, company: null, field: 'city', reasons: [] }
    ] } }))).toEqual(['Точка 2 · Seifert Logistics: адрес не подтверждён', 'Точка 3: город не подтверждён'])
  })
  it('an Auftrag that was not read says which file and how often', () => {
    expect(ticketLines(ticket({ kind: 'IMPORT_FAILED', details: { filename: 'a.pdf', attempts: 3 } }))).toEqual(['Файл a.pdf · не прочитан 3 раза'])
    expect(ticketLines(ticket({ details: { noStops: true } }))).toEqual(['В документе не найдено ни одной точки.'])
  })
  it('a dispatcher\'s report shows their own words', () => {
    expect(ticketLines(ticket({ kind: 'MANUAL', description: 'Карта не показывает машину 131' }))).toEqual(['Карта не показывает машину 131'])
  })
})
