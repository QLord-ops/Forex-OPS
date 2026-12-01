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
