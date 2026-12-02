import { ChevronLeft, KeyRound, Phone, Search, UserPlus } from 'lucide-react'
import { Fragment, useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'

import { DispatcherLinesEditor } from '../components/CustomerLineCells'
import { EmptyState, ErrorState, LoadingState } from '../components/States'
import { usePolling } from '../hooks/usePolling'
import { accountsApi, customersApi, type DispatcherAccount } from '../lib/api'
import { currentDispatcher, currentDispatcherRole } from '../lib/auth'
import { DEPARTMENT_LABEL, DEPARTMENTS, defaultRoleOf, isDispatchDesk, type Department } from '../lib/departments'
import { accountCounts, filterAccounts, initialsOf, lastLoginText, type AccountFilter } from '../lib/dispatcher-list'

const MIN_PASSWORD = 12

/**
 * Admin page: personal accounts of the dispatch desk, accounting and IT (owner, 02.12.2026). Accounts are switched off,
 * never deleted, so history keeps its names.
 */
export function DispatchersPage() {
  const isAdmin = currentDispatcherRole() === 'admin'
  const { data, error, loading, refetch } = usePolling(accountsApi.list, 0, isAdmin)
  const customers = usePolling(customersApi.list, 0, isAdmin).data ?? []
  const emptyForm = { login: '', displayName: '', department: 'dispatch' as Department, role: 'dispatcher' as 'admin' | 'dispatcher', password: '' }
  const [form, setForm] = useState(emptyForm)
  const [creating, setCreating] = useState(false)
  const [filter, setFilter] = useState<AccountFilter>('active')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [resetFor, setResetFor] = useState<string | null>(null)
  const [resetPassword, setResetPassword] = useState('')
  const [phoneFor, setPhoneFor] = useState<string | null>(null)
  const [phoneValue, setPhoneValue] = useState('')
  const me = currentDispatcher()
  const lineNames = useMemo(() => new Map(customers.flatMap((customer) => customer.lines.map((line) => [line.id, `${customer.name} · ${line.name}`] as const))), [customers])

  if (!isAdmin) return <EmptyState label="Раздел доступен только администратору." />

  const accounts = data ?? []
  const counts = accountCounts(accounts)
  const shown = filterAccounts(accounts, filter, query, (id) => lineNames.get(id))
  const otherDepartments = counts.departments.accounting + counts.departments.it > 0
  const filters: Array<{ id: AccountFilter; label: string; count: number }> = [
    { id: 'active', label: 'Активные', count: counts.active },
    // Department chips appear once someone works outside the dispatch desk.
    ...(otherDepartments ? [{ id: 'dispatch' as const, label: 'Диспетчеры', count: counts.departments.dispatch }] : []),
    ...(counts.departments.accounting ? [{ id: 'accounting' as const, label: DEPARTMENT_LABEL.accounting, count: counts.departments.accounting }] : []),
    ...(counts.departments.it ? [{ id: 'it' as const, label: DEPARTMENT_LABEL.it, count: counts.departments.it }] : []),
    { id: 'no-lines', label: 'Без линий', count: counts.noLines },
    { id: 'off', label: 'Отключённые', count: counts.off }
  ]

  async function run(key: string, work: () => Promise<unknown>, done: string) {
    setBusy(key)
    setMessage(null)
    try {
      await work()
      setMessage({ tone: 'ok', text: done })
      await refetch()
    } catch (cause) {
      setMessage({ tone: 'error', text: cause instanceof Error ? cause.message : 'Не удалось сохранить.' })
    } finally {
      setBusy(null)
    }
  }

  function create(event: FormEvent) {
    event.preventDefault()
    void run('create', async () => {
      await accountsApi.create({ ...form, login: form.login.trim().toLowerCase(), displayName: form.displayName.trim() })
      setForm(emptyForm)
      setCreating(false)
    }, 'Аккаунт создан. Сообщите пароль коллеге лично и попросите сменить его после входа.')
  }

  function reset(account: DispatcherAccount, event: FormEvent) {
    event.preventDefault()
    void run(`reset-${account.id}`, async () => {
      await accountsApi.resetPassword(account.id, resetPassword)
      setResetFor(null)
      setResetPassword('')
    }, `Пароль для ${account.displayName} изменён.`)
  }

  function savePhone(account: DispatcherAccount, event: FormEvent) {
    event.preventDefault()
    void run(`phone-${account.id}`, async () => {
      await accountsApi.update(account.id, { workPhone: phoneValue })
      setPhoneFor(null)
    }, phoneValue.trim() ? `Телефон для водителей у ${account.displayName} сохранён.` : `Телефон у ${account.displayName} убран.`)
  }

  function toggleActive(account: DispatcherAccount) {
    if (account.active && !window.confirm(`Отключить ${account.displayName}? Вход перестанет работать в течение минуты, история сохранится.`)) return
    void run(`active-${account.id}`, () => accountsApi.update(account.id, { active: !account.active }), account.active ? 'Аккаунт отключён.' : 'Аккаунт включён.')
  }

  return (
    <div className="accounts-page">
      <Link to="/settings" className="accounts-back"><ChevronLeft className="h-4 w-4" aria-hidden="true" />Настройки</Link>
      <div className="page-header">
        <div className="min-w-0">
          <h1 className="page-title">Сотрудники</h1>
          <p className="page-subtitle">Личные аккаунты диспетчеров, бухгалтерии и IT: каждый входит под своим логином, журнал показывает, кто что сделал</p>
        </div>
        <button type="button" className="primary-button" aria-expanded={creating} aria-controls="new-dispatcher" onClick={() => setCreating((value) => !value)}>
          <UserPlus className="h-4 w-4" aria-hidden="true" />Новый сотрудник
        </button>
      </div>

      {creating ? <section id="new-dispatcher" className="work-surface accounts-new" aria-labelledby="new-dispatcher-title">
        <h2 id="new-dispatcher-title" className="section-title">Новый сотрудник</h2>
        <form className="accounts-new-form" onSubmit={create}>
          <label className="block text-sm">
            <span className="metric-label">Логин</span>
            <input className="field-input" required autoComplete="off" autoCapitalize="none" spellCheck={false} pattern="[A-Za-z0-9._\-]{3,40}" title="3–40 символов: латиница, цифры, точка, дефис, подчёркивание"
              value={form.login} onChange={(event) => setForm({ ...form, login: event.target.value })} placeholder="anna.b" />
          </label>
          <label className="block text-sm">
            <span className="metric-label">Имя и фамилия</span>
            <input className="field-input" required minLength={2} maxLength={80} value={form.displayName} onChange={(event) => setForm({ ...form, displayName: event.target.value })} placeholder="Anna Beispiel" />
          </label>
          <label className="block text-sm">
            <span className="metric-label">Отдел</span>
            <select className="field-input" value={form.department} onChange={(event) => { const department = event.target.value as Department; setForm({ ...form, department, role: defaultRoleOf(department) }) }}>
              {DEPARTMENTS.map((department) => <option key={department} value={department}>{DEPARTMENT_LABEL[department]}</option>)}
            </select>
          </label>
          <label className="block text-sm">
            <span className="metric-label">Роль</span>
            <select className="field-input" value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value as 'admin' | 'dispatcher' })}>
              <option value="dispatcher">Диспетчер</option>
              <option value="admin">Администратор</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="metric-label">Временный пароль</span>
            <input className="field-input" type="password" required minLength={MIN_PASSWORD} maxLength={1024} autoComplete="new-password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} />
          </label>
          <div className="accounts-new-actions">
            <button type="submit" className="primary-button" disabled={busy !== null || form.password.length < MIN_PASSWORD}>{busy === 'create' ? 'Создаём…' : 'Создать'}</button>
            <button type="button" className="secondary-button" onClick={() => setCreating(false)}>Отмена</button>
            <p className="accounts-hint">Пароль — не меньше {MIN_PASSWORD} символов. Его не видно ни в журнале, ни администратору после сохранения. Сообщите его коллеге лично.
              {isDispatchDesk(form.department) ? null : ' Бухгалтерия и IT не берут машины, линии и подмены и не попадают в список «Передать».'}</p>
          </div>
        </form>
      </section> : null}

      {message ? <p role={message.tone === 'error' ? 'alert' : 'status'} className={message.tone === 'error' ? 'text-sm text-red-700' : 'text-sm text-emerald-800'}>{message.text}</p> : null}

      <div className="accounts-toolbar">
        <label className="accounts-search">
          <Search className="h-4 w-4" aria-hidden="true" />
          <input type="search" aria-label="Найти сотрудника по имени, логину, отделу или линии" placeholder="Имя, логин, отдел или линия" value={query} maxLength={80} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <div className="accounts-filters" role="group" aria-label="Показать">
          {filters.map((item) => <button key={item.id} type="button" className="accounts-filter" aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>
            {item.label}<span>{item.count}</span>
          </button>)}
        </div>
        <span className="accounts-meta">{counts.active} активных · {counts.admins} {counts.admins === 1 ? 'администратор' : 'администраторов'}</span>
      </div>

      <section className="work-surface accounts-list" aria-label="Аккаунты">
        {loading && !data ? <LoadingState /> : error && !data ? <ErrorState error={error} onRetry={refetch} /> : !accounts.length ? <EmptyState label="Аккаунтов пока нет. Создайте первый — после этого общий пароль диспетчера перестанет работать." />
          : !shown.length ? <EmptyState label={query ? 'Никого не нашли.' : filter === 'no-lines' ? 'У всех активных диспетчеров есть линии.' : filter === 'off' ? 'Отключённых аккаунтов нет.' : 'В этом отделе никого нет.'} /> : (
          <table className="accounts-table">
            <thead>
              <tr><th scope="col">Сотрудник</th><th scope="col">Отдел и роль</th><th scope="col">Линии</th><th scope="col">Последний вход</th><th scope="col"><span className="sr-only">Действия</span></th></tr>
            </thead>
            <tbody>
              {shown.map((account) => {
                const self = account.id === me?.id
                const resetting = resetFor === account.id
                const desk = isDispatchDesk(account.department)
                return (
                  <Fragment key={account.id}>
                    <tr className={account.active ? undefined : 'accounts-row-off'}>
                      <td>
                        <div className="accounts-person">
                          <span className="accounts-avatar" aria-hidden="true">{initialsOf(account.displayName)}</span>
                          <div className="min-w-0">
                            <p className="accounts-name">{account.displayName}{self ? <span className="accounts-self">это вы</span> : null}</p>
                            <p className="accounts-sub"><span className="font-mono">{account.login}</span> · {account.active
                              ? <span className={account.onboardingCompletedAt ? undefined : 'accounts-warn'}>{account.onboardingCompletedAt ? 'обучение пройдено' : 'обучение не пройдено'}</span>
                              : 'отключён'}</p>
                            {desk ? <p className="accounts-sub"><Phone className="inline h-3.5 w-3.5 align-[-2px]" aria-hidden="true" /> {account.workPhone ?? <span className="accounts-warn">телефон для водителей не указан</span>}</p> : null}
                          </div>
                        </div>
                      </td>
                      <td>
                        <div className="accounts-role-cell">
                        <select className="accounts-role" aria-label={`Отдел ${account.displayName}`} value={account.department ?? 'dispatch'} disabled={busy !== null || !account.active}
                          onChange={(event) => void run(`department-${account.id}`, () => accountsApi.update(account.id, { department: event.target.value as Department }), 'Отдел изменён.')}>
                          {DEPARTMENTS.map((department) => <option key={department} value={department}>{DEPARTMENT_LABEL[department]}</option>)}
                        </select>
                        <select className="accounts-role" aria-label={`Роль ${account.displayName}`} value={account.role} disabled={self || busy !== null || !account.active}
                          onChange={(event) => void run(`role-${account.id}`, () => accountsApi.update(account.id, { role: event.target.value as 'admin' | 'dispatcher' }), 'Роль изменена.')}>
                          <option value="dispatcher">Диспетчер</option>
                          <option value="admin">Администратор</option>
                        </select>
                        </div>
                      </td>
                      <td>{desk ? <DispatcherLinesEditor account={account} customers={customers} onSaved={(text) => { setMessage({ tone: 'ok', text }); void refetch() }} /> : <span className="accounts-sub">Не ведёт машины и линии</span>}</td>
                      <td><span className="accounts-phone-label">Последний вход: </span><span className={`accounts-last${account.lastLoginAt ? '' : ' accounts-warn'}`}>{lastLoginText(account.lastLoginAt)}</span></td>
                      <td>
                        <div className="accounts-actions">
                          {account.active ? <button type="button" className="secondary-button" aria-expanded={resetting} disabled={busy !== null}
                            onClick={() => { setResetFor(resetting ? null : account.id); setResetPassword('') }}><KeyRound className="h-4 w-4" aria-hidden="true" />Сбросить пароль</button> : null}
                          {account.active && desk ? <button type="button" className="secondary-button" aria-expanded={phoneFor === account.id} disabled={busy !== null}
                            onClick={() => { setPhoneFor(phoneFor === account.id ? null : account.id); setPhoneValue(account.workPhone ?? '') }}><Phone className="h-4 w-4" aria-hidden="true" />Телефон</button> : null}
                          {!self ? <button type="button" className={account.active ? 'accounts-quiet' : 'secondary-button'} disabled={busy !== null} onClick={() => toggleActive(account)}>{account.active ? 'Отключить' : 'Включить'}</button> : null}
                        </div>
                      </td>
                    </tr>
                    {phoneFor === account.id ? <tr className="accounts-reset-row">
                      <td colSpan={5}>
                        <form className="accounts-reset" onSubmit={(event) => savePhone(account, event)}>
                          <label className="block text-sm">
                            <span className="metric-label">Телефон для водителей · {account.displayName}</span>
                            <input className="field-input" type="tel" inputMode="tel" maxLength={40} value={phoneValue} onChange={(event) => setPhoneValue(event.target.value)} placeholder="+49 551 …" autoFocus />
                          </label>
                          <button type="submit" className="primary-button" disabled={busy !== null}>Сохранить</button>
                          <button type="button" className="secondary-button" onClick={() => setPhoneFor(null)}>Отмена</button>
                          <p className="accounts-hint">Служебный номер диспетчерской, не личный. Его набирает «Позвонить» в приложении водителя у машин этого диспетчера. Пустое поле — убрать.</p>
                        </form>
                      </td>
                    </tr> : null}
                    {resetting ? <tr className="accounts-reset-row">
                      <td colSpan={5}>
                        <form className="accounts-reset" onSubmit={(event) => reset(account, event)}>
                          <label className="block text-sm">
                            <span className="metric-label">Новый пароль для {account.displayName}</span>
                            <input className="field-input" type="password" autoComplete="new-password" minLength={MIN_PASSWORD} maxLength={1024} required value={resetPassword} onChange={(event) => setResetPassword(event.target.value)} autoFocus />
                          </label>
                          <button type="submit" className="primary-button" disabled={busy !== null || resetPassword.length < MIN_PASSWORD}>Сохранить</button>
                          <button type="button" className="secondary-button" onClick={() => { setResetFor(null); setResetPassword('') }}>Отмена</button>
                          <p className="accounts-hint">Не меньше {MIN_PASSWORD} символов. Старый пароль перестанет работать сразу.</p>
                        </form>
                      </td>
                    </tr> : null}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        )}
      </section>

      {filter !== 'off' && counts.off ? <button type="button" className="accounts-off-link" onClick={() => setFilter('off')}>
        Отключённые · {counts.off}<span>— вход не работает, история с их именем сохранена</span>
      </button> : null}
    </div>
  )
}
