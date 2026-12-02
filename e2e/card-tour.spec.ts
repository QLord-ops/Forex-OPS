import { expect, test, type Route } from '@playwright/test'

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

const vehicle = { id: 'veh-997', vehicleNumber: '997', licensePlate: 'GÖ-FX997', maxSpeedKmh: 85 }
const stop = (id: string, tourId: string, sequence: number, type: 'LOAD' | 'UNLOAD', city: string, extra: Record<string, unknown> = {}) => ({
  id, tourId, sequence, type, address: `Werk ${city}`, city, postalCode: null, countryCode: 'DE', latitude: 50.7, longitude: 12.5,
  arrivedAt: null, completedAt: null, appointmentAt: null, ...extra
})
const current = { id: 'tour-a', vehicleId: vehicle.id, orderNumber: '20565269', status: 'ACTIVE', planVersion: 3,
  stops: [stop('s1', 'tour-a', 1, 'LOAD', 'Zwickau', { arrivedAt: '2026-11-03T12:39:00Z' }), stop('s2', 'tour-a', 2, 'UNLOAD', 'Bocholt')], legs: [] }
const queued = (id: string, order: string, from: string, to: string) => ({ id, vehicleId: vehicle.id, orderNumber: order, status: 'QUEUED', planVersion: 1, previousTourId: 'tour-a',
  plannedStartAt: '2026-11-04T06:00:00Z', stops: [stop(`${id}-1`, id, 1, 'LOAD', from), stop(`${id}-2`, id, 2, 'UNLOAD', to)], legs: [], events: [] })

test('вкладка «Тур»: следующая точка, следующие туры и удаление не начатого тура', async ({ page }) => {
  let tours = [current, queued('tour-b', '20570001', 'Bocholt', 'Kassel'), queued('tour-c', '20570002', 'Kassel', 'Bovenden')]
  let cancelled: unknown = null
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, '')
    if (path === '/auth/session') return json(route, { authenticated: true, role: 'dispatcher', csrfToken: 'e2e' })
    if (path === '/notifications') return json(route, { notifications: [] })
    if (path === '/dashboard') return json(route, { vehicles: [{ vehicle, tour: current, statusText: 'WAITING', operationVersion: 1,
      currentAction: { type: 'MARK_LOADED', label: 'BELADEN', stopId: 's1' }, mapPosition: { coordinate: [12.5, 50.7], source: 'WEBFLEET', stale: false } }] })
    if (path === '/vehicles/veh-997/tours') return json(route, tours)
    if (path === '/tours/tour-b' && route.request().method() === 'PATCH') {
      cancelled = route.request().postDataJSON()
      tours = tours.filter((tour) => tour.id !== 'tour-b')
      return json(route, { ...tours[0], status: 'CANCELLED' })
    }
    if (path.endsWith('/card')) return json(route, { vehicleId: vehicle.id, vehicleNumber: '997', licensePlate: null, currentTrailerPlate: null, generatedAt: new Date().toISOString(),
      webfleet: null, current: null, coupling: null, driver: null, events: null, trips: null, maintenance: null })
    if (path.endsWith('/current-position')) return json(route, { status: 'WAITING', coordinate: [12.5, 50.7] })
    return json(route, [])
  })
  await page.route('https://tile.openstreetmap.org/**', (route) => route.abort())
  page.on('dialog', (dialog) => void dialog.accept())
  await page.goto('/')
  await page.evaluate(() => window.localStorage.setItem('ops-truck-card-tab', 'tour'))

  // BELADEN is fully visible and does not run under the pin.
  const row = page.locator('.vehicle-card').filter({ hasText: 'LKW 997' })
  const action = row.getByRole('button', { name: 'BELADEN' })
  const pin = row.locator('.vehicle-card-actions .icon-button').last()
  const [a, b] = [await action.boundingBox(), await pin.boundingBox()]
  expect(a && b && a.x + a.width <= b.x + 0.5).toBe(true)

  await row.locator('.vehicle-row-main').click()
  const card = page.getByRole('dialog')
  await expect(card.getByRole('tab', { name: 'Тур' })).toHaveAttribute('aria-selected', 'true')
  await expect(card).toContainText('Следующая точкаЗагрузка · ')
  await expect(card).toContainText('Тур начат — удалить нельзя')
  await expect(card).toContainText('прибыл')
  const next = card.getByRole('region', { name: /Следующие туры/ })
  await expect(next).toContainText('20570001')
  await expect(next).toContainText('20570002')

  const toggle = next.locator('.truck-card-tour-toggle', { hasText: '20570001' })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(next).not.toContainText('Загрузка · ')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(next.locator('.truck-card-tour-details')).toContainText('Загрузка · Bocholt')
  await expect(next.locator('.truck-card-tour-details')).toContainText('Выгрузка · Kassel')
  await expect(next.locator('.truck-card-tour-details')).toContainText('впереди · без срока')
  await page.screenshot({ path: 'test-results/queued-tour-open.png', clip: { x: 0, y: 0, width: 1280, height: 900 } })
  await toggle.click()
  await expect(next.locator('.truck-card-tour-details')).toHaveCount(0)

  await next.getByRole('button', { name: 'Удалить тур 20570001' }).click()
  await expect.poll(() => cancelled).toEqual({ status: 'CANCELLED', version: 1 })
  await expect(next).not.toContainText('20570001')
  await expect(next).toContainText('20570002')
})

