import { CalendarCheck, CalendarDays, LogOut, MapPinCheck, MessageSquareText, Moon, MoreHorizontal, PackageCheck, Route, Smartphone, TriangleAlert, X } from 'lucide-react'
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'

import { autoEventOf, departureOf, useNotifications } from '../context/notifications'
import { answerRequired, withoutVehicle, needsAttention, nightItems, type AlertNotification } from '../lib/alerts'
import { pendingToDocument } from '../lib/appointments'
import { formatDurationMinutes, formatTime } from '../lib/format'
import { toastPlace } from '../lib/toast-place'
import { terminText } from '../lib/tours'
import type { Stop } from '../types/domain'
import { AppointmentReview } from './AppointmentReview'
import { useIsPhone } from '../hooks/useIsPhone'
import { usePermissionPrompt, type PermissionPromptState } from '../hooks/usePermissionPrompt'

type Tone = 'late' | 'termin' | 'arrival' | 'ok' | 'info'

type DecisionAction = { label: string; primary?: boolean; run: () => void }

/** What one notification says and offers: the full title and detail, and the short line for the row on the map. */
function useDecision(item: AlertNotification, stop: Stop | null | undefined, nested: boolean) {
  const state = useNotifications()
  // Earlier notifications of the same truck fold under its card; «Понятно» closes them too, decisions that wait for an answer stay.
  const stack = nested ? [] : state.stackOf(item)
  const waiting = stack.filter(answerRequired).length
  const closes = 1 + stack.length - waiting
  const navigate = useNavigate()
  const busy = state.busyId === item.id
  const error = state.errors[item.id]
  const vehicle = /LKW\s+(\S+?)[\s,]/.exec(item.message)?.[1]
  const place = stop ? stop.city || stop.address : null
  const departure = item.type === 'STOP_DEPARTED' ? departureOf(item.payloadJson) : null
  const pending = item.type === 'APPOINTMENT_MATCH' ? state.pendingOf(item) : null
  const candidate = pending?.match.status === 'MATCHED' ? pending.match.candidates[0] : null

  let tone: Tone = 'info'
  let Icon = MessageSquareText
  let title = item.message
  let detail: string | null = null
  let short: string | null = null
  let sub: string | null = null
  // One word for «I have seen it» everywhere (owner, 02.12.2026): the row over the map and the toast said it differently.
  let actions: DecisionAction[] = [{ label: 'Понятно', run: () => void state.resolve(item, 'ack') }]
  if (departure) {
    const load = departure.stopType === 'LOAD'
    tone = 'late'; Icon = LogOut
    const missing = departure.chain ? departure.chain.map((stop) => stop.stopType === 'LOAD' ? 'BELADEN' : 'ENTLADEN').join(' и ') : load ? 'BELADEN' : 'ENTLADEN'
    title = `${vehicle ? `LKW ${vehicle} уехала` : 'Машина уехала'} ${load ? 'с загрузки' : 'с выгрузки'} без ${missing}`
    detail = place ? `${place}, выезд ${departure.time} · GPS Webfleet` : item.message
    short = `Уехала без ${missing}`
    sub = [`${load ? 'с загрузки' : 'с выгрузки'}${place ? ` ${place}` : ''}`, departure.time, 'GPS Webfleet'].join(' · ')
    actions = [
      { label: `${departure.chain ? departure.chain.map((stop) => stop.stopType === 'LOAD' ? 'BELADEN' : 'ENTLADEN').join(' + ') : load ? 'BELADEN' : 'ENTLADEN'} ${departure.time}`, primary: true, run: () => void state.answerDeparture(item, 'done') },
      { label: departure.chain ? 'Ещё не готова' : load ? 'Не загружена' : 'Не выгружена', run: () => void state.answerDeparture(item, 'keep') },
      { label: 'Ошибка прибытия', run: () => void state.answerDeparture(item, 'revert') }
    ]
  } else if (item.type === 'AUTO_ARRIVAL') {
    tone = 'arrival'; Icon = MapPinCheck
    title = `${vehicle ? `LKW ${vehicle} прибыла` : 'Машина прибыла'} ${stop?.type === 'UNLOAD' ? 'на выгрузку' : stop?.type === 'LOAD' ? 'на загрузку' : 'на точку'}`
    detail = place ? `${place}${stop?.arrivedAt ? `, ${formatTime(stop.arrivedAt)}` : ''} · GPS Webfleet, автоматически. BELADEN/ENTLADEN запишется сам, когда машина уедет из города` : item.message
    actions = [{ label: 'Понятно', primary: true, run: () => void state.resolve(item, 'ack') }]
    if (item.stopId) actions.push({ label: 'Отменить прибытие', run: () => void state.resolve(item, 'revert') })
  } else if (item.type === 'AUTO_STOP_EVENT') {
    const event = autoEventOf(item.payloadJson)
    const types = event?.stopTypes ?? [(event?.stopType ?? stop?.type) === 'LOAD' ? 'LOAD' : 'UNLOAD']
    const done = types.map((type) => type === 'LOAD' ? 'BELADEN' : 'ENTLADEN').join(' и ')
    const finished = types.map((type) => type === 'LOAD' ? 'загружена' : 'выгружена').join(' и ')
    tone = 'ok'; Icon = PackageCheck
    if (event?.offsite) {
      title = `${vehicle ? `LKW ${vehicle}` : 'Машина'} была на точке не по адресу — вероятно ${finished}`
      detail = `Стояла${event.stayMinutes ? ` ${formatDurationMinutes(event.stayMinutes)}` : ''} в ${distanceText(event.offsite.distanceMeters)} от адреса${place ? ` ${place}` : ''} и уехала дальше. Прибытие ${event.offsite.arrivedTime} и ${done} ${event.time} записаны автоматически · GPS Webfleet. Место стоянки запомнено как ворота`
    } else {
      title = `${vehicle ? `LKW ${vehicle}` : 'Машина'} выехала из города — вероятно ${finished}`
      detail = event
        ? `${done} ${types.length > 1 ? 'записаны' : 'записан'} автоматически на ${event.time}${place ? `, ${place}` : ''}${event.stayMinutes ? ` · стояла ${formatDurationMinutes(event.stayMinutes)}` : ''} · GPS Webfleet`
        : item.message
    }
    actions = [{ label: 'Понятно', primary: true, run: () => void state.resolve(item, 'ack') }]
    if (item.stopId && !item.resolved) actions.push({ label: `Отменить ${done}`, run: () => void state.resolve(item, 'revert-event') })
  } else if (item.type === 'DRIVER_ARRIVAL' || item.type === 'DRIVER_STOP_EVENT') {
    // The driver's own mark from the driver app: recorded already, the dispatcher only looks and can undo it.
    const arrival = item.type === 'DRIVER_ARRIVAL'
    const done = (autoEventOf(item.payloadJson)?.stopType ?? stop?.type) === 'LOAD' ? 'BELADEN' : 'ENTLADEN'
    const doubt = driverMarkAway(item.payloadJson)
    tone = doubt ? 'late' : arrival ? 'arrival' : 'ok'; Icon = Smartphone
    const at = /\sв (\d{2}:\d{2}) —/u.exec(item.message)?.[1]
    title = `Водитель${vehicle ? ` LKW ${vehicle}` : ''} отметил ${arrival ? 'прибытие' : done}${at ? ` в ${at}` : ''}${doubt ? ' — Webfleet видит машину в другом месте' : ''}`
    detail = item.message.replace(/^Водитель LKW \S+ отметил [^—]+—\s*/u, '').replace(/\s*Если это ошибка, отмените( прибытие)?\.$/u, '')
    actions = [{ label: 'Понятно', primary: true, run: () => void state.resolve(item, 'ack') }]
    if (item.stopId && !item.resolved) actions.push(arrival
      ? { label: 'Отменить прибытие', run: () => void state.resolve(item, 'revert') }
      : { label: `Отменить ${done}`, run: () => void state.resolve(item, 'revert-event') })
  } else if (item.type === 'DRIVER_PROBLEM') {
    tone = 'late'; Icon = TriangleAlert
    title = `Водитель${vehicle ? ` LKW ${vehicle}` : ''} сообщает о проблеме на точке`
    detail = item.message.replace(/^Водитель LKW \S+ сообщает о проблеме на точке\s*/u, '')
    actions = [{ label: 'Понятно', primary: true, run: () => void state.resolve(item, 'ack') }]
  } else if (item.type === 'STOP_MOVED_TO_GATE') {
    tone = 'info'; Icon = MapPinCheck
    title = `${vehicle ? `LKW ${vehicle}` : 'Машина'}: точка перенесена на ворота завода`
    detail = item.message
    actions = [{ label: 'Понятно', primary: true, run: () => void state.resolve(item, 'ack') }]
  } else if (item.type === 'ROUTE_DEVIATION') {
    const rebuilt = routeRebuilt(item.payloadJson)
    const options = { label: 'Варианты маршрута', run: () => { state.hide(item.id); void state.resolve(item, 'ack'); navigate(`/?vehicleId=${encodeURIComponent(item.vehicleId)}&routes=1`) } }
    const seen = { label: 'Понятно', run: () => void state.resolve(item, 'ack') }
    tone = rebuilt ? 'info' : 'late'; Icon = Route
    title = `${vehicle ? `LKW ${vehicle}` : 'Машина'} ${rebuilt ? 'поехал по другому маршруту' : 'отклонилась от маршрута'}`
    detail = rebuilt ? item.message.replace(/^LKW \S+ поехал по другому маршруту\.\s*/u, '') : item.message
    // The route is already rebuilt: nothing has to be decided, the other routes stay one click away.
    actions = rebuilt ? [{ ...seen, primary: true }, options] : [{ ...options, primary: true }, seen]
  } else if (item.type === 'TERMIN_MET') {
    const onTime = /вовремя/.test(item.message)
    tone = onTime ? 'ok' : 'late'; Icon = CalendarCheck
    title = onTime ? `${vehicle ? `LKW ${vehicle}` : 'Машина'} прибыла вовремя · Termin выполнен` : `${vehicle ? `LKW ${vehicle}` : 'Машина'} прибыла с опозданием`
    detail = item.message
    actions = [{ label: 'Понятно', primary: true, run: () => void state.resolve(item, 'ack') }]
  } else if (item.type === 'DAILY_REST_AT_STOP') {
    tone = 'info'; Icon = Moon
    const unload = (stop?.type ?? restStopType(item.payloadJson)) === 'UNLOAD'
    title = `${vehicle ? `LKW ${vehicle}` : 'Машина'} на суточном отдыхе ${unload ? 'на выгрузке' : 'на загрузке'}`
    detail = item.message
    actions = [{ label: 'Понятно', primary: true, run: () => void state.resolve(item, 'ack') }]
  } else if (item.type === 'PREVIOUS_TOUR_OPEN') {
    tone = 'late'; Icon = TriangleAlert
    title = `${vehicle ? `LKW ${vehicle}` : 'Машина'} уже на следующем туре, прошлый не закрыт`
    detail = item.message
    actions = [{ label: 'Понятно', run: () => void state.resolve(item, 'ack') }]
  } else if (item.type === 'APPOINTMENT_MATCH') {
    tone = 'termin'; Icon = CalendarDays
    title = 'Termin на проверку'
    detail = candidate && pending
      ? [`LKW ${candidate.vehicleNumber}`, `Auftrag ${candidate.orderNumber}`, [candidate.city ?? pending.city, terminText(pending)].filter(Boolean).join(' ')].join(' · ')
      : item.message
    if (candidate && pending) sub = [`Auftrag ${candidate.orderNumber}`, [candidate.city ?? pending.city, terminText(pending)].filter(Boolean).join(' ')].join(' · ')
    actions = [
      { label: 'Принять', primary: true, run: () => void state.acceptTermin(item) },
      { label: 'Исправить', run: () => void state.reviewTermin(item) }
    ]
  }

  if (closes > 1) actions = actions.map((action) => action.label === 'Понятно' || action.label === 'Прочитано' ? { ...action, label: `${action.label} · все ${closes}` } : action)
  const badge = item.vehicleNumber?.trim() || vehicle || candidate?.vehicleNumber || /Грузовик\s+([^\s:,]+)/u.exec(item.message)?.[1] || null
  const line = rowLine(short ?? withoutVehicle(title, item.vehicleNumber), sub ?? (detail && detail !== title ? detail : null))
  const more = stack.length ? `ещё ${stack.length} по этой машине${waiting ? `, ждут ответа: ${waiting}` : ''}` : null
  // A notice without its own colour takes the colour of its group: a decision is red, a risk amber.
  const rowTone: Tone | 'risk' = tone !== 'info' || item.resolved ? tone : item.priority === 'ACTION' ? 'late' : item.priority === 'RISK' ? 'risk' : 'info'
  return { state, stack, waiting, busy, error, tone, rowTone, Icon, title, detail, actions, badge,
    short: line.short, sub: [line.sub, more].filter(Boolean).join(' · ') || null }
}

