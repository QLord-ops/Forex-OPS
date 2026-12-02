import { describe, expect, it } from 'vitest'

import { alertHeading, cardLink, flashOf, markFresh, pickNewAlerts, planAlerts, titleWithCount, withoutVehicle } from '../src/lib/alerts'
import { currentStopOf, followingTours, tourCancellable } from '../src/lib/tours'
import type { Tour } from '../src/types/domain'

const note = (id: string) => ({ id, vehicleId: 'veh-1', type: 'AUTO_ARRIVAL', message: id, createdAt: '2026-11-03T12:00:00Z' })

describe('alerts', () => {
  it('turns the backlog of a new tab into one summary and rings only for new ones later', () => {
    const first = pickNewAlerts([note('a'), note('b')], null)
    expect(first).toEqual({ fresh: [], summary: 2, seen: ['a', 'b'] })
    const next = pickNewAlerts([note('a'), note('b'), note('c')], first.seen)
    expect(next.fresh.map((item) => item.id)).toEqual(['c'])
    expect(next.summary).toBe(0)
    expect(pickNewAlerts([note('a')], next.seen).fresh).toEqual([])
  })

  it('rings a new notification even when an older open decision of the same truck leads its card, once per truck', () => {
    const working = new Date('2026-11-26T11:00:00Z')
    const hours = { days: [1, 2, 3, 4, 5, 6], start: '06:00', end: '18:00' }
    const decision = { ...note('dwell'), type: 'LONG_DWELL', priority: 'ACTION' as const, leadId: 'dwell' }
    const fresh = { ...note('auto'), type: 'AUTO_STOP_EVENT', priority: 'INFO' as const, leadId: 'dwell', createdAt: '2026-11-26T10:59:00Z' }
    const route = { ...note('route'), type: 'ROUTE_DEVIATION', priority: 'INFO' as const, leadId: 'dwell', createdAt: '2026-11-26T10:58:00Z' }
    const other = { ...note('other'), vehicleId: 'veh-2', priority: 'INFO' as const }
    const plan = planAlerts([decision, fresh, route, other], ['dwell'], [], working, hours)
    expect(plan.ring.map((item) => item.id)).toEqual(['auto', 'other'])
    expect(plan.seen).toEqual(['dwell', 'auto', 'route', 'other'])
    expect(flashOf(plan.ring)?.id).toBe('auto')
    expect(flashOf([decision])).toBeNull()
    expect(planAlerts([decision, fresh], plan.seen, [], working, hours).ring).toEqual([])
  })

  it('shows the count in the tab title and links to the truck card', () => {
    expect(titleWithCount(0)).toBe('OPS FOREX')
    expect(titleWithCount(3)).toBe('(3) OPS FOREX')
    expect(titleWithCount(140)).toBe('(99+) OPS FOREX')
    expect(cardLink('veh 1')).toBe('/?vehicleId=veh%201&card=veh%201')
    expect(alertHeading('TRAFFIC_DELAY')).toBe('Пробка на маршруте')
    expect(alertHeading('DRIVER_STOP_EVENT')).toBe('Отметка водителя')
    expect(alertHeading('DRIVER_PROBLEM')).toBe('Проблема на точке')
  })
})