test('уведомление в фоне: окно Windows, звук и счётчик во вкладке', async ({ page }) => {
  await page.addInitScript(() => {
    const shown: Array<{ title: string; body?: string; tag?: string }> = []
    class FakeNotification {
      static permission = 'granted'
      static requestPermission = async () => 'granted'
      onclick: (() => void) | null = null
      constructor(title: string, options: { body?: string; tag?: string } = {}) { shown.push({ title, body: options.body, tag: options.tag }) }
      close() { /* nothing to close in the test */ }
    }
    Object.assign(window, { Notification: FakeNotification, shownNotifications: shown })
    Object.defineProperty(document, 'hasFocus', { value: () => false })
    // Working day around the clock: outside it only urgent alerts ring, and the test must not depend on the hour it runs.
    localStorage.setItem('ops-work-hours', JSON.stringify({ days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '23:59' }))
  })
  let notifications: Array<Record<string, unknown>> = []
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, '')
    if (path === '/auth/session') return json(route, { authenticated: true, role: 'dispatcher', csrfToken: 'e2e' })
    if (path === '/notifications') return json(route, { notifications })
    if (path === '/dashboard') return json(route, { vehicles: [] })
    return json(route, [])
  })
  await page.route('https://tile.openstreetmap.org/**', (route) => route.abort())
  // The first answer marks what is already known; only later notifications alert.
  const firstPoll = page.waitForResponse((response) => response.url().endsWith('/api/notifications'))
  await page.goto('/vehicles')
  await firstPoll
  await expect(page).toHaveTitle('OPS FOREX')

  notifications = [{ id: 'n1', vehicleId: vehicle.id, stopId: 's1', type: 'AUTO_ARRIVAL', message: 'Webfleet: LKW 997 прибыла на загрузку, Zwickau', createdAt: new Date().toISOString() }]
  // Showing the tab again refreshes at once instead of waiting for the 30 s poll.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page).toHaveTitle('(1) OPS FOREX')
  const shown = await page.evaluate(() => (window as unknown as { shownNotifications: Array<{ title: string; body?: string; tag?: string }> }).shownNotifications)
  expect(shown).toEqual([{ title: 'Прибытие по GPS', body: 'Webfleet: LKW 997 прибыла на загрузку, Zwickau', tag: 'n1' }])
  // The line comes up in the top right corner (owner, 26.11), not at the bottom over the map panel.
  const toast = page.locator('.operations-toast')
  await expect(toast).toContainText('прибыла на загрузку')
  const box = (await toast.boundingBox())!
  const viewport = page.viewportSize()!
  expect(box.y).toBeLessThan(40)
  expect(viewport.width - (box.x + box.width)).toBeLessThan(40)
})

