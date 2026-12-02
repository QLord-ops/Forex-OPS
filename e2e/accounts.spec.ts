import { expect, test, type Route } from '@playwright/test'

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

test('входит по личному логину и видит своё имя', async ({ page }) => {
  let loginBody: unknown = null
  let signedIn = false
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, '')
    if (path === '/auth/session') return json(route, signedIn ? { authenticated: true, role: 'dispatcher', csrfToken: 'e2e', dispatcherId: 'd-anna', displayName: 'Anna Beispiel' } : { authenticated: false, accountsEnabled: true })
    if (path === '/auth/login') {
      loginBody = route.request().postDataJSON()
      signedIn = true
      return json(route, { authenticated: true, role: 'dispatcher', csrfToken: 'e2e', dispatcherId: 'd-anna', displayName: 'Anna Beispiel' })
    }
    if (path === '/notifications') return json(route, { notifications: [] })
    if (path === '/dashboard') return json(route, { vehicles: [] })
    return json(route, [])
  })
  await page.route('https://tile.openstreetmap.org/**', route => route.abort())
  await page.goto('/')
  await expect(page.locator('#dispatcher-login')).toBeFocused()
  await page.locator('#dispatcher-login').fill('anna.b')
  await page.locator('#dispatcher-password').fill('anna long password')
  await page.getByRole('button', { name: 'SIGN IN' }).click()
  await expect.poll(() => loginBody).toEqual({ login: 'anna.b', password: 'anna long password' })
  await expect(page.getByRole('button', { name: /Anna Beispiel/ }).first()).toBeVisible({ timeout: 10_000 })
  // A dispatcher does not see the admin page.
  await expect(page.getByRole('link', { name: 'Сотрудники' })).toHaveCount(0)
})

test('администратор создаёт аккаунт диспетчера', async ({ page }) => {
  const accounts = [{ id: 'd-chef', login: 'chef', displayName: 'Chef Admin', role: 'admin', active: true, lastLoginAt: '2026-11-03T08:00:00.000Z', createdAt: '2026-11-03T07:00:00.000Z' }]
  let created: unknown = null
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, '')
    if (path === '/auth/session') return json(route, { authenticated: true, role: 'admin', csrfToken: 'e2e', dispatcherId: 'd-chef', displayName: 'Chef Admin' })
    if (path === '/notifications') return json(route, { notifications: [] })
    if (path === '/dispatchers' && route.request().method() === 'POST') {
      created = route.request().postDataJSON()
      accounts.push({ id: 'd-anna', login: 'anna.b', displayName: 'Anna Beispiel', role: 'dispatcher', active: true, lastLoginAt: null as never, createdAt: '2026-11-03T09:00:00.000Z' })
      return json(route, accounts[1], 201)
    }
    if (path === '/dispatchers') return json(route, accounts)
    return json(route, [])
  })
  await page.goto('/dispatchers')
  await expect(page.getByRole('heading', { name: 'Сотрудники' })).toBeVisible()
  await expect(page.getByRole('row', { name: /Chef Admin.*это вы/ })).toBeVisible()
  await page.getByRole('button', { name: 'Новый сотрудник' }).click()
  await page.getByPlaceholder('anna.b').fill('Anna.B')
  await page.getByPlaceholder('Anna Beispiel').fill('Anna Beispiel')
  await page.getByLabel('Временный пароль').fill('anna long password')
  await page.getByRole('button', { name: 'Создать' }).click()
  await expect.poll(() => created).toEqual({ login: 'anna.b', displayName: 'Anna Beispiel', department: 'dispatch', role: 'dispatcher', password: 'anna long password' })
  await expect(page.getByRole('status')).toContainText('Аккаунт создан')
  await expect(page.getByRole('row', { name: /Anna Beispiel.*ещё не входил/ })).toBeVisible()
})

