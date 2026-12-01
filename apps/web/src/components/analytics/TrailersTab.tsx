import { useCallback } from 'react'
import { Link } from 'react-router-dom'
import { DataTable } from '../DataTable'
import { EmptyState, ErrorState, LoadingState } from '../States'
import { usePolling } from '../../hooks/usePolling'
import { analyticsApi, downloadAnalyticsExcel, formatBerlinDate, type AnalyticsPeriod } from '../../lib/analytics'
import { PeriodPicker } from './PeriodPicker'

const tours = (count: number) => `${count} ${count % 10 === 1 && count % 100 !== 11 ? 'тур' : [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? 'тура' : 'туров'}`

/** Our GÖ-FX trailers in the period, from the tours: how often, on how many days and behind which trucks (owner, 30.11.2026). */
export function TrailersTab({ period, onPeriod }: { period: AnalyticsPeriod; onPeriod: (period: AnalyticsPeriod) => void }) {
  const fetcher = useCallback(() => analyticsApi.trailers(period), [period])
  const { data, error, loading, refetch } = usePolling(fetcher, 0, true, `${period.from}|${period.to}`)
  return <section aria-labelledby="analytics-trailers" className="space-y-3">
    <div className="analytics-head">
      <div>
        <h3 id="analytics-trailers" className="section-title">Трейлеры GÖ-FX</h3>
        <p className="analytics-hint">По прицепу, записанному в Auftrag и туре. Учитываются только номера GÖ-FX.</p>
      </div>
      <PeriodPicker period={period} onChange={onPeriod} onDownload={() => downloadAnalyticsExcel('trailers', period, 'Трейлеры')} />
    </div>
    {loading && !data ? <LoadingState label="Считаю трейлеры" /> : null}
    {error && !data ? <ErrorState error={error} onRetry={refetch} /> : null}
    {data ? <>
      <dl className="stat-row">
        <div className="stat-tile"><dt>Трейлеров в работе</dt><dd>{data.trailers.length}</dd><span>{data.idle.length ? `${data.idle.length} без туров за период` : 'все ездили'}</span></div>
        <div className="stat-tile"><dt>Туров с GÖ-FX</dt><dd>{data.trailers.reduce((sum, item) => sum + item.tours, 0)}</dd><span>за период</span></div>
        <div className="stat-tile"><dt>Не в отчёте</dt><dd>{data.other.total}</dd><span>{data.other.withoutTrailer} без прицепа · {data.other.otherTrailer} с другим</span></div>
      </dl>
      {data.trailers.length ? <DataTable columns={['Трейлер', 'Туров', 'Дней в работе', 'Машины', 'Первый тур', 'Последний тур', 'Сейчас на']}>
        {data.trailers.map((item) => <tr key={item.trailer}>
          <td className="px-3 py-2 font-semibold tabular-nums whitespace-nowrap">{item.trailer}</td>
          <td className="px-3 py-2 text-sm tabular-nums">{item.tours}</td>
          <td className="px-3 py-2 text-sm tabular-nums">{item.days}</td>
          <td className="px-3 py-2 text-sm">
            {item.vehicles.map((vehicle, index) => <span key={vehicle.vehicleId}>{index ? ', ' : ''}
              <Link className="hover:underline tabular-nums" to={`/?vehicleId=${vehicle.vehicleId}`}>LKW {vehicle.vehicleNumber}</Link>
              <span className="analytics-muted"> · {tours(vehicle.tours)}</span>
            </span>)}
          </td>
          <td className="px-3 py-2 text-sm tabular-nums">{formatBerlinDate(item.firstAt)}</td>
          <td className="px-3 py-2 text-sm tabular-nums">{formatBerlinDate(item.lastAt)}</td>
          <td className="px-3 py-2 text-sm tabular-nums">{item.currentVehicle ? <Link className="hover:underline" to={`/?vehicleId=${item.currentVehicle.id}`}>LKW {item.currentVehicle.vehicleNumber}</Link> : '–'}</td>
        </tr>)}
      </DataTable> : <EmptyState label="За этот период нет туров с трейлером GÖ-FX. Проверьте, что в Auftrag или туре записан прицеп." />}
      {data.idle.length ? <details className="analytics-idle">
        <summary>Не ездили за период: {data.idle.length}</summary>
        <DataTable columns={['Трейлер', 'Последний тур', 'Последняя машина']}>
          {data.idle.map((item) => <tr key={item.trailer}>
            <td className="px-3 py-2 font-semibold tabular-nums">{item.trailer}</td>
            <td className="px-3 py-2 text-sm tabular-nums">{formatBerlinDate(item.lastAt)}</td>
            <td className="px-3 py-2 text-sm tabular-nums">LKW {item.lastVehicleNumber}</td>
          </tr>)}
        </DataTable>
      </details> : null}
    </> : null}
  </section>
}
