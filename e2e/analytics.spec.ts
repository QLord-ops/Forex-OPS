import { expect, test, type Page, type Route } from '@playwright/test'

import { sideways } from './sideways'

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

/** Signed in as a dispatcher; every other answer comes from `answer` (path → body), the rest is empty. */
async function mock(page: Page, answer: (path: string, url: URL, route: Route) => unknown) {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api/, '')
    if (path === '/auth/session') return json(route, { authenticated: true, role: 'dispatcher', csrfToken: 'e2e' })
    if (path === '/notifications') return json(route, { notifications: [] })
    const body = answer(path, url, route)
    if (body === 'handled') return
    return json(route, body ?? [])
  })
}

const trailers = {
  from: '2026-11-24', to: '2026-11-30',
  trailers: [
    { trailer: 'GÖ-FX 12', tours: 3, days: 4, firstAt: '2026-11-24T06:00:00.000Z', lastAt: '2026-11-27T12:00:00.000Z', km: 1204,
      usedDays: ['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27'],
      vehicles: [{ vehicleId: 'v1', vehicleNumber: '187', tours: 2 }, { vehicleId: 'v2', vehicleNumber: '204', tours: 1 }], orders: ['A-1', 'A-2', 'B-1'],
      currentVehicle: { id: 'v1', vehicleNumber: '187' } }
  ],
  idle: [{ trailer: 'GÖ-FX 7', lastAt: '2026-10-01T12:00:00.000Z', lastVehicleNumber: '187', idleDays: 60 }],
  other: { total: 2, withoutTrailer: 1, otherTrailer: 1 }
}

test('аналитика: «Трейлеры» — календарь загрузки GÖ-FX, км по турам и Excel', async ({ page }) => {
  const asked: string[] = []
  await mock(page, (path, url, route) => {
    if (path === '/analytics/trailers') { asked.push(url.search); return trailers }
    if (path === '/analytics/trailers.xlsx') { void route.fulfill({ status: 200, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: Buffer.from('PK e2e') }); return 'handled' }
    return undefined
  })
  await page.goto('/analytics?tab=trailers&from=2026-11-24&to=2026-11-30')
  await expect(page.getByRole('tab', { name: 'Трейлеры' })).toHaveAttribute('aria-selected', 'true')
  const row = page.getByRole('row', { name: /GÖ-FX 12/ })
  await expect(row).toContainText('LKW 187 · 2 тура')
  await expect(row).toContainText('1 204 км')
  await expect(row.getByRole('img', { name: 'GÖ-FX 12: в туре 4 из 7 дней' })).toBeVisible()
  expect(asked[0]).toContain('from=2026-11-24')
  await expect(page.getByText('последний тур 01.10.2026 с LKW 187')).toBeVisible()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Excel' }).click()
  expect((await download).suggestedFilename()).toBe('Трейлеры 2026-11-24 – 2026-11-30.xlsx')
})

// Owner, 11.12.2026: every other trailer too, each with the exact time it was last used.
const allTrailers = {
  from: '2026-12-08', to: '2026-12-10',
  trailers: [
    { ...trailers.trailers[0], usedDays: ['2026-12-08'], own: true,
      lastUse: { at: '2026-12-10T12:00:00.000Z', active: true, vehicleId: 'v1', vehicleNumber: '187', orderNumber: '20570099', tourId: 't9', place: 'Kassel' } },
    { trailer: 'Z-S3153', own: false, tours: 2, days: 2, firstAt: '2026-12-08T06:00:00.000Z', lastAt: '2026-12-09T15:47:00.000Z', km: 812, usedDays: ['2026-12-08', '2026-12-09'],
      vehicles: [{ vehicleId: 'v3', vehicleNumber: '12', tours: 2 }], orders: ['20570001', '20570040'], currentVehicle: null,
      lastUse: { at: '2026-12-09T15:47:00.000Z', active: false, vehicleId: 'v3', vehicleNumber: '12', orderNumber: '20570040', tourId: 't4', place: 'Espelkamp' } }
  ],
  idle: [{ trailer: 'HM-TR 77', own: false, lastAt: '2026-11-02T12:58:00.000Z', lastVehicleNumber: '12', idleDays: 37,
    lastUse: { at: '2026-11-02T12:58:00.000Z', active: false, vehicleId: 'v3', vehicleNumber: '12', orderNumber: 'OLD-1', tourId: 't1', place: 'Hameln' } }],
  other: { total: 1, withoutTrailer: 1, otherTrailer: 0 }
}

