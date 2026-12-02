import { expect, test, type Route } from '@playwright/test'

// Owner, 02.12.2026: every stop address carries its postcode; without one the Auftrag is not saved.

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}
const field = (score: number, level: 'OK' | 'CHECK' | 'DOUBT', reasons: string[] = []) => ({ score, level, reasons, evidence: null })
const ok = field(0.95, 'OK')

test('точка без индекса держит «Подтвердить», индекс выбирается из подходящих', async ({ page }) => {
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, '')
    if (path === '/auth/session') return json(route, { authenticated: true, role: 'dispatcher', csrfToken: 'e2e', dispatcherId: 'd1', displayName: 'Anna', onboardingCompletedAt: '2026-11-01T00:00:00Z' })
    if (path === '/notifications') return json(route, { notifications: [] })
    if (path === '/customers') return json(route, { customers: [] })
    if (path === '/vehicles') return json(route, [{ id: 'v1', vehicleNumber: '321', licensePlate: null, maxSpeedKmh: 85 }])
    if (path === '/geocode/resolve') {
      const body = route.request().postDataJSON() as { address: string }
      return json(route, { address: body.address, sourceAddress: body.address, resolvedAddress: body.address, latitude: 53.08, longitude: 8.8, city: 'Bremen', provider: 'e2e', precision: 'EXACT', attempts: [] })
    }
    if (path === '/imports/pdf/preview') return json(route, { source: 'OPENAI', detectedLayout: 'PDF', documentKind: 'ORDER', aiAvailable: true, documentId: 'doc-1', customer: null, warnings: [],
      drafts: [{ orderNumber: '71123999', vehicleNumber: '321', vehiclePlate: null, trailerPlate: null, tourRemarks: null, confidenceSummary: { doubt: 1, check: 0 }, orderConfidence: { orderNumber: ok },
        warnings: [{ code: 'POSTCODE_AMBIGUOUS', stopIndex: 1, field: 'address', options: ['28195', '28197'],
          message: 'Индекс для «Seifert, Bremen» не напечатан, а подходят несколько: 28195, 28197. Выберите или впишите индекс.' }],
        stops: [
          { sequence: 1, type: 'LOAD', company: 'Hydro', address: 'Robert-Koch-Str. 4, 08451 Crimmitschau', city: 'Crimmitschau', appointmentLocal: null, confidence: 0.9,
            fieldConfidence: { type: ok, company: ok, address: ok, city: ok } },
          { sequence: 2, type: 'UNLOAD', company: 'Seifert', address: 'Hafenstraße 5, Bremen', city: 'Bremen', appointmentLocal: null, confidence: 0.9,
            fieldConfidence: { type: ok, company: ok, address: field(0.4, 'DOUBT', ['ADDRESS_NO_POSTCODE']), city: ok } }
        ] }] })
    return json(route, [])
  })
  await page.route('https://tile.openstreetmap.org/**', (route) => route.abort())

  await page.goto('/orders/new')
  await page.locator('main input[type="file"][multiple]').first().setInputFiles({ name: 'auftrag.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 e2e') })
  const confirm = page.getByRole('button', { name: 'Подтвердить' })
  await expect(confirm).toBeDisabled()

  const unloading = page.locator('article[id^="order-stop-"]').nth(1)
  await unloading.getByRole('button').first().click()
  const postcode = unloading.getByLabel('Индекс точки 2')
  await expect(postcode).toHaveAttribute('aria-invalid', 'true')
  await expect(unloading.getByText('Нет индекса: выберите или впишите')).toBeVisible()
  await unloading.getByRole('group', { name: 'Подходящие индексы для точки 2' }).getByRole('button', { name: '28197' }).click()
  await expect(unloading.getByLabel('Адрес', { exact: true })).toHaveValue('Hafenstraße 5, 28197 Bremen')
  await expect(postcode).toHaveValue('28197')
  await expect(confirm).toBeEnabled()

  // A typed postcode replaces the chosen one in the address.
  await postcode.fill('28195')
  await expect(unloading.getByLabel('Адрес', { exact: true })).toHaveValue('Hafenstraße 5, 28195 Bremen')
})
