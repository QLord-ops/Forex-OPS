import { useCallback } from 'react'
import { Link } from 'react-router-dom'
import { EmptyState, ErrorState, LoadingState } from '../States'
import { usePolling } from '../../hooks/usePolling'
import { analyticsApi, berlinDayKey, downloadAnalyticsExcel, type AnalyticsPeriod, type DistanceCell } from '../../lib/analytics'
import { formatTime } from '../../lib/format'
import { PeriodPicker } from './PeriodPicker'

const WEEKDAY = new Intl.DateTimeFormat('ru-RU', { weekday: 'short', timeZone: 'UTC' })
const dayHead = (day: string) => ({ date: `${day.slice(8, 10)}.${day.slice(5, 7)}`, weekday: WEEKDAY.format(new Date(`${day}T12:00:00Z`)) })
const km = (value: number) => Math.round(value).toLocaleString('ru-RU')

function Cell({ cell }: { cell: DistanceCell | undefined }) {
  if (!cell) return <td className="analytics-km analytics-muted" title="Нет данных Webfleet">–</td>
  const approx = cell.source === 'TRIPS'
  return <td className={cell.km > 0 ? 'analytics-km' : 'analytics-km analytics-muted'} title={approx ? 'По поездкам Webfleet: одометр не пришёл' : 'По одометру Webfleet'}>
    {approx ? '≈ ' : ''}{km(cell.km)}
  </td>
}

/** Kilometres per truck and Berlin day in the period, from the Webfleet odometer (owner, 30.11.2026). */
export function DistanceTab({ period, onPeriod }: { period: AnalyticsPeriod; onPeriod: (period: AnalyticsPeriod) => void }) {
  const fetcher = useCallback(() => analyticsApi.distance(period), [period])
  const { data, error, loading, refetch } = usePolling(fetcher, 5 * 60_000, true, `${period.from}|${period.to}`)
  const today = berlinDayKey()
  const withData = data?.vehicles.filter((row) => row.drivingDays > 0) ?? []
  const drivingDays = withData.reduce((sum, row) => sum + row.drivingDays, 0)
  return <section aria-labelledby="analytics-distance" className="space-y-3">
    <div className="analytics-head">
      <div>
        <h3 id="analytics-distance" className="section-title">Пробег по дням</h3>
        <p className="analytics-hint">Км за день по Берлину, по одометру Webfleet. «≈» — по поездкам Webfleet, если одометр не пришёл.{data?.todayAsOf ? ` Сегодня — на ${formatTime(data.todayAsOf)}.` : ''}</p>
      </div>
      <PeriodPicker period={period} onChange={onPeriod} onDownload={() => downloadAnalyticsExcel('distance', period, 'Пробег')} />
    </div>
    {loading && !data ? <LoadingState label="Считаю пробег" /> : null}
    {error && !data ? <ErrorState error={error} onRetry={refetch} /> : null}
    {data ? <>
      <dl className="stat-row">
        <div className="stat-tile"><dt>Весь парк</dt><dd className="tabular-nums">{km(data.totals.km)} км</dd><span>за период</span></div>
        <div className="stat-tile"><dt>Машин в пути</dt><dd>{withData.length}</dd><span>из {data.vehicles.length} с данными</span></div>
        <div className="stat-tile"><dt>Ø за день в пути</dt><dd className="tabular-nums">{drivingDays ? `${km(data.totals.km / drivingDays)} км` : '–'}</dd><span>на машину</span></div>
      </dl>
      {data.vehicles.length ? <div className="work-surface overflow-x-auto">
        <table className="data-table analytics-grid">
          <thead>
            <tr>
              <th scope="col" className="analytics-sticky">Машина</th>
              {data.days.map((day) => { const head = dayHead(day); return <th key={day} scope="col" className={day === today ? 'analytics-km analytics-today' : 'analytics-km'}><span>{head.date}</span><span className="analytics-weekday">{head.weekday}</span></th> })}
              <th scope="col" className="analytics-km">Итого</th>
              <th scope="col" className="analytics-km">Ø в пути</th>
            </tr>
          </thead>
          <tbody>
            {data.vehicles.map((row) => <tr key={row.vehicleId}>
              <th scope="row" className="analytics-sticky"><Link className="hover:underline tabular-nums" to={`/?vehicleId=${row.vehicleId}`}>LKW {row.vehicleNumber}</Link></th>
              {data.days.map((day) => <Cell key={day} cell={row.days[day]} />)}
              <td className="analytics-km analytics-strong">{km(row.totalKm)}</td>
              <td className="analytics-km">{row.averageKm !== null ? km(row.averageKm) : '–'}</td>
            </tr>)}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" className="analytics-sticky">Весь парк</th>
              {data.days.map((day) => <td key={day} className="analytics-km analytics-strong">{km(data.totals.byDay[day] ?? 0)}</td>)}
              <td className="analytics-km analytics-strong">{km(data.totals.km)}</td>
              <td className="analytics-km" />
            </tr>
          </tfoot>
        </table>
      </div> : <EmptyState label="За этот период пробега нет. Он считается по Webfleet с выкладки этой версии и за 5 дней GPS до неё." />}
    </> : null}
  </section>
}