test('аналитика: «Трейлеры» — другие прицепы и точное время последнего использования', async ({ page }) => {
  await mock(page, (path) => path === '/analytics/trailers' ? allTrailers : undefined)
  await page.goto('/analytics?tab=trailers&from=2026-12-08&to=2026-12-10')
  const own = page.getByRole('row', { name: /GÖ-FX 12/ })
  await expect(own).toContainText('сейчас в туре')
  await expect(own).toContainText('LKW 187 · Auftrag 20570099 · Kassel')
  await expect(page.getByRole('row', { name: /Z-S3153/ })).toHaveCount(0)

  await page.getByRole('button', { name: /^Другие/ }).click()
  await expect(page).toHaveURL(/trailers=other/)
  const other = page.getByRole('row', { name: /Z-S3153/ })
  await expect(other).toContainText('09.12.2026 16:47')
  await expect(other).toContainText('LKW 12 · Auftrag 20570040 · Espelkamp')
  await expect(page.getByRole('row', { name: /GÖ-FX 12/ })).toHaveCount(0)
  await expect(page.getByText('02.11.2026 13:58')).toBeVisible()
  await expect(page.getByText('LKW 12 · Auftrag OLD-1 · Hameln')).toBeVisible()

  await page.getByRole('button', { name: /^Все/ }).click()
  await expect(page.getByRole('row', { name: /GÖ-FX 12|Z-S3153/ })).toHaveCount(2)

  await page.setViewportSize({ width: 360, height: 800 })
  await expect(page.getByRole('button', { name: /^Другие/ })).toBeVisible()
  expect(await sideways(page)).toEqual([])
})

const distance = {
  from: '2026-11-29', to: '2026-11-30', days: ['2026-11-29', '2026-11-30'],
  vehicles: [
    { vehicleId: 'v1', vehicleNumber: '187', licensePlate: 'GÖ-FX 187', days: { '2026-11-29': { km: 412.4, source: 'ODOMETER' }, '2026-11-30': { km: 140.4, source: 'TRIPS' } }, totalKm: 552.8, drivingDays: 2, averageKm: 276 },
    { vehicleId: 'v2', vehicleNumber: '204', licensePlate: null, days: { '2026-11-29': null, '2026-11-30': { km: 0, source: 'ODOMETER' } }, totalKm: 0, drivingDays: 0, averageKm: null }
  ],
  totals: { km: 552.8, byDay: { '2026-11-29': 412.4, '2026-11-30': 140.4 } }, todayAsOf: '2026-11-30T14:10:00.000Z'
}

test('аналитика: «Пробег» — км по дням, «≈» по поездкам, и поиск оставляет только найденную машину', async ({ page }) => {
  await mock(page, (path, url) => {
    if (path === '/analytics/distance') return distance
    if (path === '/analytics/search') return { results: url.searchParams.get('q') === '204' ? [{ type: 'vehicle', id: 'v2', label: 'LKW 204', detail: 'свободна', vehicleNumber: '204' }] : [] }
    return undefined
  })
  await page.goto('/analytics?tab=distance&from=2026-11-29&to=2026-11-30')
  await expect(page.getByRole('tab', { name: 'Пробег' })).toHaveAttribute('aria-selected', 'true')
  const row = page.getByRole('row', { name: /LKW 187/ })
  await expect(row).toContainText('412')
  await expect(row).toContainText('≈ 140')
  await expect(row).toContainText('553')
  await expect(page.getByRole('row', { name: /LKW 204/ })).toContainText('–')
  await expect(page.getByRole('row', { name: /Весь парк/ })).toContainText('553')

  await page.getByLabel('Поиск по машине, Auftrag или трейлеру').fill('204')
  await expect(page.getByRole('link', { name: /LKW 204\s*машина · вся статистика/ })).toBeVisible()
  await expect(page.getByRole('row', { name: /LKW 187/ })).toHaveCount(0)
  await expect(page).toHaveURL(/q=204/)
})

