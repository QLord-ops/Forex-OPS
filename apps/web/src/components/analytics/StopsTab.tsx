import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import { EmptyState, ErrorState, LoadingState } from '../States'
import { usePolling } from '../../hooks/usePolling'
import {
  analyticsApi, downloadAnalyticsExcel, ROUTINE_KINDS, STOP_KIND_LABEL, STOP_KINDS, STOP_REASON_LABEL, STOP_REASONS,
  type AnalyticsPeriod, type StopKind, type StopReason, type StopRecord, type StopTacho
} from '../../lib/analytics'
import { formatDurationMinutes } from '../../lib/format'
import { PeriodPicker } from './PeriodPicker'

const BERLIN = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
const BERLIN_TIME = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' })
const minutes = (seconds: number) => formatDurationMinutes(seconds / 60)
/** Columns of the per-truck summary: what needs a look first, the routine last. */
const SUMMARY_KINDS: StopKind[] = ['UNKNOWN', 'TRAFFIC', 'BREAK_LONG', 'WAITING', 'WORK', 'BREAK', 'DAILY_REST', 'AT_STOP']
const TACHO_LABEL: Array<[keyof StopTacho, string]> = [['breakSec', 'пауза'], ['restSec', 'отдых'], ['workSec', 'работа'], ['waitSec', 'ожидание'], ['driveSec', 'вождение']]

function tachoText(tacho: StopTacho) {
  const parts = TACHO_LABEL.filter(([key]) => tacho[key] >= 60).map(([key, label]) => `${label} ${minutes(tacho[key])}`)
  return parts.length ? parts.join(' · ') : 'нет данных'
}

function ReasonCell({ stop, onSaved }: { stop: StopRecord; onSaved: () => void }) {
  const [reason, setReason] = useState<StopReason | ''>(stop.reason ?? '')
  const [note, setNote] = useState(stop.reasonNote ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function save(next: StopReason | '', nextNote: string) {
    setBusy(true); setError(null)
    try {
      await analyticsApi.setStopReason(stop.id, { reason: next || null, note: next ? nextNote.trim() || null : null })
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не сохранено.')
      setReason(stop.reason ?? ''); setNote(stop.reasonNote ?? '')
    } finally { setBusy(false) }
  }
  return <div className="analytics-reason">
    <select className="field-input" aria-label={`Причина стоянки LKW ${stop.vehicleNumber}`} value={reason} disabled={busy}
      onChange={(event) => { const next = event.target.value as StopReason | ''; setReason(next); void save(next, note) }}>
      <option value="">— не указана</option>
      {STOP_REASONS.map((item) => <option key={item} value={item}>{STOP_REASON_LABEL[item]}</option>)}
    </select>
    {reason ? <input className="field-input" aria-label="Примечание к причине" placeholder="Примечание" maxLength={200} value={note} disabled={busy}
      onChange={(event) => setNote(event.target.value)}
      onBlur={() => { if (note.trim() !== (stop.reasonNote ?? '')) void save(reason, note) }}
      onKeyDown={(event) => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur() }} /> : null}
    {stop.reasonBy && stop.reason ? <span className="analytics-muted analytics-small">{stop.reasonBy}</span> : null}
    {error ? <span className="analytics-error" role="alert">{error}</span> : null}
  </div>
}

