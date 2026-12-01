import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import { ErrorState, LoadingState } from '../States'
import { usePolling } from '../../hooks/usePolling'
import {
  analyticsApi, berlinDayTime, berlinTime, durationText, ROUTINE_KINDS, STOP_KIND_LABEL, STOP_REASON_LABEL, STOP_REASONS,
  type AnalyticsPeriod, type StopKind, type StopReason, type StopRecord, type StopTacho
} from '../../lib/analytics'
import { showsVehicle, type AnalyticsFilter } from './filter'
import { KindDot } from './KindDot'

/** Bars and legend: what needs a look first, the routine last; the daily rest is a number beside the bar, not part of it. */
const BAR_KINDS: StopKind[] = ['UNKNOWN', 'TRAFFIC', 'BREAK_LONG', 'WAITING', 'WORK', 'AT_STOP', 'BREAK']
const LEGEND_KINDS: StopKind[] = [...BAR_KINDS, 'DAILY_REST']
const KIND_VAR: Record<StopKind, string> = {
  UNKNOWN: 'var(--an-unknown)', TRAFFIC: 'var(--an-traffic)', BREAK_LONG: 'var(--an-break-long)', WAITING: 'var(--an-waiting)', WORK: 'var(--an-work)',
  AT_STOP: 'var(--an-at-stop)', BREAK: 'var(--an-break)', DAILY_REST: 'var(--an-rest)'
}
const TACHO: Array<[keyof StopTacho, string, string]> = [['breakSec', 'пауза', 'var(--an-break-long)'], ['restSec', 'отдых', 'var(--an-at-stop)'], ['workSec', 'работа', 'var(--an-work)'], ['waitSec', 'ожидание', 'var(--an-waiting)'], ['driveSec', 'вождение', 'var(--an-traffic)']]
/** 1 стоянка, 2 стоянки, 5 стоянок. */
const stopsText = (count: number) => `${count} ${count % 10 === 1 && count % 100 !== 11 ? 'стоянка' : [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? 'стоянки' : 'стоянок'}`
const SHORT_REASON: Record<StopReason, string> = { BREAKDOWN: 'поломка', FUEL: 'заправка', CHECK: 'контроль', WAITING_FOR_LOAD: 'ждёт груз', TRAFFIC: 'пробка', DRIVER_CHANGE: 'смена водителя', OTHER: 'другое' }

function tachoText(tacho: StopTacho) {
  const parts = TACHO.filter(([key]) => tacho[key] >= 60).map(([key, label]) => `${label} ${durationText(tacho[key])}`)
  return parts.length ? parts.join(' · ') : 'нет данных'
}

function Reasons({ stop, onSaved }: { stop: StopRecord; onSaved: () => void }) {
  const [reason, setReason] = useState<StopReason | null>(stop.reason)
  const [note, setNote] = useState(stop.reasonNote ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function save(next: StopReason | null, nextNote: string) {
    setBusy(true); setError(null)
    try {
      await analyticsApi.setStopReason(stop.id, { reason: next, note: next ? nextNote.trim() || null : null })
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не сохранено.')
      setReason(stop.reason); setNote(stop.reasonNote ?? '')
    } finally { setBusy(false) }
  }
  return <div className="analytics-stop-reasons" role="group" aria-label={`Причина стоянки LKW ${stop.vehicleNumber}`}>
    <span className="analytics-muted" style={{ fontSize: '.8125rem', marginRight: 4 }}>Причина:</span>
    {STOP_REASONS.map((item) => <button key={item} type="button" className="analytics-chip" aria-pressed={reason === item} disabled={busy} title={STOP_REASON_LABEL[item]}
      onClick={() => { const next = reason === item ? null : item; setReason(next); void save(next, note) }}>{SHORT_REASON[item]}</button>)}
    {reason ? <input className="field-input" style={{ minHeight: 32, width: 220, fontSize: '.8125rem' }} aria-label="Примечание к причине" placeholder="Примечание" maxLength={200} value={note} disabled={busy}
      onChange={(event) => setNote(event.target.value)}
      onBlur={() => { if (note.trim() !== (stop.reasonNote ?? '')) void save(reason, note) }}
      onKeyDown={(event) => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur() }} /> : null}
    {stop.reason && stop.reasonBy ? <span className="analytics-muted analytics-small">указал(а) {stop.reasonBy}{stop.reasonAt ? ` · ${berlinTime(stop.reasonAt)}` : ''}</span> : null}
    {error ? <span className="analytics-error" role="alert">{error}</span> : null}
  </div>
}

