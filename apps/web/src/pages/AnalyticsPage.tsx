import { Search, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'

import { DistanceTab } from '../components/analytics/DistanceTab'
import { filterOf } from '../components/analytics/filter'
import { PeriodPicker } from '../components/analytics/PeriodPicker'
import { SearchTab } from '../components/analytics/SearchTab'
import { StopsTab } from '../components/analytics/StopsTab'
import { TrailersTab } from '../components/analytics/TrailersTab'
import '../components/analytics/analytics.css'
import { DataTable } from '../components/DataTable'
import { EmptyState, ErrorState, LoadingState } from '../components/States'
import { usePolling } from '../hooks/usePolling'
import { analyticsApi, defaultPeriod, downloadAnalyticsExcel, searchKey, type AnalyticsPeriod, type SearchResult, type SearchType } from '../lib/analytics'
import { api } from '../lib/api'
import { getDwellMinutes, matchesFleetFilter, terminToday, vehicleStatus } from '../lib/fleet-status'
import { formatDurationMinutes, formatTime, shortAddress } from '../lib/format'
import { terminOf } from '../lib/tours'
import { HistoryPage } from './HistoryPage'

const TABS = [
  { id: 'summary', label: 'Сводка' },
  { id: 'distance', label: 'Пробег' },
  { id: 'stops', label: 'Стоянки' },
  { id: 'trailers', label: 'Трейлеры' },
  { id: 'search', label: 'Поиск' }
] as const
type TabId = (typeof TABS)[number]['id']
const DAY = /^\d{4}-\d{2}-\d{2}$/
const EXCEL: Partial<Record<TabId, ['distance' | 'stops' | 'trailers', string]>> = { distance: ['distance', 'Пробег'], stops: ['stops', 'Стоянки'], trailers: ['trailers', 'Трейлеры'] }
const SUBTITLE: Record<TabId, string> = {
  summary: 'Парк сейчас, опоздания и история событий',
  distance: 'Км машин по дням, по одометру Webfleet · дни по Берлину',
  stops: 'Стоянки от 15 минут по GPS Webfleet и почему машина стояла',
  trailers: 'Прицепы по Auftrag и туру: наши GÖ-FX и все другие',
  search: 'Вся статистика одной машины, одного Auftrag или трейлера за период'
}
const TYPES: SearchType[] = ['vehicle', 'tour', 'trailer']

/**
 * Today's fleet, and the boss's reports over a period with a search by truck, Auftrag or trailer (owner, 30.11.2026;
 * Claude Design «OPS Аналитика — редизайн»). The tab, the period and the search live in the address.
 */
export function AnalyticsPage() {
  const [params, setParams] = useSearchParams()
  const tab: TabId = TABS.find((item) => item.id === params.get('tab'))?.id ?? 'summary'
  const fallback = defaultPeriod()
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  const period: AnalyticsPeriod = DAY.test(from) && DAY.test(to) && from <= to ? { from, to } : fallback
  const query = params.get('q') ?? ''
  const selectedType = TYPES.find((type) => type === params.get('type')) ?? null
  const selectedId = params.get('id')
  const update = (next: Record<string, string | null>) => setParams((current) => {
    const merged = new URLSearchParams(current)
    for (const [key, value] of Object.entries(next)) { if (value === null || value === '') merged.delete(key); else merged.set(key, value) }
    return merged
  }, { replace: true })
  const [text, setText] = useState(query)
  const [results, setResults] = useState<SearchResult[]>([])
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => { setText(query) }, [query])
  useEffect(() => {
    if (text === query) return
    const timer = window.setTimeout(() => update(tab === 'search' ? { q: text || null, type: null, id: null } : { q: text || null }), 250)
    return () => window.clearTimeout(timer)
  // The address follows the typing; `update` and `tab` are read at the moment the pause ends.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text])
  useEffect(() => {
    if (!searchKey(query)) { setResults([]); return }
    let stale = false
    analyticsApi.search(query).then((answer) => { if (!stale) setResults(Array.isArray(answer.results) ? answer.results : []) }).catch(() => { if (!stale) setResults([]) })
    return () => { stale = true }
  }, [query])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (!inputRef.current) return
      event.preventDefault()
      inputRef.current.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const filter = filterOf(query, results)
  const onPeriod = (next: AnalyticsPeriod) => update({ from: next.from, to: next.to })
  const excel = EXCEL[tab]
  const linkTo = (item: SearchResult) => `?${new URLSearchParams({ tab: 'search', type: item.type, id: item.id, q: item.label, from: period.from, to: period.to }).toString()}`
  const select = (type: SearchType, id: string, label: string) => update({ tab: 'search', type, id, q: label })
  return (
    <div className="analytics">
      <div className="analytics-top">
        <div className="min-w-0">
          <h2>Аналитика</h2>
          <p>{SUBTITLE[tab]}</p>
        </div>
        {tab !== 'summary' ? <div className="analytics-tools">
          {tab !== 'search' ? <label className="analytics-search">
            <Search className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">Поиск по машине, Auftrag или трейлеру</span>
            <input ref={inputRef} type="search" value={text} placeholder="LKW, Auftrag или трейлер" onChange={(event) => setText(event.target.value)} />
            {text ? <button type="button" className="analytics-icon-button" aria-label="Очистить поиск" onClick={() => setText('')}><X className="h-4 w-4" aria-hidden="true" /></button> : <kbd>/</kbd>}
          </label> : null}
          <PeriodPicker period={period} onChange={onPeriod} onDownload={excel ? () => downloadAnalyticsExcel(excel[0], period, excel[1]) : undefined} />
        </div> : null}
      </div>
      {tab !== 'summary' && tab !== 'search' && filter.key ? <div className="analytics-matches" role="status">
        <span>{results.length ? `Найдено ${results.length} — в отчёте только найденное:` : `По «${query}» ничего не нашлось среди машин, Auftrag и трейлеров GÖ-FX.`}</span>
        {results.slice(0, 4).map((item) => <Link key={`${item.type}-${item.id}`} className="analytics-match" to={linkTo(item)}>
          {item.type === 'tour' ? `Auftrag ${item.label}` : item.label}<span>{item.type === 'vehicle' ? 'машина' : item.type === 'tour' ? `тур LKW ${item.vehicleNumber}` : 'трейлер'} · вся статистика</span>
        </Link>)}
      </div> : null}
      <div className="analytics-tabs" role="tablist" aria-label="Разделы аналитики">
        {TABS.map((item) => <button key={item.id} type="button" role="tab" id={`analytics-tab-${item.id}`} aria-selected={tab === item.id} aria-controls="analytics-panel"
          className={`analytics-tab${tab === item.id ? ' analytics-tab-active' : ''}${item.id === 'search' ? ' analytics-tab-search' : ''}`} onClick={() => update({ tab: item.id })}>
          {item.id === 'search' ? <Search className="h-4 w-4" aria-hidden="true" /> : null}{item.label}
        </button>)}
      </div>
      <div id="analytics-panel" role="tabpanel" aria-labelledby={`analytics-tab-${tab}`} className="analytics">
        {tab === 'summary' ? <FleetSummary /> : null}
        {tab === 'distance' ? <DistanceTab period={period} filter={filter} /> : null}
        {tab === 'stops' ? <StopsTab period={period} filter={filter} /> : null}
        {tab === 'trailers' ? <TrailersTab period={period} filter={filter} /> : null}
        {tab === 'search' ? <SearchTab period={period} text={text} onText={setText} results={results} query={query}
          selected={selectedType && selectedId ? { type: selectedType, id: selectedId } : null} onSelect={select} /> : null}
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
      <div className="analytics-card-head">
        <p className="analytics-hint">Обновлено {formatTime(data?.generatedAt ?? new Date().toISOString())}</p>
        <Link className="secondary-button" to="/alerts">Предупреждения по срокам</Link>
      </div>
      <dl className="analytics-kpis">
        {stats.map((item) => <div key={item.label} className="analytics-kpi"><dt>{item.label}</dt><dd>{item.value}</dd><span>{item.note}</span></div>)}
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