/** One open question for the dispatcher, with its own buttons. Used in the bell, on «Решения» and in the toast. */
export function DecisionCard({ item, stop, onSelect, openLink = false, nested = false, extra }: { item: AlertNotification; stop?: Stop | null; onSelect?: (vehicleId: string) => void; openLink?: boolean; nested?: boolean; extra?: ReactNode }) {
  const { state, stack, waiting, busy, error, tone, Icon, title, detail, actions } = useDecision(item, stop, nested)
  const headingId = `decision-${item.id}`
  return <article className={`decision-card decision-card-${item.resolved ? 'info' : tone}${nested ? ' decision-card-nested' : ''}`} aria-labelledby={headingId}>
    <Icon className="decision-card-icon" aria-hidden="true" />
    <div className="min-w-0">
      {onSelect ? <button type="button" id={headingId} className="decision-card-title" onClick={() => onSelect(item.vehicleId)}>{title}</button> : <h3 id={headingId} className="decision-card-title">{title}</h3>}
      {item.resolved ? <p className="decision-card-stale">Уже не актуально{item.resolvedReason ? `: ${item.resolvedReason}` : ''}</p> : null}
      {detail ? <p className="decision-card-detail">{detail}</p> : null}
      {error ? <p role="alert" className="decision-card-error">{error}</p> : null}
      <div className="decision-card-actions">
        {actions.map((action) => <button key={action.label} type="button" className={action.primary ? 'decision-button decision-button-primary' : 'decision-button'} disabled={busy} onClick={action.run}>{action.label}</button>)}
        {openLink ? <Link className="decision-button" to={`/vehicles/${item.vehicleId}`} onClick={() => state.hide(item.id)}>Открыть грузовик</Link> : null}
        {extra}
      </div>
      {stack.length ? <details className="decision-stack">
        <summary>Ещё {stack.length} по этой машине{waiting ? <span className="decision-stack-waiting"> · ждут ответа: {waiting}</span> : null}</summary>
        {stack.length - waiting > 1 ? <button type="button" className="decision-button decision-stack-close" disabled={state.busyId === 'all'} onClick={() => void state.acknowledgeAll(stack.filter((older) => !answerRequired(older)))}>Прочитать эти {stack.length - waiting}</button> : null}
        <div className="decision-stack-list">{stack.map((older) => <DecisionCard key={older.id} item={older} nested />)}</div>
      </details> : null}
    </div>
  </article>
}