/** Why the trucks stood on the way, apart from the 45-minute break (owner, 30.11.2026). */
export function StopsTab({ period, filter }: { period: AnalyticsPeriod; filter: AnalyticsFilter }) {
  const [routine, setRoutine] = useState(false)
  const fetcher = useCallback(() => analyticsApi.stops(period), [period])
  const { data, error, loading, refetch } = usePolling(fetcher, 5 * 60_000, true, `${period.from}|${period.to}`)
  if (loading && !data) return <LoadingState label="Собираю стоянки" />
  if (error && !data) return <ErrorState error={error} onRetry={refetch} />
  if (!data) return null
  const stops = data.stops.filter((stop) => showsVehicle(filter, stop.vehicleNumber))
  const vehicles = data.vehicles.filter((row) => showsVehicle(filter, row.vehicleNumber))
  const sum = (kinds: StopKind[]) => stops.filter((stop) => kinds.includes(stop.kind)).reduce((total, stop) => total + stop.seconds, 0)
  const openUnknown = stops.filter((stop) => stop.kind === 'UNKNOWN' && !stop.reason).length
  const unknownCount = stops.filter((stop) => stop.kind === 'UNKNOWN').length
  const longBreaks = stops.filter((stop) => stop.kind === 'BREAK_LONG')
  const rank = (stop: StopRecord) => ROUTINE_KINDS.includes(stop.kind) ? 2 : stop.kind === 'UNKNOWN' && !stop.reason ? 0 : 1
  const list = stops.filter((stop) => routine || !ROUTINE_KINDS.includes(stop.kind)).sort((a, b) => rank(a) - rank(b) || b.startAt.localeCompare(a.startAt))
  const barTotals = vehicles.map((row) => BAR_KINDS.reduce((total, kind) => total + row.seconds[kind], 0))
  const scale = Math.max(3600, ...barTotals)
  const ticks = Math.max(1, Math.ceil(scale / 3600))
  return <div className="analytics">
    <dl className="analytics-kpis">
      <div className="analytics-kpi"><dt><KindDot kind={'UNKNOWN'} />Требует объяснения</dt><dd>{durationText(sum(['UNKNOWN']))}</dd><span>{unknownCount ? `${openUnknown} из ${unknownCount} без причины` : 'неизвестных стоянок нет'}</span></div>
      <div className="analytics-kpi"><dt><KindDot kind={'TRAFFIC'} />Пробки</dt><dd>{durationText(sum(['TRAFFIC']))}</dd><span>{stopsText(stops.filter((stop) => stop.kind === 'TRAFFIC').length)} · по GPS и тахографу</span></div>
      <div className="analytics-kpi"><dt><KindDot kind={'BREAK_LONG'} />Пауза дольше нужного</dt><dd>{durationText(sum(['BREAK_LONG']))}</dd><span>{longBreaks.length ? `на ${durationText(longBreaks.reduce((total, stop) => total + Math.max(0, stop.seconds - 45 * 60), 0))} дольше 45 минут` : 'все паузы в норме'}</span></div>
      <div className="analytics-kpi"><dt><KindDot kind={'WAITING'} />Ожидание и работа вне точек</dt><dd>{durationText(sum(['WAITING', 'WORK']))}</dd><span>{stopsText(stops.filter((stop) => stop.kind === 'WAITING' || stop.kind === 'WORK').length)} · по тахографу</span></div>
    </dl>

    <section className="analytics-card" aria-labelledby="stops-by-truck">
      <div className="analytics-card-head">
        <div>
          <h3 id="stops-by-truck">Сколько и почему стояли</h3>
          <p className="analytics-hint">Часы стоянок от 15 минут; суточный отдых — числом справа, чтобы не заслонял остальное</p>
        </div>
        <ul className="analytics-legend" aria-label="Обозначения">
          {LEGEND_KINDS.map((kind) => <li key={kind}><KindDot kind={kind} />{STOP_KIND_LABEL[kind]}</li>)}
        </ul>
      </div>
      {vehicles.length ? <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {vehicles.map((row) => {
          const parts = BAR_KINDS.filter((kind) => row.seconds[kind] > 0)
          return <div key={row.vehicleId} className="analytics-stack-row">
            <Link className="analytics-truck-button" to={`?${new URLSearchParams({ tab: 'search', type: 'vehicle', id: row.vehicleId, q: `LKW ${row.vehicleNumber}`, from: period.from, to: period.to }).toString()}`}>LKW {row.vehicleNumber}</Link>
            <div className="analytics-stack" role="img" aria-label={`LKW ${row.vehicleNumber}: ${parts.map((kind) => `${STOP_KIND_LABEL[kind]} ${durationText(row.seconds[kind])}`).join(', ') || 'нет стоянок'}`}>
              {parts.map((kind) => <i key={kind} title={`${STOP_KIND_LABEL[kind]} · ${durationText(row.seconds[kind])}`} style={{ width: `${(row.seconds[kind] / scale * 100).toFixed(2)}%`, background: KIND_VAR[kind] }} />)}
            </div>
            <span className="num analytics-right" style={{ fontSize: '.8125rem', color: 'var(--an-body)' }}>
              {durationText(parts.reduce((total, kind) => total + row.seconds[kind], 0))}
              {row.seconds.DAILY_REST ? <span style={{ display: 'block', fontSize: '.75rem', color: 'var(--an-muted)' }}>+ отдых {durationText(row.seconds.DAILY_REST)}</span> : null}
            </span>
          </div>
        })}
        <div className="analytics-stack-row" aria-hidden="true" style={{ fontSize: '.75rem', color: 'var(--an-muted)' }}>
          <span />
          <div className="num" style={{ display: 'flex', justifyContent: 'space-between' }}>{Array.from({ length: Math.min(ticks, 8) + 1 }, (_, index) => <span key={index}>{Math.round(index * ticks / Math.min(ticks, 8))} ч</span>)}</div>
          <span />
        </div>
      </div> : <p className="analytics-empty">{filter.key ? `По «${filter.query}» стоянок нет.` : 'За этот период стоянок нет. Они собираются по GPS Webfleet с выкладки этой версии и за 5 дней GPS до неё.'}</p>}
    </section>

    <section className="analytics-card" aria-labelledby="stops-list">
      <div className="analytics-card-head">
        <div>
          <h3 id="stops-list">Стоянки за период</h3>
          <p className="analytics-hint">Сначала те, что требуют объяснения. Причину пишет тот, кто ведёт машину</p>
        </div>
        <label className="analytics-check"><input type="checkbox" checked={routine} onChange={(event) => setRoutine(event.target.checked)} />Показать паузы 45 мин, суточный отдых и точки Auftrag</label>
      </div>
      {list.length ? <ol className="analytics-stop-list" aria-label="Стоянки за период">
        {list.map((stop) => <li key={stop.id} className={stop.kind === 'UNKNOWN' && !stop.reason ? 'analytics-stop analytics-stop-open' : 'analytics-stop'}>
          <div className="analytics-stop-main">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <Link className="analytics-truck-button" to={`?${new URLSearchParams({ tab: 'search', type: 'vehicle', id: stop.vehicleId, q: `LKW ${stop.vehicleNumber}`, from: period.from, to: period.to }).toString()}`}>LKW {stop.vehicleNumber}</Link>
              <span className="num analytics-muted" style={{ fontSize: '.8125rem' }}>{berlinDayTime(stop.startAt)} – {stop.open ? 'стоит' : berlinTime(stop.endAt)}</span>
            </div>
            <span className="num" style={{ fontSize: '.9375rem', fontWeight: 700 }}>{durationText(stop.seconds)}</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 600 }}><KindDot kind={stop.kind} />{STOP_KIND_LABEL[stop.kind]}{stop.orderNumber ? <span className="analytics-muted analytics-small" style={{ fontWeight: 400 }}>· {stop.orderNumber}</span> : null}</span>
            <span className="analytics-stop-place" title={`${stop.latitude.toFixed(5)}, ${stop.longitude.toFixed(5)}`}>{stop.placeKind ? <b>{stop.placeKind} · </b> : null}{stop.place ?? `${stop.latitude.toFixed(4)}, ${stop.longitude.toFixed(4)}`}</span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div className="analytics-tacho" aria-hidden="true">{TACHO.filter(([key]) => stop.tacho[key] > 0).map(([key, , color]) => <i key={key} style={{ width: `${Math.min(100, stop.tacho[key] / Math.max(1, stop.seconds) * 100).toFixed(1)}%`, background: color }} />)}</div>
              <span className="analytics-small" style={{ color: 'var(--an-body)' }}>Тахограф: {tachoText(stop.tacho)}</span>
            </div>
          </div>
          {ROUTINE_KINDS.includes(stop.kind) ? null : <Reasons key={`${stop.id}|${stop.reason ?? ''}|${stop.reasonNote ?? ''}`} stop={stop} onSaved={() => void refetch()} />}
        </li>)}
      </ol> : <p className="analytics-empty">{stops.length ? 'Только паузы 45 мин, отдых и точки Auftrag — поставьте галочку выше, чтобы их увидеть.' : 'Стоянок нет.'}</p>}
      {data.truncated ? <p className="analytics-hint">Показаны 2000 последних стоянок. Сузьте период или найдите машину поиском.</p> : null}
    </section>
  </div>
}
