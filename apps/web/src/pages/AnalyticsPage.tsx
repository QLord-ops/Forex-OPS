import { Link, useSearchParams } from 'react-router-dom'

import { DistanceTab } from '../components/analytics/DistanceTab'
import { StopsTab } from '../components/analytics/StopsTab'
import { TrailersTab } from '../components/analytics/TrailersTab'
import '../components/analytics/analytics.css'
import { DataTable } from '../components/DataTable'
import { EmptyState, ErrorState, LoadingState } from '../components/States'
import { usePolling } from '../hooks/usePolling'
import { defaultPeriod, type AnalyticsPeriod } from '../lib/analytics'
import { api } from '../lib/api'
import { getDwellMinutes, matchesFleetFilter, terminToday, vehicleStatus } from '../lib/fleet-status'
import { formatDurationMinutes, formatTime, shortAddress } from '../lib/format'
import { terminOf } from '../lib/tours'
import { HistoryPage } from './HistoryPage'

const TABS = [
  { id: 'summary', label: 'Сводка' },
  { id: 'distance', label: 'Пробег' },
  { id: 'stops', label: 'Стоянки' },
  { id: 'trailers', label: 'Трейлеры' }
] as const
type TabId = (typeof TABS)[number]['id']
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** Today's fleet, and the boss's reports over a period (owner, 30.11.2026). The tab and the period live in the address. */
export function AnalyticsPage() {
  const [params, setParams] = useSearchParams()
  const tab: TabId = TABS.find((item) => item.id === params.get('tab'))?.id ?? 'summary'
  const fallback = defaultPeriod()
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  const period: AnalyticsPeriod = DAY.test(from) && DAY.test(to) && from <= to ? { from, to } : fallback
  const update = (next: Record<string, string>) => setParams((current) => {
    const merged = new URLSearchParams(current)
    for (const [key, value] of Object.entries(next)) merged.set(key, value)
    return merged
  }, { replace: true })
  return (
    <div className="space-y-4">
      <div className="page-header">
        <div className="min-w-0">
          <h2 className="page-title">Аналитика</h2>
          <p className="page-subtitle">{tab === 'summary' ? 'Парк сейчас, опоздания и история событий' : 'Отчёты за период, дни по Берлину'}</p>
        </div>
      </div>
      <div className="analytics-tabs" role="tablist" aria-label="Разделы аналитики">
        {TABS.map((item) => <button key={item.id} type="button" role="tab" id={`analytics-tab-${item.id}`} aria-selected={tab === item.id} aria-controls="analytics-panel"
          className={tab === item.id ? 'analytics-tab analytics-tab-active' : 'analytics-tab'} onClick={() => update({ tab: item.id })}>{item.label}</button>)}
      </div>
      <div id="analytics-panel" role="tabpanel" aria-labelledby={`analytics-tab-${tab}`}>
        {tab === 'summary' ? <FleetSummary /> : null}
        {tab === 'distance' ? <DistanceTab period={period} onPeriod={(next) => update({ from: next.from, to: next.to })} /> : null}
        {tab === 'stops' ? <StopsTab period={period} onPeriod={(next) => update({ from: next.from, to: next.to })} /> : null}
        {tab === 'trailers' ? <TrailersTab period={period} onPeriod={(next) => update({ from: next.from, to: next.to })} /> : null}
      </div>
    </div>
  )
}

/** Today's fleet in figures, then the delays and the event history. Everything comes from the dashboard data. */
function FleetSummary() {
  const { data, error, loading, refetch } = usePolling(api.dashboard, 60_000)
  if (loading && !data) return <LoadingState label="Аналитика загружается" />
  if (error && !data) return <ErrorState error={error} onRetry={refetch} />
  const rows = data?.vehicles ?? []
  const late = rows.filter((row) => vehicleStatus(row).tone === 'late').sort((a, b) => (b.delayMinutes ?? 0) - (a.delayMinutes ?? 0))
  const longStops = rows.filter((row) => getDwellMinutes(row) > 60)
  const stats = [
    { label: 'Машин в парке', value: rows.length, note: `${rows.filter((row) => matchesFleetFilter(row, 'IDLE')).length} без тура` },
    { label: 'В пути', value: rows.filter((row) => matchesFleetFilter(row, 'MOVING')).length, note: 'по Webfleet и расчёту' },
    { label: 'На точке', value: rows.filter((row) => matchesFleetFilter(row, 'AT_STOP')).length, note: `${longStops.length} дольше часа` },
    { label: 'Termin сегодня', value: rows.filter((row) => terminToday(row)).length, note: `${rows.filter((row) => terminOf(row.tour)).length} всего с Termin` },
    { label: 'Опаздывают', value: late.length, note: late.length ? `до ${formatDurationMinutes(late[0]?.delayMinutes ?? 0)}` : 'опозданий нет' }
  ]
  return (
    <div className="space-y-6">
      <div className="analytics-head">
        <p className="analytics-hint">Обновлено {formatTime(data?.generatedAt ?? new Date().toISOString())}</p>
        <Link className="secondary-button" to="/alerts">Предупреждения по срокам</Link>
      </div>
      <dl className="stat-row">
        {stats.map((item) => <div key={item.label} className="stat-tile"><dt>{item.label}</dt><dd>{item.value}</dd><span>{item.note}</span></div>)}
      </dl>
      <section aria-labelledby="analytics-late" className="space-y-3">
        <h3 id="analytics-late" className="section-title">Опоздания сейчас</h3>
        {late.length ? <DataTable columns={['Машина', 'Auftrag', 'Куда', 'Termin', 'ETA', 'Опоздание']}>
          {late.map((row) => {
            const termin = terminOf(row.tour)
            return <tr key={row.vehicle.id}>
              <td className="px-3 py-2 font-semibold tabular-nums"><Link className="hover:underline" to={`/?vehicleId=${row.vehicle.id}`}>LKW {row.vehicle.vehicleNumber}</Link></td>
              <td className="px-3 py-2 text-sm">{row.tour?.orderNumber ?? '–'}</td>
              <td className="px-3 py-2 text-sm">{shortAddress(row.to)}</td>
              <td className="px-3 py-2 text-sm tabular-nums">{termin?.label.replace(/^Termin /, '') ?? '–'}</td>
              <td className="px-3 py-2 text-sm tabular-nums">{row.eta ? formatTime(row.eta) : '–'}</td>
              <td className="px-3 py-2 text-sm font-semibold text-red-700 tabular-nums">+{formatDurationMinutes(row.delayMinutes ?? 0)}</td>
            </tr>
          })}
        </DataTable> : <EmptyState label="Сейчас никто не опаздывает." />}
      </section>
      <HistoryPage />
    </div>
  )
}