/**
 * The same question as one line of 48 px over the map (owner, 19.11, Figma «Было / стало: уведомления»): the truck, the
 * essence, its main button and «⋯». A click on the line opens the detail and every button in place.
 */
export function DecisionRow({ item, stop, onSelect, openLink = false, extra }: { item: AlertNotification; stop?: Stop | null; onSelect?: (vehicleId: string) => void; openLink?: boolean; extra?: ReactNode }) {
  const { state, stack, waiting, busy, error, rowTone, Icon, title, detail, actions, badge, short, sub } = useDecision(item, stop, false)
  const [open, setOpen] = useState(false)
  const main = actions.find((action) => action.primary) ?? actions[0]
  const headingId = `decision-${item.id}`
  const panelId = `decision-more-${item.id}`
  return <article className={`decision-row decision-row-${item.resolved ? 'info' : rowTone}${open ? ' decision-row-open' : ''}`} aria-labelledby={headingId}>
    <div className="decision-row-line">
      <button type="button" className="decision-row-summary" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
        <span className="decision-row-badge" aria-hidden="true">{badge ?? <Icon className="h-4 w-4" />}</span>
        <span className="decision-row-text">
          <span id={headingId} className="decision-row-title">{badge ? <span className="sr-only">LKW {badge}: </span> : null}{short}</span>
          {sub ? <span className="decision-row-sub">{sub}</span> : null}
        </span>
      </button>
      {main ? <button type="button" className="decision-row-action" disabled={busy} onClick={main.run}>{main.label}</button> : null}
      <button type="button" className="decision-row-more" aria-expanded={open} aria-controls={panelId} aria-label={open ? 'Скрыть подробности' : 'Подробности и все кнопки'} title={open ? 'Скрыть подробности' : 'Подробности и все кнопки'} onClick={() => setOpen(!open)}>
        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
    {error ? <p role="alert" className="decision-card-error decision-row-error">{error}</p> : null}
    {open ? <div id={panelId} className="decision-row-details">
      {onSelect ? <button type="button" className="decision-card-title" onClick={() => onSelect(item.vehicleId)}>{title}</button> : <p className="decision-card-title">{title}</p>}
      {item.resolved ? <p className="decision-card-stale">Уже не актуально{item.resolvedReason ? `: ${item.resolvedReason}` : ''}</p> : null}
      {detail ? <p className="decision-card-detail">{detail}</p> : null}
      <div className="decision-card-actions">
        {actions.filter((action) => action !== main).map((action) => <button key={action.label} type="button" className="decision-button" disabled={busy} onClick={action.run}>{action.label}</button>)}
        {openLink ? <Link className="decision-button" to={`/vehicles/${item.vehicleId}`} onClick={() => state.hide(item.id)}>Открыть грузовик</Link> : null}
        {extra}
      </div>
      {stack.length ? <details className="decision-stack">
        <summary>Ещё {stack.length} по этой машине{waiting ? <span className="decision-stack-waiting"> · ждут ответа: {waiting}</span> : null}</summary>
        {stack.length - waiting > 1 ? <button type="button" className="decision-button decision-stack-close" disabled={state.busyId === 'all'} onClick={() => void state.acknowledgeAll(stack.filter((older) => !answerRequired(older)))}>Прочитать эти {stack.length - waiting}</button> : null}
        <div className="decision-stack-list">{stack.map((older) => <DecisionCard key={older.id} item={older} nested />)}</div>
      </details> : null}
    </div> : null}
  </article>
}

