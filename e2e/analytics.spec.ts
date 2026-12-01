import { expect, test, type Route } from '@playwright/test'

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

const trailers = {
  from: '2026-11-24', to: '2026-11-30',
  trailers: [
    { trailer: 'GÖ-FX 12', tours: 3, days: 4, firstAt: '2026-11-24T06:00:00.000Z', lastAt: '2026-11-27T12:00:00.000Z',
      vehicles: [{ vehicleId: 'v1', vehicleNumber: '187', tours: 2 }, { vehicleId: 'v2', vehicleNumber: '204', tours: 1 }], orders: ['A-1', 'A-2', 'B-1'],
      currentVehicle: { id: 'v1', vehicleNumber: '187' } }
  ],
  idle: [{ trailer: 'GÖ-FX 7', lastAt: '2026-10-01T12:00:00.000Z', lastVehicleNumber: '187' }],
  other: { total: 2, withoutTrailer: 1, otherTrailer: 1 }
}

test('аналитика: вкладка «Трейлеры» показывает GÖ-FX за период и скачивает Excel', async ({ page }) => {
  const asked: string[] = []
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api/, '')
    if (path === '/auth/session') return json(route, { authenticated: true, role: 'dispatcher', csrfToken: 'e2e' })
    if (path === '/notifications') return json(route, { notifications: [] })
    if (path === '/analytics/trailers') { asked.push(url.search); return json(route, trailers) }
    if (path === '/analytics/trailers.xlsx') return route.fulfill({ status: 200, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: Buffer.from('PK e2e') })
    return json(route, [])
  })
  await page.goto('/analytics?tab=trailers&from=2026-11-24&to=2026-11-30')
  await expect(page.getByRole('tab', { name: 'Трейлеры' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('heading', { name: 'Трейлеры GÖ-FX' })).toBeVisible()
  const row = page.getByRole('row', { name: /GÖ-FX 12/ })
  await expect(row).toContainText('LKW 187')
  await expect(row).toContainText('2 тура')
  expect(asked[0]).toContain('from=2026-11-24')
  await page.getByText('Не ездили за период: 1').click()
  await expect(page.getByRole('row', { name: /GÖ-FX 7/ })).toBeVisible()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Скачать Excel' }).click()
  expect((await download).suggestedFilename()).toBe('Трейлеры 2026-11-24 – 2026-11-30.xlsx')
})

const distance = {
  from: '2026-11-29', to: '2026-11-30', days: ['2026-11-29', '2026-11-30'],
  vehicles: [
    { vehicleId: 'v1', vehicleNumber: '187', licensePlate: 'NOM-FX 187', days: { '2026-11-29': { km: 412.4, source: 'ODOMETER' }, '2026-11-30': { km: 140.4, source: 'TRIPS' } }, totalKm: 552.8, drivingDays: 2, averageKm: 276 },
    { vehicleId: 'v2', vehicleNumber: '204', licensePlate: null, days: { '2026-11-29': null, '2026-11-30': { km: 0, source: 'ODOMETER' } }, totalKm: 0, drivingDays: 0, averageKm: null }
  ],
  totals: { km: 552.8, byDay: { '2026-11-29': 412.4, '2026-11-30': 140.4 } }, todayAsOf: '2026-11-30T14:10:00.000Z'
}

test('аналитика: вкладка «Пробег» показывает км по дням, «≈» по поездкам и итог парка', async ({ page }) => {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api/, '')
    if (path === '/auth/session') return json(route, { authenticated: true, role: 'dispatcher', csrfToken: 'e2e' })
    if (path === '/notifications') return json(route, { notifications: [] })
    if (path === '/analytics/distance') return json(route, distance)
    return json(route, [])
  })
  await page.goto('/analytics?tab=distance&from=2026-11-29&to=2026-11-30')
  await expect(page.getByRole('tab', { name: 'Пробег' })).toHaveAttribute('aria-selected', 'true')
  const row = page.getByRole('row', { name: /LKW 187/ })
  await expect(row).toContainText('412')
  await expect(row).toContainText('≈ 140')
  await expect(row).toContainText('553')
  await expect(page.getByRole('row', { name: /LKW 204/ })).toContainText('–')
  await expect(page.getByRole('row', { name: /Весь парк/ })).toContainText('553')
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

test('аналитика: «Стоянки» прячет паузы 45 мин и сохраняет причину диспетчера', async ({ page }) => {
  let saved: unknown = null
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^\/api/, '')
    if (path === '/auth/session') return json(route, { authenticated: true, role: 'dispatcher', csrfToken: 'e2e' })
    if (path === '/notifications') return json(route, { notifications: [] })
    if (path === '/analytics/stops/s1/reason') { saved = route.request().postDataJSON(); return json(route, { id: 's1', reason: 'FUEL', reasonNote: null, reasonAt: '2026-11-30T12:00:00.000Z' }) }
    if (path === '/analytics/stops') return json(route, stops)
    return json(route, [])
  })
  await page.goto('/analytics?tab=stops&from=2026-11-30&to=2026-11-30')
  const list = page.getByRole('table', { name: 'Стоянки за период' })
  await expect(list.getByRole('row', { name: /неизвестно/ })).toContainText('1 ч 35 мин')
  await expect(list).not.toContainText('Autohof')
  await page.getByLabel('Показать паузы 45 мин, суточный отдых и точки Auftrag').check()
  await expect(list.getByRole('row', { name: /пауза 45 мин/ })).toContainText('Autohof')
  await page.getByLabel('Причина стоянки LKW 187').selectOption('FUEL')
  await expect.poll(() => saved).toEqual({ reason: 'FUEL', note: null })
})
