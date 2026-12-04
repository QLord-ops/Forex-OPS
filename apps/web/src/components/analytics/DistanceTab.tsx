import { useCallback } from 'react'
import { Link } from 'react-router-dom'
import { ErrorState, LoadingState } from '../States'
import { usePolling } from '../../hooks/usePolling'
import { analyticsApi, berlinDayKey, type AnalyticsPeriod, type DistanceCell, type DistanceRow } from '../../lib/analytics'
import { formatTime } from '../../lib/format'
import { showsVehicle, type AnalyticsFilter } from './filter'

const WEEKDAY = new Intl.DateTimeFormat('ru-RU', { weekday: 'short', timeZone: 'UTC' })
const weekdayOf = (day: string) => WEEKDAY.format(new Date(`${day}T12:00:00Z`))
const isWeekend = (day: string) => [0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay())
const dateOf = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}`
const km = (value: number) => Math.round(value).toLocaleString('ru-RU')
/** Five steps of one blue, lightness rising with the kilometres; the numbers stay in every cell. */
const heatOf = (cell: DistanceCell | undefined) => !cell ? 'heat-none' : cell.km <= 0 ? 'heat-0' : cell.km < 200 ? 'heat-1' : cell.km < 350 ? 'heat-2' : cell.km < 450 ? 'heat-3' : cell.km < 550 ? 'heat-4' : 'heat-5'

/** Kilometres per truck and Berlin day in the period, from the Webfleet odometer (owner, 30.11.2026). */
export function DistanceTab({ period, filter }: { period: AnalyticsPeriod; filter: AnalyticsFilter }) {
  const fetcher = useCallback(() => analyticsApi.distance(period), [period])
  const { data, error, loading, refetch } = usePolling(fetcher, 5 * 60_000, true, `${period.from}|${period.to}`)
  if (loading && !data) return <LoadingState label="Считаю пробег" />
  if (error && !data) return <ErrorState error={error} onRetry={refetch} />
  if (!data) return null
  const today = berlinDayKey()
  const rows = data.vehicles.filter((row) => showsVehicle(filter, row.vehicleNumber, row.licensePlate))
  const byDay = data.days.map((day) => rows.reduce((sum, row) => sum + (row.days[day]?.km ?? 0), 0))
  const total = byDay.reduce((sum, value) => sum + value, 0)
  const drivingDays = rows.reduce((sum, row) => sum + row.drivingDays, 0)
  const maxDay = Math.max(1, ...byDay)
  const best = rows.flatMap((row) => data.days.map((day) => ({ row, day, km: row.days[day]?.km ?? 0 }))).sort((a, b) => b.km - a.km)[0]
  const ranking = [...rows].sort((a, b) => b.totalKm - a.totalKm)
  const maxTotal = Math.max(1, ...ranking.map((row) => row.totalKm))
  const todayIndex = data.days.indexOf(today)
  const many = data.days.length > 14
  return <div className="analytics">
    <dl className="analytics-kpis">
      <div className="analytics-kpi"><dt>{filter.key ? 'Найденные машины' : 'Весь парк'}</dt><dd>{km(total)} км</dd><span>за {data.days.length} дн. · {rows.length} машин</span></div>
      <div className="analytics-kpi"><dt>Ø за день в пути</dt><dd>{drivingDays ? `${km(total / drivingDays)} км` : '–'}</dd><span>на машину, дни без движения не считаются</span></div>
      <div className="analytics-kpi"><dt>Сегодня</dt><dd>{todayIndex >= 0 ? `${km(byDay[todayIndex] ?? 0)} км` : '–'}</dd><span>{todayIndex >= 0 ? `${data.todayAsOf ? `на ${formatTime(data.todayAsOf)} · ` : ''}${rows.filter((row) => (row.days[today]?.km ?? 0) > 0).length} машин в пути` : 'сегодня не входит в период'}</span></div>
      <div className="analytics-kpi"><dt>Самый длинный день</dt><dd>{best && best.km > 0 ? `${km(best.km)} км` : '–'}</dd><span>{best && best.km > 0 ? `LKW ${best.row.vehicleNumber} · ${dateOf(best.day)}` : 'нет данных'}</span></div>
    </dl>

    <div className="analytics-row">
      <section className="analytics-card analytics-card-wide" aria-labelledby="distance-days">
        <div className="analytics-card-head">
          <h3 id="distance-days">{filter.key ? 'Найденные машины по дням' : 'Весь парк по дням'}</h3>
          <span className="analytics-hint">км за сутки{todayIndex >= 0 ? ' · сегодня выделено' : ''}</span>
        </div>
        <div className="analytics-scroll">
          <div className={many ? 'analytics-days-many' : undefined} style={{ minWidth: many ? data.days.length * 34 : undefined }}>
            <div className="analytics-columns" style={{ ['--cols' as string]: data.days.length }} role="img" aria-label={`Пробег по дням: ${data.days.map((day, index) => `${dateOf(day)} ${km(byDay[index] ?? 0)} км`).join(', ')}`}>
              {data.days.map((day, index) => <div key={day} className={day === today ? 'analytics-column analytics-column-today' : 'analytics-column'}>
                {many ? null : <span>{km(byDay[index] ?? 0)}</span>}
                <i style={{ height: `${Math.max(3, Math.round((byDay[index] ?? 0) / maxDay * 150))}px` }} />
              </div>)}
            </div>
            <div className="analytics-column-labels" style={{ ['--cols' as string]: data.days.length }}>
              {data.days.map((day) => <div key={day} className={day === today ? 'analytics-today' : undefined}><b>{many ? day.slice(8, 10) : dateOf(day)}</b>{many ? null : weekdayOf(day)}</div>)}
            </div>
          </div>
        </div>
      </section>
      <section className="analytics-card" aria-labelledby="distance-ranking">
        <div className="analytics-card-head"><h3 id="distance-ranking">Итого за период</h3><span className="analytics-hint">км</span></div>
        {ranking.length ? <ol className="analytics-ranking">
          {ranking.slice(0, 12).map((row, index) => <li key={row.vehicleId}>
            <Link className="analytics-truck-button" to={`?${new URLSearchParams({ tab: 'search', type: 'vehicle', id: row.vehicleId, q: `LKW ${row.vehicleNumber}`, from: period.from, to: period.to }).toString()}`}>LKW {row.vehicleNumber}</Link>
            <span className={index === 0 ? 'analytics-meter analytics-meter-lead' : 'analytics-meter'}><i style={{ width: `${Math.round(row.totalKm / maxTotal * 100)}%` }} /></span>
            <span className="num analytics-right">{km(row.totalKm)}</span>
          </li>)}
        </ol> : <p className="analytics-empty">Нет машин с пробегом.</p>}
      </section>
    </div>

    <section className="analytics-card" aria-labelledby="distance-heat">
      <div className="analytics-card-head">
        <div>
          <h3 id="distance-heat">Машины по дням</h3>
          <p className="analytics-hint">По одометру Webfleet: пробег на конец дня минус на начало</p>
        </div>
        <div className="analytics-legend" aria-label="Обозначения">
          <span className="analytics-scale">{['heat-0', 'heat-1', 'heat-2', 'heat-3', 'heat-4', 'heat-5'].map((name) => <i key={name} className={name} />)}<span>0 → 550+ км</span></span>
          <span><b>≈</b> по поездкам Webfleet</span>
          <span><b>–</b> нет данных</span>
        </div>
      </div>
      {rows.length ? <div className="analytics-scroll">
        <table className={data.days.length > 7 ? 'analytics-heat analytics-heat-long' : 'analytics-heat'}>
          <thead>
            <tr>
              <th scope="col">Машина</th>
              {data.days.map((day) => <th key={day} scope="col" className={`analytics-day${day === today ? ' analytics-today' : isWeekend(day) ? ' analytics-weekend' : ''}`}>{dateOf(day)}<br /><span>{weekdayOf(day)}</span></th>)}
              <th scope="col" className="analytics-total">Итого</th>
              <th scope="col" className="analytics-total analytics-average">Ø в пути</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => <Row key={row.vehicleId} row={row} days={data.days} today={today} period={period} />)}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">{filter.key ? 'Найденные' : 'Весь парк'}</th>
              {data.days.map((day, index) => <td key={day} className="num analytics-day">{km(byDay[index] ?? 0)}</td>)}
              <td className="analytics-total num">{km(total)}</td>
              <td className="analytics-average" />
            </tr>
          </tfoot>
        </table>
        {data.days.length > 7 ? <p className="analytics-phone-note">Км по каждому дню — на компьютере или в Excel.</p> : null}
      </div> : <p className="analytics-empty">{filter.key ? `По «${filter.query}» машин с пробегом нет.` : 'За этот период пробега нет. Он считается по Webfleet с выкладки этой версии и за 5 дней GPS до неё.'}</p>}
    </section>
  </div>
}

function Row({ row, days, today, period }: { row: DistanceRow; days: string[]; today: string; period: AnalyticsPeriod }) {
  return <tr>
    <th scope="row">
      <Link className="analytics-truck-button" to={`?${new URLSearchParams({ tab: 'search', type: 'vehicle', id: row.vehicleId, q: `LKW ${row.vehicleNumber}`, from: period.from, to: period.to }).toString()}`}>LKW {row.vehicleNumber}</Link>
      {row.licensePlate ? <span>{row.licensePlate}</span> : null}
    </th>
    {days.map((day) => {
      const cell = row.days[day]
      const approx = cell?.source === 'TRIPS'
      return <td key={day} className={`analytics-day ${heatOf(cell)}${day === today ? ' heat-today' : ''}`} title={!cell ? 'Нет данных Webfleet' : approx ? 'По поездкам Webfleet: одометр не пришёл' : 'По одометру Webfleet'}>
        {!cell ? '–' : `${approx ? '≈ ' : ''}${km(cell.km)}`}
      </td>
    })}
    <td className="analytics-total num">{km(row.totalKm)}</td>
    <td className="analytics-total analytics-average num" style={{ fontWeight: 400 }}>{row.averageKm !== null ? km(row.averageKm) : '–'}</td>
  </tr>
}