const zero = { UNKNOWN: 0, TRAFFIC: 0, BREAK_LONG: 0, WAITING: 0, WORK: 0, BREAK: 0, DAILY_REST: 0, AT_STOP: 0 }
const stopOf = (id: string, kind: string, minutes: number, extra: Record<string, unknown> = {}) => ({
  id, vehicleId: 'v1', vehicleNumber: '187', startAt: '2026-11-30T09:00:00.000Z', endAt: new Date(Date.parse('2026-11-30T09:00:00.000Z') + minutes * 60_000).toISOString(),
  seconds: minutes * 60, open: false, latitude: 51.5, longitude: 9.9, place: 'Industriestraße 4, Kassel', placeKind: null, kind, tourId: null, orderNumber: null,
  tacho: { breakSec: 0, restSec: 0, workSec: 0, waitSec: 0, driveSec: 0 }, reason: null, reasonNote: null, reasonBy: null, reasonAt: null, ...extra
})
const stops = {
  from: '2026-11-30', to: '2026-11-30', truncated: false,
  stops: [stopOf('s1', 'UNKNOWN', 95), stopOf('s2', 'BREAK', 45, { place: 'Autohof Lutterberg, A7', placeKind: 'Autohof', tacho: { breakSec: 2700, restSec: 0, workSec: 0, waitSec: 0, driveSec: 0 } })],
  vehicles: [{ vehicleId: 'v1', vehicleNumber: '187', seconds: { ...zero, UNKNOWN: 5700, BREAK: 2700 }, totalSeconds: 8400, count: 2 }],
  totals: { ...zero, UNKNOWN: 5700, BREAK: 2700 }
}

test('аналитика: «Стоянки» прячет паузы 45 мин и сохраняет причину кнопкой', async ({ page }) => {
  let saved: unknown = null
  await mock(page, (path, _url, route) => {
    if (path === '/analytics/stops/s1/reason') { saved = route.request().postDataJSON(); return { id: 's1', reason: 'FUEL', reasonNote: null, reasonAt: '2026-11-30T12:00:00.000Z' } }
    if (path === '/analytics/stops') return stops
    return undefined
  })
  await page.goto('/analytics?tab=stops&from=2026-11-30&to=2026-11-30')
  const list = page.getByRole('list', { name: 'Стоянки за период' })
  await expect(list.getByRole('listitem').filter({ hasText: 'неизвестно' })).toContainText('1 ч 35 мин')
  await expect(list).not.toContainText('Autohof')
  await expect(page.getByRole('img', { name: /LKW 187: неизвестно 1 ч 35 мин, пауза 45 мин 45 мин/ })).toBeVisible()
  await page.getByLabel('Показать паузы 45 мин, суточный отдых и точки Auftrag').check()
  await expect(list.getByRole('listitem').filter({ hasText: 'пауза 45 мин' })).toContainText('Autohof')
  await page.getByRole('group', { name: 'Причина стоянки LKW 187' }).getByRole('button', { name: 'заправка' }).click()
  await expect.poll(() => saved).toEqual({ reason: 'FUEL', note: null })
})