test('администратор создаёт аккаунт бухгалтерии: права администратора, без линий и машин', async ({ page }) => {
  const accounts: Array<Record<string, unknown>> = [{ id: 'd-chef', login: 'chef', displayName: 'Chef Admin', role: 'admin', department: 'dispatch', active: true, lastLoginAt: '2026-11-03T08:00:00.000Z', createdAt: '2026-11-03T07:00:00.000Z' }]
  let created: unknown = null
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, '')
    if (path === '/auth/session') return json(route, { authenticated: true, role: 'admin', csrfToken: 'e2e', dispatcherId: 'd-chef', displayName: 'Chef Admin', department: 'dispatch', onboardingCompletedAt: '2026-11-01T00:00:00Z' })
    if (path === '/notifications') return json(route, { notifications: [] })
    if (path === '/dispatchers' && route.request().method() === 'POST') {
      created = route.request().postDataJSON()
      accounts.push({ id: 'd-clara', login: 'clara.b', displayName: 'Clara Buch', role: 'admin', department: 'accounting', active: true, lastLoginAt: null, createdAt: '2026-12-02T09:00:00.000Z', lines: [] })
      return json(route, accounts[1], 201)
    }
    if (path === '/dispatchers') return json(route, accounts)
    return json(route, [])
  })
  await page.goto('/dispatchers')
  await page.getByRole('button', { name: 'Новый сотрудник' }).click()
  await page.getByPlaceholder('anna.b').fill('clara.b')
  await page.getByPlaceholder('Anna Beispiel').fill('Clara Buch')
  const form = page.locator('#new-dispatcher')
  // A label around a select also reads the chosen option: «Отдел Диспетчерская».
  await form.getByLabel(/^Отдел/).selectOption({ label: 'Бухгалтерия' })
  // The owner asked for admin rights for accounting and IT; the role can still be changed by hand.
  await expect(form.getByLabel(/^Роль/)).toHaveValue('admin')
  await expect(form).toContainText('Бухгалтерия и IT не берут машины, линии и подмены')
  await page.getByLabel('Временный пароль').fill('clara long password')
  await page.getByRole('button', { name: 'Создать' }).click()
  await expect.poll(() => created).toEqual({ login: 'clara.b', displayName: 'Clara Buch', department: 'accounting', role: 'admin', password: 'clara long password' })
  const clara = page.getByRole('row', { name: /Clara Buch/ })
  await expect(clara.getByLabel('Отдел Clara Buch')).toHaveValue('accounting')
  await expect(clara).toContainText('Не ведёт машины и линии')
  await expect(clara.getByRole('button', { name: 'Телефон' })).toHaveCount(0)
  await expect(page.getByRole('group', { name: 'Показать' }).getByRole('button', { name: /Бухгалтерия/ })).toContainText('1')
})

test('«Запомнить меня»: галочка уходит при входе, логин подставлен в следующий раз', async ({ page }) => {
  let loginBody: unknown = null
  let signedIn = false
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, '')
    if (path === '/auth/session') return json(route, signedIn ? { authenticated: true, role: 'dispatcher', csrfToken: 'e2e', dispatcherId: 'd-anna', displayName: 'Anna Beispiel' } : { authenticated: false, accountsEnabled: true })
    if (path === '/auth/login') {
      loginBody = route.request().postDataJSON()
      signedIn = true
      return json(route, { authenticated: true, role: 'dispatcher', csrfToken: 'e2e', dispatcherId: 'd-anna', displayName: 'Anna Beispiel' })
    }
    if (path === '/notifications') return json(route, { notifications: [] })
    if (path === '/dashboard') return json(route, { vehicles: [] })
    return json(route, [])
  })
  await page.route('https://tile.openstreetmap.org/**', route => route.abort())
  await page.goto('/')
  const remember = page.getByRole('checkbox', { name: /Запомнить меня на 7 дней/ })
  await expect(remember).toHaveCount(0)
  await page.locator('#dispatcher-login').fill('Anna.B')
  await expect(remember).not.toBeChecked()
  await remember.check()
  await page.locator('#dispatcher-password').fill('anna long password')
  await page.getByRole('button', { name: 'SIGN IN' }).click()
  await expect.poll(() => loginBody).toEqual({ login: 'Anna.B', password: 'anna long password', remember: true })
  await expect(page.getByRole('button', { name: /Anna Beispiel/ }).first()).toBeVisible({ timeout: 10_000 })

  // Next time only the login name is there; the password and the box start empty.
  signedIn = false
  await page.reload()
  await expect(page.locator('#dispatcher-login')).toHaveValue('anna.b')
  await expect(page.locator('#dispatcher-password')).toHaveValue('')
  await expect(remember).not.toBeChecked()
  expect(await page.evaluate(() => Object.values(localStorage).some((value) => value.includes('anna long password')))).toBe(false)
})