/** «Критическая стоянка в Kassel — более 120 минут.» → the essence on the first line, the rest under it, no full stop. */
function rowLine(short: string, sub: string | null) {
  const trim = (text: string) => text.trim().replace(/\.$/u, '')
  if (sub) return { short: trim(short), sub: trim(sub) }
  const [head, ...rest] = short.split(' — ')
  return rest.length ? { short: trim(head), sub: trim(rest.join(' — ')) } : { short: trim(short), sub: null }
}

/**
 * «Требует решения» in priority order: decisions, then risks; information and what no longer applies
 * waits folded in «Для сведения» with one «Прочитать все». Over the map (`rows`) only decisions and risks come up,
 * one line each; «Для сведения» is counted on the bell.
 */
export function DecisionGroups({ items, stopOf, onSelect, openLink = false, extraOf, rows = false, fresh = [] }: { items: AlertNotification[]; stopOf?: (item: AlertNotification) => Stop | null | undefined; onSelect?: (vehicleId: string) => void; openLink?: boolean; extraOf?: (item: AlertNotification) => ReactNode; rows?: boolean; fresh?: AlertNotification[] }) {
  const state = useNotifications()
  // What just rang stands first, whatever its group (owner, 02.12.2026); after 30 s it goes back to its group or to the bell.
  const isNew = new Set(fresh.map((item) => item.id))
  const actions = items.filter((item) => needsAttention(item) && item.priority !== 'RISK' && !isNew.has(item.id))
  const risks = items.filter((item) => needsAttention(item) && item.priority === 'RISK' && !isNew.has(item.id))
  const info = rows ? [] : items.filter((item) => !needsAttention(item) && !isNew.has(item.id))
  const night = nightItems(items, state.workHours)
  const nightDecisions = night.filter((item) => needsAttention(item) && item.priority !== 'RISK').length
  const card = (item: AlertNotification) => rows
    ? <DecisionRow key={item.id} item={item} stop={stopOf?.(item)} onSelect={onSelect} openLink={openLink} extra={extraOf?.(item)} />
    : <DecisionCard key={item.id} item={item} stop={stopOf?.(item)} onSelect={onSelect} openLink={openLink} extra={extraOf?.(item)} />
  const readAll = () => {
    if (window.confirm(`Отметить прочитанными ${info.length} уведомл. «Для сведения»? Требующие решения останутся.`)) void state.acknowledgeAll(info)
  }
  return <div className="decision-groups">
    {fresh.length ? <div className="decision-group decision-group-new" role="group" aria-label="Новое">
      <h3 className="decision-group-title decision-group-fresh">Новое<span>{fresh.length}</span></h3>
      <div className="decision-list">{fresh.map(card)}</div>
    </div> : null}
    {night.length ? <p className="decision-night" role="status">За ночь: {night.length}{nightDecisions ? ` · требуют решения: ${nightDecisions}` : ''}</p> : null}
    {actions.length ? <div className="decision-group" role="group" aria-label="Нужно решение">
      <h3 className="decision-group-title decision-group-action">Нужно решение<span>{actions.length}</span></h3>
      <div className="decision-list">{actions.map(card)}</div>
    </div> : null}
    {risks.length ? <div className="decision-group" role="group" aria-label="Важно">
      <h3 className="decision-group-title decision-group-risk">Важно<span>{risks.length}</span></h3>
      <div className="decision-list">{risks.map(card)}</div>
    </div> : null}
    {info.length ? <details className="decision-info">
      <summary className="decision-group-title"><span className="decision-info-name">Для сведения</span><span>{info.length}</span></summary>
      <div className="decision-info-actions">
        <button type="button" className="decision-button" disabled={state.busyId === 'all'} onClick={readAll}>Прочитать все</button>
        {state.errors.all ? <p role="alert" className="decision-card-error">{state.errors.all}</p> : null}
      </div>
      <div className="decision-list">{info.map(card)}</div>
    </details> : null}
  </div>
}