test('аналитика: поиск — Auftrag, его маршрут с км между точками, переход к машине', async ({ page }) => {
  const tour = {
    id: 't1', orderNumber: '71125151', status: 'ACTIVE', customer: 'Muster Werke', vehicle: { id: 'v1', vehicleNumber: '187' }, trailer: 'GÖ-FX 503',
    startAt: '2026-11-30T03:52:00.000Z', endAt: null, km: 116, kmFinal: false, durationSeconds: 25_380, standingSeconds: 5700, drivingSeconds: 19_680, unexplainedSeconds: 5700, lateMinutes: 10,
    points: [
      { id: 'a', type: 'LOAD', place: 'Lager, Göttingen', appointment: '30.11 05:00', arrivedAt: '2026-11-30T03:52:00.000Z', completedAt: '2026-11-30T04:38:00.000Z', lateMinutes: -8, state: 'DONE',
        leg: { km: 48, plannedKm: 45, stops: [{ kind: 'UNKNOWN', seconds: 5700, place: 'Industriestraße 4, Kassel', reason: null }] } },
      { id: 'b', type: 'UNLOAD', place: 'Werk, Kassel', appointment: '30.11 09:00', arrivedAt: '2026-11-30T08:10:00.000Z', completedAt: null, lateMinutes: 10, state: 'CURRENT', leg: { km: null, plannedKm: 152, stops: [] } },
      { id: 'c', type: 'UNLOAD', place: 'Erfurt', appointment: '30.11 15:00', arrivedAt: null, completedAt: null, lateMinutes: null, state: 'PLANNED', leg: null }
    ]
  }
  const vehicle = {
    from: '2026-11-30', to: '2026-11-30', vehicle: { id: 'v1', vehicleNumber: '187', licensePlate: 'GÖ-FX 187', dispatcher: 'Anna Demo', currentTrailer: 'GÖ-FX 503' },
    km: { days: [{ day: '2026-11-30', km: 116, source: 'ODOMETER' }], totalKm: 116, drivingDays: 1, averageKm: 116 },
    tours: [{ id: 't1', orderNumber: '71125151', status: 'ACTIVE', vehicleId: 'v1', vehicleNumber: '187', route: 'Göttingen → Kassel → Erfurt', trailer: 'GÖ-FX 503', startAt: '2026-11-30T03:52:00.000Z', endAt: null, km: 116, kmFinal: false, lateMinutes: 10 }],
    trailers: ['GÖ-FX 503'], stops: { seconds: { ...zero, UNKNOWN: 5700 }, count: 1, list: [{ id: 's1', startAt: '2026-11-30T05:10:00.000Z', endAt: '2026-11-30T06:45:00.000Z', seconds: 5700, open: false, kind: 'UNKNOWN', place: 'Industriestraße 4, Kassel', reason: null }] }
  }
  await mock(page, (path) => {
    if (path === '/analytics/search') return { results: [{ type: 'tour', id: 't1', label: '71125151', detail: 'LKW 187 · Göttingen → Kassel → Erfurt · в пути', vehicleNumber: '187' }] }
    if (path === '/analytics/tours/t1') return tour
    if (path === '/analytics/vehicles/v1') return vehicle
    return undefined
  })
  await page.goto('/analytics?tab=search&from=2026-11-30&to=2026-11-30')
  await page.getByLabel('Поиск по машине, номеру Auftrag или трейлеру').fill('7112')
  await page.getByRole('button', { name: /Auftrag\s*71125151/ }).click()
  await expect(page.getByRole('heading', { name: /71125151/ })).toBeVisible()
  await expect(page.getByText('116 км').first()).toBeVisible()
  await expect(page.getByText('дальше 48 км')).toBeVisible()
  await expect(page.getByText('дальше ~152 км по плану')).toBeVisible()
  await page.getByRole('button', { name: 'LKW 187 — вся статистика' }).click()
  await expect(page.getByRole('heading', { name: /LKW 187/ })).toBeVisible()
  await expect(page.getByText('Ведёт Anna Demo · сейчас с трейлером GÖ-FX 503')).toBeVisible()
  await expect(page).toHaveURL(/type=vehicle&id=v1/)
})

// Owner, 04.12.2026: on a phone nothing is dragged sideways, also with 90 days on the page.
test.describe('аналитика на телефоне', () => {
  test.use({ viewport: { width: 360, height: 740 } })

  test('вкладки в одну строку, трейлеры карточками, пробег за 90 дней — итоги без дней', async ({ page }) => {
    const days = Array.from({ length: 90 }, (_, index) => new Date(Date.UTC(2026, 8, 2 + index)).toISOString().slice(0, 10))
    const km = Object.fromEntries(days.map((day, index) => [day, { km: 300 + index, source: 'ODOMETER' }]))
    await mock(page, (path) => {
      if (path === '/analytics/trailers') return { ...trailers, from: days[0], to: days[89], trailers: [{ ...trailers.trailers[0], usedDays: days.slice(0, 40), days: 40 }] }
      if (path === '/analytics/distance') return { ...distance, from: days[0], to: days[89], days, vehicles: [{ ...distance.vehicles[0], days: km, totalKm: 31005 }],
        totals: { km: 31005, byDay: Object.fromEntries(days.map((day, index) => [day, 300 + index])) } }
      return undefined
    })
    await page.goto(`/analytics?tab=trailers&from=${days[0]}&to=${days[89]}`)
    await expect(page.getByRole('img', { name: 'GÖ-FX 12: в туре 40 из 90 дней' })).toBeVisible()
    expect(await sideways(page)).toEqual([])
    const tabs = await page.getByRole('tab').evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().top)))
    expect(new Set(tabs).size).toBe(1)

    await page.getByRole('tab', { name: 'Пробег' }).click()
    await expect(page.getByLabel('Машины по дням').getByRole('link', { name: 'LKW 187' })).toBeVisible()
    expect(await sideways(page)).toEqual([])
    await expect(page.getByText('Км по каждому дню — на компьютере или в Excel.')).toBeVisible()
    await expect(page.locator('.analytics-heat .analytics-day').first()).toBeHidden()
    await expect(page.locator('.analytics-heat tbody .analytics-total').first()).toContainText('31 005')
  })
})