describe('tours', () => {
  const stop = (id: string, sequence: number, extra = {}) => ({ id, tourId: 't', sequence, type: 'LOAD', address: id, latitude: 0, longitude: 0, ...extra }) as NonNullable<Tour['stops']>[number]
  const tour = (status: Tour['status'], stops: NonNullable<Tour['stops']>, events: unknown[] = []) => ({ id: status, vehicleId: 'v', orderNumber: '1', status, stops, events }) as Tour

  it('allows removing a tour only before the first arrival or BELADEN', () => {
    expect(tourCancellable(tour('QUEUED', [stop('a', 1)]))).toBe(true)
    expect(tourCancellable(tour('ACTIVE', [stop('a', 1)]))).toBe(true)
    expect(tourCancellable(tour('ACTIVE', [stop('a', 1, { arrivedAt: '2026-11-03T12:39:00Z' })]))).toBe(false)
    expect(tourCancellable(tour('QUEUED', [stop('a', 1)], [{}]))).toBe(false)
    expect(tourCancellable(tour('COMPLETED', [stop('a', 1)]))).toBe(false)
  })

  it('finds the stop the truck is at even after arrival, and the tours waiting after the current one', () => {
    const current = tour('ACTIVE', [stop('b', 2), stop('a', 1, { arrivedAt: '2026-11-03T12:39:00Z' })])
    expect(currentStopOf(current)?.id).toBe('a')
    expect(followingTours([current, tour('QUEUED', []), tour('CANCELLED', [])], 'ACTIVE').map((item) => item.status)).toEqual(['QUEUED'])
  })
})

describe('termin label', () => {
  const stop = (extra = {}) => ({ id: 's', tourId: 't', sequence: 1, type: 'UNLOAD', address: 'x', latitude: 0, longitude: 0, ...extra }) as NonNullable<Tour['stops']>[number]
  it('shows the slot of the next open stop, exact or window, in Berlin time', async () => {
    const { terminOf } = await import('../src/lib/tours')
    expect(terminOf({ stops: [stop({ appointmentAt: '2026-11-04T10:00:00Z' })] })?.label).toBe('Termin 04.11 11:00')
    expect(terminOf({ stops: [stop({ appointmentWindowStartAt: '2026-11-04T08:00:00Z', appointmentWindowEndAt: '2026-11-04T08:30:00Z' })] })?.label).toBe('Termin 04.11 09:00–09:30')
    expect(terminOf({ stops: [stop({ appointmentAt: '2026-11-04T10:00:00Z', completedAt: '2026-11-04T10:30:00Z' }), stop({ id: 's2', sequence: 2 })] })).toBeNull()
    expect(terminOf(null)).toBeNull()
  })
})

describe('the line over the map', () => {
  it('drops the truck from the title: it stands in the badge', () => {
    // «B WY 8242» is one number with its spaces (02.12.2026): the badge showed «B» and the line «WY 8242: стоянка…».
    expect(withoutVehicle('Грузовик B WY 8242: стоянка в München превысила 60 минут.', 'B WY 8242')).toBe('Стоянка в München превысила 60 минут.')
    expect(withoutVehicle('Webfleet: LKW 997 прибыла на загрузку', '997')).toBe('Webfleet: LKW 997 прибыла на загрузку')
    expect(withoutVehicle('LKW 231 прибыла на выгрузку', 'GÖ-FX 231')).toBe('Прибыла на выгрузку')
    expect(withoutVehicle('LKW 231 прибыла на выгрузку')).toBe('Прибыла на выгрузку')
    expect(withoutVehicle('Грузовик GÖFX322: задержка из-за трафика 67 мин')).toBe('Задержка из-за трафика 67 мин')
    expect(withoutVehicle('LKW 231: точка перенесена на ворота завода')).toBe('Точка перенесена на ворота завода')
    expect(withoutVehicle('Машина прибыла на загрузку')).toBe('Машина прибыла на загрузку')
    expect(withoutVehicle('Termin на проверку')).toBe('Termin на проверку')
  })
})

describe('what just rang stands first for 30 s', () => {
  it('counts each notification from its own ring and drops the ones whose time ran out', () => {
    const one = markFresh({}, [note('a')], 1_000)
    expect(one).toEqual({ a: 31_000 })
    const two = markFresh(one, [note('b')], 20_000)
    expect(two).toEqual({ a: 31_000, b: 50_000 })
    expect(markFresh(two, [], 31_000)).toEqual({ b: 50_000 })
    expect(markFresh(two, [], 50_000)).toEqual({})
  })
})