test('на главной новое уведомление встаёт первой строкой в «Требует решения», а не отдельным окном поверх неё (02.12)', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(() => {
    Object.assign(window, { Notification: class { static permission = 'granted'; static requestPermission = async () => 'granted'; close() { /* nothing to close */ } } })
    localStorage.setItem('ops-work-hours', JSON.stringify({ days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '23:59' }))
  })
  const dwell = { id: 'n0', vehicleId: 'veh-wy', vehicleNumber: 'B WY 8242', stopId: null, type: 'LONG_DWELL', priority: 'RISK', message: 'Грузовик B WY 8242: стоянка в München превысила 60 минут.', createdAt: new Date().toISOString() }
  let notifications: Array<Record<string, unknown>> = [dwell]
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, '')
    if (path === '/auth/session') return json(route, { authenticated: true, role: 'dispatcher', csrfToken: 'e2e' })
    if (path === '/notifications') return json(route, { notifications })
    if (path === '/dashboard') return json(route, { vehicles: [] })
    return json(route, [])
  })
  await page.route('https://tile.openstreetmap.org/**', (route) => route.abort())
  const firstPoll = page.waitForResponse((response) => response.url().endsWith('/api/notifications'))
  await page.goto('/')
  await firstPoll
  const bar = page.locator('.map-action-bar')
  await expect(bar).toBeVisible()
  const panel = page.getByRole('region', { name: 'Требует решения' })
  // The whole number in the badge, the rest of the message on the line.
  await expect(panel.getByRole('group', { name: 'Важно' })).toContainText('B WY 8242')
  await expect(panel.getByRole('group', { name: 'Важно' })).toContainText('Стоянка в München')

  // A new piece of information rings: it stands first in the panel, no second box covers the panel's heading.
  notifications = [dwell, { id: 'n1', vehicleId: vehicle.id, vehicleNumber: '997', stopId: 's1', type: 'AUTO_ARRIVAL', priority: 'INFO', message: 'Webfleet: LKW 997 прибыла на загрузку, Zwickau', createdAt: new Date().toISOString() }]
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  const fresh = panel.getByRole('group', { name: 'Новое' })
  await expect(fresh).toContainText('прибыла на загрузку')
  await expect(page.locator('.operations-toast')).toHaveCount(0)
  expect(await panel.locator('.decision-group').first().getAttribute('aria-label')).toBe('Новое')

  // With the Auftrag window open the panel steps to its left instead of hiding under it.
  await bar.getByRole('button', { name: 'Auftrag' }).click()
  const window = page.locator('.map-action-dock .map-action-body')
  await expect(window).toBeVisible()
  await expect.poll(async () => { const w = (await window.boundingBox())!; const p = (await panel.boundingBox())!; return p.x + p.width <= w.x }).toBe(true)

  // After 30 s the information leaves the panel for the bell; the risk stays.
  await page.clock.fastForward(31_000)
  await expect(fresh).toHaveCount(0)
  await expect(panel).not.toContainText('прибыла на загрузку')
  await expect(panel.getByRole('group', { name: 'Важно' })).toContainText('B WY 8242')
})