/** «2,3 км» or «800 м». */
function distanceText(meters: number) {
  return meters >= 1000 ? `${(Math.round(meters / 100) / 10).toLocaleString('de-DE')} км` : `${Math.round(meters / 10) * 10} м`
}
function routeRebuilt(payloadJson?: string | null) {
  try { return (JSON.parse(payloadJson ?? '{}') as { rebuilt?: boolean }).rebuilt === true } catch { return false }
}
function restStopType(payloadJson?: string | null) {
  try { return (JSON.parse(payloadJson ?? '{}') as { stopType?: string }).stopType ?? null } catch { return null }
}

export function PermissionPrompt({ prompt, className }: { prompt: PermissionPromptState; className?: string }) {
  return <div className={className}>
    <h2 id="operations-permission-heading" className="font-semibold">Включите уведомления, чтобы не пропустить прибытие</h2>
    <p className="my-2 text-sm text-slate-600">Со звуком и окном Windows поверх других программ, пока вкладка OPS открыта.</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className="primary-button" onClick={prompt.enable}>Включить</button>
      <button type="button" className="secondary-button" onClick={prompt.later}>Не сейчас</button>
    </div>
  </div>
}

/**
 * Off the dashboard the oldest open question and new information show as a toast. On the dashboard everything stands
 * in «Требует решения» (owner, 02.12.2026: a second box over it covered its heading).
 */