/** Why the trucks stood on the way, apart from the 45-minute break (owner, 30.11.2026). */
export function StopsTab({ period, onPeriod }: { period: AnalyticsPeriod; onPeriod: (period: AnalyticsPeriod) => void }) {
  const [vehicleId, setVehicleId] = useState('')
  const [routine, setRoutine] = useState(false)
  const fetcher = useCallback(() => analyticsApi.stops(period, vehicleId || undefined), [period, vehicleId])
  const { data, error, loading, refetch } = usePolling(fetcher, 5 * 60_000, true, `${period.from}|${period.to}|${vehicleId}`)
  const list = data?.stops.filter((stop) => routine || !ROUTINE_KINDS.includes(stop.kind)) ?? []
  const attention = data ? STOP_KINDS.filter((kind) => !ROUTINE_KINDS.includes(kind)).reduce((sum, kind) => sum + data.totals[kind], 0) : 0
  return <section aria-labelledby="analytics-stops" className="space-y-3">
    <div className="analytics-head">
      <div>
        <h3 id="analytics-stops" className="section-title">Стоянки в пути</h3>
        <p className="analytics-hint">Стоянки от 15 минут по GPS Webfleet. Почему — по тахографу, точкам Auftrag, длине стоянки и пробкам; у «неизвестно» причину дописывает диспетчер.</p>
      </div>
      <PeriodPicker period={period} onChange={onPeriod} onDownload={() => downloadAnalyticsExcel('stops', period, 'Стоянки')} />
    </div>
    {loading && !data ? <LoadingState label="Собираю стоянки" /> : null}
    {error && !data ? <ErrorState error={error} onRetry={refetch} /> : null}
    {data ? <>
      <dl className="stat-row">
        <div className="stat-tile"><dt>Не пауза и не отдых</dt><dd className="tabular-nums">{minutes(attention)}</dd><span>неизвестно, пробки, ожидание, работа, длинные паузы</span></div>
        <div className="stat-tile"><dt>Неизвестно</dt><dd className="tabular-nums">{minutes(data.totals.UNKNOWN)}</dd><span>{data.stops.filter((stop) => stop.kind === 'UNKNOWN' && !stop.reason).length} без причины</span></div>
        <div className="stat-tile"><dt>Пробки</dt><dd className="tabular-nums">{minutes(data.totals.TRAFFIC)}</dd><span>по GPS и тахографу</span></div>
        <div className="stat-tile"><dt>Паузы дольше нужного</dt><dd className="tabular-nums">{minutes(data.totals.BREAK_LONG)}</dd><span>пауза по тахографу больше 75 мин</span></div>
      </dl>
      {data.vehicles.length ? <div className="work-surface overflow-x-auto">
        <table className="data-table analytics-grid">
          <caption className="sr-only">Сколько каждая машина стояла по причинам</caption>
          <thead><tr>
            <th scope="col" className="analytics-sticky">Машина</th>
            <th scope="col" className="analytics-km">Стоянок</th>
            {SUMMARY_KINDS.map((kind) => <th key={kind} scope="col" className="analytics-km">{STOP_KIND_LABEL[kind]}</th>)}
          </tr></thead>
          <tbody>
            {data.vehicles.map((row) => <tr key={row.vehicleId}>
              <th scope="row" className="analytics-sticky"><button type="button" className="analytics-link tabular-nums" onClick={() => setVehicleId(vehicleId === row.vehicleId ? '' : row.vehicleId)} aria-pressed={vehicleId === row.vehicleId}>LKW {row.vehicleNumber}</button></th>
              <td className="analytics-km">{row.count}</td>
              {SUMMARY_KINDS.map((kind) => <td key={kind} className={row.seconds[kind] ? 'analytics-km' : 'analytics-km analytics-muted'}>{row.seconds[kind] ? minutes(row.seconds[kind]) : '–'}</td>)}
            </tr>)}
          </tbody>
        </table>
      </div> : null}
      <div className="analytics-filters">
        <label className="analytics-check"><input type="checkbox" checked={routine} onChange={(event) => setRoutine(event.target.checked)} />Показать паузы 45 мин, суточный отдых и точки Auftrag</label>
        {vehicleId ? <button type="button" className="secondary-button" onClick={() => setVehicleId('')}>Все машины</button> : null}
      </div>
      {list.length ? <div className="work-surface overflow-x-auto">
        <table className="data-table analytics-grid analytics-stops">
          <caption className="sr-only">Стоянки за период</caption>
          <thead><tr>
            <th scope="col">Машина</th><th scope="col">Когда</th><th scope="col" className="analytics-km">Длилась</th><th scope="col">Почему</th>
            <th scope="col">Место</th><th scope="col">Тахограф</th><th scope="col">Причина диспетчера</th>
          </tr></thead>
          <tbody>
            {list.map((stop) => <tr key={stop.id}>
              <td><Link className="hover:underline tabular-nums font-semibold" to={`/?vehicleId=${stop.vehicleId}`}>LKW {stop.vehicleNumber}</Link></td>
              <td className="tabular-nums">{BERLIN.format(new Date(stop.startAt)).replace(',', '')} – {stop.open ? 'стоит' : BERLIN_TIME.format(new Date(stop.endAt))}</td>
              <td className="analytics-km">{minutes(stop.seconds)}</td>
              <td><span className={`analytics-kind analytics-kind-${stop.kind.toLowerCase()}`}>{STOP_KIND_LABEL[stop.kind]}</span>{stop.orderNumber ? <span className="analytics-muted analytics-small"> · {stop.orderNumber}</span> : null}</td>
              <td className="analytics-place" title={`${stop.latitude.toFixed(5)}, ${stop.longitude.toFixed(5)}`}>{stop.placeKind ? <strong>{stop.placeKind} · </strong> : null}{stop.place ?? `${stop.latitude.toFixed(4)}, ${stop.longitude.toFixed(4)}`}</td>
              <td className="analytics-small">{tachoText(stop.tacho)}</td>
              <td>{ROUTINE_KINDS.includes(stop.kind) ? <span className="analytics-muted">–</span> : <ReasonCell key={`${stop.id}|${stop.reason ?? ''}|${stop.reasonNote ?? ''}`} stop={stop} onSaved={() => void refetch()} />}</td>
            </tr>)}
          </tbody>
        </table>
      </div> : <EmptyState label={data.stops.length ? 'Только паузы 45 мин, отдых и точки Auftrag. Поставьте галочку выше, чтобы их увидеть.' : 'За этот период стоянок нет. Они собираются по GPS Webfleet с выкладки этой версии и за 5 дней GPS до неё.'} />}
      {data.truncated ? <p className="analytics-hint">Показаны 2000 последних стоянок. Сузьте период или выберите машину в таблице выше.</p> : null}
    </> : null}
  </section>
}
