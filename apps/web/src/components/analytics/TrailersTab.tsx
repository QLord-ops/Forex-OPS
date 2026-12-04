import { useCallback } from 'react'
import { Link } from 'react-router-dom'
import { ErrorState, LoadingState } from '../States'
import { usePolling } from '../../hooks/usePolling'
import { analyticsApi, berlinDayKey, formatBerlinDate, kmText, shiftDay, type AnalyticsPeriod } from '../../lib/analytics'
import { showsTrailer, type AnalyticsFilter } from './filter'

const tours = (count: number) => `${count} ${count % 10 === 1 && count % 100 !== 11 ? 'тур' : [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? 'тура' : 'туров'}`
const daysOf = (period: AnalyticsPeriod) => { const days: string[] = []; for (let day = period.from; day <= period.to && days.length < 400; day = shiftDay(day, 1)) days.push(day); return days }

/** Our GÖ-FX trailers in the period, from the tours: a calendar of the days they drove, trucks, kilometres (owner, 30.11.2026). */
export function TrailersTab({ period, filter }: { period: AnalyticsPeriod; filter: AnalyticsFilter }) {
  const fetcher = useCallback(() => analyticsApi.trailers(period), [period])
  const { data, error, loading, refetch } = usePolling(fetcher, 0, true, `${period.from}|${period.to}`)
  if (loading && !data) return <LoadingState label="Считаю трейлеры" />
  if (error && !data) return <ErrorState error={error} onRetry={refetch} />
  if (!data) return null
  const today = berlinDayKey()
  const days = daysOf(period)
  const calendar = days.length <= 92
  const rows = data.trailers.filter((item) => showsTrailer(filter, item.trailer, item.vehicles.map((vehicle) => vehicle.vehicleNumber)))
  const idle = data.idle.filter((item) => showsTrailer(filter, item.trailer, [item.lastVehicleNumber]))
  const usedTotal = rows.reduce((sum, item) => sum + item.days, 0)
  const onTrucks = rows.filter((item) => item.currentVehicle).length
  const search = (type: string, id: string, q: string) => `?${new URLSearchParams({ tab: 'search', type, id, q, from: period.from, to: period.to }).toString()}`
  return <div className="analytics">
    <dl className="analytics-kpis">
      <div className="analytics-kpi"><dt>Трейлеров в работе</dt><dd>{rows.length}</dd><span>{idle.length ? `${idle.length} наших не ездили за период` : 'все ездили'}</span></div>
      <div className="analytics-kpi"><dt>Загрузка трейлеров</dt><dd>{rows.length ? `${Math.round(usedTotal / (rows.length * days.length) * 100)}%` : '–'}</dd><span>{usedTotal} трейлеро-дней из {rows.length * days.length}</span></div>
      <div className="analytics-kpi"><dt>Туров с GÖ-FX</dt><dd>{rows.reduce((sum, item) => sum + item.tours, 0)}</dd><span>{kmText(rows.reduce((sum, item) => sum + (item.km ?? 0), 0))} по этим турам</span></div>
      <div className="analytics-kpi"><dt>Сейчас на машинах</dt><dd>{onTrucks}</dd><span>{rows.length - onTrucks} свободны</span></div>
    </dl>

    <section className="analytics-card" aria-labelledby="trailers-usage">
      <div className="analytics-card-head">
        <div>
          <h3 id="trailers-usage">Загрузка трейлеров по дням</h3>
          <p className="analytics-hint">По прицепу в Auftrag и туре; закрашен день, когда трейлер был в туре</p>
        </div>
        {calendar ? <ul className="analytics-legend" aria-label="Обозначения">
          <li><span className="analytics-calendar" style={{ ['--days' as string]: 1 }}><i className="used" /></span>в туре</li>
          <li><span className="analytics-calendar" style={{ ['--days' as string]: 1 }}><i /></span>свободен</li>
          <li><span className="analytics-calendar" style={{ ['--days' as string]: 1 }}><i className="today" /></span>сегодня</li>
        </ul> : null}
      </div>
      {rows.length ? <div className="analytics-scroll">
        <table className="analytics-table">
          <thead>
            <tr>
              <th scope="col">Трейлер</th>
              {calendar ? <th scope="col">
                <div className="analytics-calendar analytics-calendar-head num" style={{ ['--days' as string]: days.length }}>
                  {days.map((day, index) => <span key={day}>{index === 0 || day.endsWith('-01') || new Date(`${day}T12:00:00Z`).getUTCDay() === 1 || day === today ? Number(day.slice(8, 10)) : ''}</span>)}
                </div>
              </th> : null}
              <th scope="col" className="analytics-right">Дней</th>
              <th scope="col" className="analytics-right">Туров</th>
              <th scope="col" className="analytics-right">Км</th>
              <th scope="col">С машинами</th>
              <th scope="col">Сейчас</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((item) => {
              const used = new Set(item.usedDays ?? [])
              return <tr key={item.trailer}>
                <th scope="row"><Link className="analytics-truck-button" to={search('trailer', item.trailer, item.trailer)}>{item.trailer}</Link></th>
                {calendar ? <td data-label="По дням">
                  <div className="analytics-calendar" style={{ ['--days' as string]: days.length }} role="img" aria-label={`${item.trailer}: в туре ${item.days} из ${days.length} дней`}>
                    {days.map((day) => <i key={day} className={`${used.has(day) ? 'used' : ''}${day === today ? ' today' : ''}`} title={`${day.slice(8, 10)}.${day.slice(5, 7)} ${used.has(day) ? 'в туре' : 'свободен'}`} />)}
                  </div>
                </td> : null}
                <td className="num analytics-right" data-label="Дней"><b>{item.days}</b><span className="analytics-muted analytics-small" style={{ display: 'block' }}>{Math.round(item.days / days.length * 100)}%</span></td>
                <td className="num analytics-right" data-label="Туров">{item.tours}</td>
                <td className="num analytics-right" data-label="Км">{kmText(item.km)}</td>
                <td data-label="С машинами">
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {item.vehicles.map((vehicle) => <Link key={vehicle.vehicleId} className="analytics-truck-chip" to={search('vehicle', vehicle.vehicleId, `LKW ${vehicle.vehicleNumber}`)}>LKW {vehicle.vehicleNumber} · {tours(vehicle.tours)}</Link>)}
                  </div>
                </td>
                <td className="num" data-label="Сейчас" style={{ color: item.currentVehicle ? 'var(--an-text)' : 'var(--an-muted)' }}>{item.currentVehicle ? `на LKW ${item.currentVehicle.vehicleNumber}` : 'свободен'}</td>
              </tr>
            })}
          </tbody>
        </table>
      </div> : <p className="analytics-empty">{filter.key ? `По «${filter.query}» трейлеров GÖ-FX нет.` : 'За этот период нет туров с трейлером GÖ-FX. Проверьте, что в Auftrag или туре записан прицеп.'}</p>}
    </section>

    <div className="analytics-row">
      <section className="analytics-card" aria-labelledby="trailers-idle">
        <h3 id="trailers-idle">Не ездили за период</h3>
        {idle.length ? <ul className="analytics-stop-list">
          {idle.map((item) => <li key={item.trailer} style={{ display: 'grid', gridTemplateColumns: '110px minmax(0, 1fr) auto', alignItems: 'center', gap: 12, padding: '10px 0', borderTop: '1px solid var(--an-line)' }}>
            <b className="num">{item.trailer}</b>
            <span className="analytics-small" style={{ color: 'var(--an-body)' }}>последний тур {formatBerlinDate(item.lastAt)} с LKW {item.lastVehicleNumber}</span>
            {item.idleDays !== undefined ? <span className="analytics-pill analytics-pill-alert num">{item.idleDays} дн.</span> : null}
          </li>)}
        </ul> : <p className="analytics-empty">Все наши трейлеры, что ездили раньше, были в турах и в этот период.</p>}
      </section>
      <section className="analytics-card" aria-labelledby="trailers-quality">
        <h3 id="trailers-quality">Что не попало в отчёт</h3>
        <div className="analytics-quality">
          <div><b>{data.other.withoutTrailer}</b><span>туров без прицепа — в Auftrag поле пустое</span></div>
          <div><b>{data.other.otherTrailer}</b><span>туров с чужим прицепом (не GÖ-FX)</span></div>
        </div>
        <Link className="analytics-link" to="/tours">Открыть туры</Link>
      </section>
    </div>
  </div>
}