export function OperationsNotifications() {
  const state = useNotifications()
  const location = useLocation()
  const prompt = usePermissionPrompt()
  const onDashboard = location.pathname === '/'
  // On a phone the «Решения» tab with its badge already says it; on «Решения» the card is on the page.
  const phone = useIsPhone()
  const quiet = onDashboard || phone || location.pathname.startsWith('/decisions')

  if (state.termin) return <div className="appointment-review-overlay" role="dialog" aria-modal="true" aria-label="Проверка термина">
    <AppointmentReview document={pendingToDocument(state.termin)} fingerprint={state.termin.fingerprint} match={state.termin.match} pendingId={state.termin.id} fileName="Ожидающий Termin"
      onApplied={() => void state.closeTermin(true)} onSaved={() => void state.closeTermin(false)} onSkip={() => void state.closeTermin(false)} />
  </div>
  if (onDashboard && !phone) return null
  const current = quiet ? undefined : state.open.find(needsAttention)
  const flash = phone ? null : state.flash
  const askPermission = prompt.show
  if (!current && !flash && !askPermission) return null
  return <ToastFrame labelledBy={current ? `decision-${current.id}` : flash ? `decision-${flash.id}` : 'operations-permission-heading'}>
    {askPermission ? <PermissionPrompt prompt={prompt} className={current ? 'operations-toast-permission operations-toast-permission-split' : 'operations-toast-permission'} /> : null}
    {current ? <DecisionRow item={current} openLink /> : null}
    {flash && flash.id !== current?.id ? <div className="operations-toast-flash">
      <DecisionRow item={flash} openLink />
      <button type="button" className="operations-toast-close" aria-label="Скрыть уведомление" title="Скрыть уведомление" onClick={state.dismissFlash}><X className="h-4 w-4" aria-hidden="true" /></button>
    </div> : null}
  </ToastFrame>
}