test('тур в ожидании: «Изменить» открывает тот же редактор прямо в карточке, без перехода на другую страницу (26.11)', async ({ page }) => {
  const waiting = { ...queued('tour-b', '20570001', 'Bocholt', 'Kassel'), trailerPlate: 'GÖ-FX 812', tourRemarks: 'Rampe 4' }
  let sent: { version?: number; futureStops?: Array<Record<string, unknown>> } | null = null
  let applied: Record<string, unknown> | null = null
  const summary = { distanceMeters: 250000, durationSeconds: 3 * 3600, roads: ['A7'], etaWindows: [] }
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, '')
    if (path === '/auth/session') return json(route, { authenticated: true, role: 'dispatcher', csrfToken: 'e2e' })
    if (path === '/notifications') return json(route, { notifications: [] })
    if (path === '/dashboard') return json(route, { vehicles: [{ vehicle, tour: current, statusText: 'WAITING', operationVersion: 1,
      currentAction: null, mapPosition: { coordinate: [12.5, 50.7], source: 'WEBFLEET', stale: false } }] })
    if (path === '/vehicles/veh-997/tours') return json(route, [current, waiting])
    if (path === '/vehicles') return json(route, [vehicle])
    if (path === '/tours/tour-b/replan/preview') { sent = route.request().postDataJSON(); return json(route, { id: 'prev-1', version: 1,
      expiresAt: new Date(Date.now() + 600_000).toISOString(), affectedTourIds: ['tour-b'], before: summary, after: summary }) }
    if (path === '/tours/tour-b/replan/apply') { applied = route.request().postDataJSON(); return json(route, waiting) }
    if (path === '/tours/tour-b') return json(route, waiting)
    if (path.endsWith('/card')) return json(route, { vehicleId: vehicle.id, vehicleNumber: '997', licensePlate: null, currentTrailerPlate: null, generatedAt: new Date().toISOString(),
      webfleet: null, current: null, coupling: null, driver: null, events: null, trips: null, maintenance: null })
    if (path.endsWith('/current-position')) return json(route, { status: 'WAITING', coordinate: [12.5, 50.7] })
    return json(route, [])
  })
  await page.route('https://tile.openstreetmap.org/**', (route) => route.abort())
  await page.goto('/')
  await page.evaluate(() => window.localStorage.setItem('ops-truck-card-tab', 'tour'))
  await page.locator('.vehicle-card').filter({ hasText: 'LKW 997' }).locator('.vehicle-row-main').click()
  const next = page.getByRole('dialog').getByRole('region', { name: /Следующие туры/ })
  // «Изменить» and «Удалить» share one column: «Удалить» once wrapped under the number and covered the trailer line (26.11).
  await next.locator('.truck-card-tour-toggle').first().click()
  const remove = await next.getByRole('button', { name: 'Удалить тур 20570001' }).boundingBox()
  const toggle = await next.locator('.truck-card-tour-toggle').first().boundingBox()
  expect(remove && toggle).toBeTruthy()
  expect(remove!.x).toBeGreaterThanOrEqual(toggle!.x + toggle!.width)
  expect(remove!.width).toBeGreaterThan(60)
  const url = page.url()
  await next.getByRole('button', { name: 'Изменить тур 20570001' }).click()

  const editor = next.getByRole('region', { name: 'Редактор тура 20570001' })
  await expect(editor.getByLabel('Адрес').nth(1)).toHaveValue('Werk Kassel')
  expect(page.url()).toBe(url)
  await editor.getByLabel('Город').nth(1).fill('Göttingen')
  // A moved stop needs its postcode (owner, 02.12.2026): without it nothing is calculated.
  await editor.getByRole('button', { name: 'Рассчитать изменения' }).click()
  await expect(editor.getByRole('alert')).toHaveText('Нет индекса у точки 2: впишите 5 цифр.')
  expect(sent).toBeNull()
  await editor.getByLabel('Индекс точки 2').fill('37073')
  await editor.getByRole('button', { name: 'Рассчитать изменения' }).click()
  await expect.poll(() => sent?.futureStops?.[1]?.city).toBe('Göttingen')
  expect(sent?.futureStops?.[1]?.address).toBe('Werk Kassel, 37073 Göttingen')
  expect(sent).toMatchObject({ version: 1, futureStops: [{ id: 'tour-b-1' }, { id: 'tour-b-2' }] })
  await editor.getByRole('button', { name: 'Применить изменения' }).click()
  await expect.poll(() => applied).toEqual({ previewId: 'prev-1', version: 1 })
  await expect(editor).toBeHidden()
  expect(page.url()).toBe(url)
})