function ToastFrame({ labelledBy, children }: { labelledBy: string; children: ReactNode }) {
  const [place, setPlace] = useState<{ top: number; right: number } | null>(null)
  useEffect(() => {
    let frame = 0
    const measure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const bar = document.querySelector('.map-action-dock .map-action-bar')?.getBoundingClientRect() ?? null
        const panel = document.querySelector('.map-action-dock .map-action-body')?.getBoundingClientRect() ?? null
        const next = toastPlace(bar, panel, document.documentElement.clientWidth)
        setPlace((old) => old?.top === next?.top && old?.right === next?.right ? old : next)
      })
    }
    measure()
    // The buttons come and go with the page and the panel opens and closes under them.
    const observer = new MutationObserver(measure)
    observer.observe(document.body, { childList: true, subtree: true })
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => { cancelAnimationFrame(frame); observer.disconnect(); window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true) }
  }, [])
  const style = place ? { '--toast-top': `${place.top}px`, '--toast-right': `${place.right}px` } as CSSProperties : undefined
  return <aside role="dialog" aria-labelledby={labelledBy} className="operations-toast" style={style}>{children}</aside>
}

/** Webfleet's fresh GPS puts the truck outside the stop's zone although the driver marked it. */
function driverMarkAway(payloadJson?: string | null) {
  try { return (JSON.parse(payloadJson ?? '{}') as { gps?: { status?: string } }).gps?.status === 'AWAY' } catch { return false }
}
