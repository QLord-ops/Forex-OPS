import { useCallback } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ErrorState, LoadingState } from '../States'
import { usePolling } from '../../hooks/usePolling'
import { analyticsApi, berlinDayKey, berlinTime, formatBerlinDate, kmText, shiftDay, type AnalyticsPeriod, type LastUse } from '../../lib/analytics'
import { showsTrailer, type AnalyticsFilter } from './filter'

const tours = (count: number) => `${count} ${count % 10 === 1 && count % 100 !== 11 ? 'тур' : [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? 'тура' : 'туров'}`
const daysOf = (period: AnalyticsPeriod) => { const days: string[] = []; for (let day = period.from; day <= period.to && days.length < 400; day = shiftDay(day, 1)) days.push(day); return days }

type Scope = 'own' | 'other' | 'all'
const SCOPES: Array<[Scope, string]> = [['own', 'Наши GÖ-FX'], ['other', 'Другие'], ['all', 'Все']]
const exactTime = (iso: string) => `${formatBerlinDate(iso)} ${berlinTime(iso)}`

/** Where and with what the trailer was last: «LKW 12 · Auftrag 20570040 · Zwickau». */
function LastUseLine({ use, link }: { use: LastUse; link: (type: string, id: string, q: string) => string }) {
  return <span className="analytics-muted analytics-small" style={{ display: 'block' }}>
    LKW {use.vehicleNumber} · <Link to={link('tour', use.tourId, use.orderNumber)}>Auftrag {use.orderNumber}</Link>{use.place ? ` · ${use.place}` : ''}
  </span>
}

/**
 * The trailers in the period, from the tours: a calendar of the days they drove, trucks, kilometres and the exact time each
 * was used last. Ours (GÖ-FX) by default (owner, 30.11.2026), every other trailer one switch away (owner, 11.12.2026).
 */
export function TrailersTab({ period, filter }: { period: AnalyticsPeriod; filter: AnalyticsFilter }) {
  const [params, setParams] = useSearchParams()
  const scope: Scope = SCOPES.find(([id]) => id === params.get('trailers'))?.[0] ?? 'own'
  const setScope = (next: Scope) => setParams((current) => {
    const copy = new URLSearchParams(current)
    if (next === 'own') copy.delete('trailers'); else copy.set('trailers', next)
    return copy
  }, { replace: true })
  const fetcher = useCallback(() => analyticsApi.trailers(period), [period])
  const { data, error, loading, refetch } = usePolling(fetcher, 0, true, `${period.from}|${period.to}`)
  if (loading && !data) return <LoadingState label="Считаю трейлеры" />
  if (error && !data) return <ErrorState error={error} onRetry={refetch} />
  if (!data) return null
  const today = berlinDayKey()
  const days = daysOf(period)
  const calendar = days.length <= 92
  const inScope = (own: boolean | undefined) => scope === 'all' || (scope === 'own') === (own ?? true)
  const matching = data.trailers.filter((item) => showsTrailer(filter, item.trailer, item.vehicles.map((vehicle) => vehicle.vehicleNumber)))
  const rows = matching.filter((item) => inScope(item.own))
  const idle = data.idle.filter((item) => inScope(item.own) && showsTrailer(filter, item.trailer, [item.lastVehicleNumber]))
  const counts: Record<Scope, number> = { own: matching.filter((item) => item.own ?? true).length, other: matching.filter((item) => item.own === false).length, all: matching.length }
  const what = scope === 'own' ? 'трейлеров GÖ-FX' : scope === 'other' ? 'других прицепов' : 'прицепов'
  const usedTotal = rows.reduce((sum, item) => sum + item.days, 0)
  const onTrucks = rows.filter((item) => item.currentVehicle).length
  const search = (type: string, id: string, q: string) => `?${new URLSearchParams({ tab: 'search', type, id, q, from: period.from, to: period.to }).toString()}`
  return <div className="analytics">
    <div className="analytics-segment" role="group" aria-label="Какие прицепы" style={{ alignSelf: 'flex-start' }}>
      {SCOPES.map(([id, label]) => <button key={id} type="button" aria-pressed={scope === id} onClick={() => setScope(id)} style={{ whiteSpace: 'nowrap' }}>{label} <span className="num">{counts[id]}</span></button>)}
    </div>
    <dl className="analytics-kpis">
      <div className="analytics-kpi"><dt>{scope === 'own' ? 'Трейлеров в работе' : 'Прицепов в работе'}</dt><dd>{rows.length}</dd><span>{idle.length ? `${idle.length} не ездили за период` : 'все ездили'}</span></div>
      <div className="analytics-kpi"><dt>{scope === 'own' ? 'Загрузка трейлеров' : 'Загрузка прицепов'}</dt><dd>{rows.length ? `${Math.round(usedTotal / (rows.length * days.length) * 100)}%` : '–'}</dd><span>{usedTotal} трейлеро-дней из {rows.length * days.length}</span></div>
      <div className="analytics-kpi"><dt>{scope === 'own' ? 'Туров с GÖ-FX' : 'Туров с этими прицепами'}</dt><dd>{rows.reduce((sum, item) => sum + item.tours, 0)}</dd><span>{kmText(rows.reduce((sum, item) => sum + (item.km ?? 0), 0))} по этим турам</span></div>
      <div className="analytics-kpi"><dt>Сейчас на машинах</dt><dd>{onTrucks}</dd><span>{rows.length - onTrucks} свободны</span></div>
    </dl>

    <section className="analytics-card" aria-labelledby="trailers-usage">
      <div className="analytics-card-head">
        <div>
          <h3 id="trailers-usage">{scope === 'own' ? 'Загрузка трейлеров по дням' : 'Загрузка прицепов по дням'}</h3>
          <p className="analytics-hint">По прицепу в Auftrag и туре и по смене прицепа в Trailer Yard; закрашен день, когда прицеп был в туре</p>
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
              <th scope="col">Последний раз</th>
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
                <td data-label="Последний раз">{item.lastUse ? <div>
                  <b className="num" style={{ display: 'block', whiteSpace: 'nowrap' }}>{item.lastUse.active ? 'сейчас в туре' : exactTime(item.lastUse.at)}</b>
                  <LastUseLine use={item.lastUse} link={search} />
                </div> : <span className="num">{formatBerlinDate(item.lastAt)}</span>}</td>
                <td className="num" data-label="Сейчас" style={{ color: item.currentVehicle ? 'var(--an-text)' : 'var(--an-muted)' }}>{item.currentVehicle ? `на LKW ${item.currentVehicle.vehicleNumber}` : 'свободен'}</td>
              </tr>
            })}
          </tbody>
        </table>
      </div> : <p className="analytics-empty">{filter.key ? `По «${filter.query}» ${what} нет.` : `За этот период нет туров с ${scope === 'own' ? 'трейлером GÖ-FX' : scope === 'other' ? 'другим прицепом' : 'прицепом'}. Проверьте, что в Auftrag или туре записан прицеп.`}</p>}
    </section>

    <div className="analytics-row">
      <section className="analytics-card" aria-labelledby="trailers-idle">
        <h3 id="trailers-idle">Не ездили за период</h3>
        {idle.length ? <ul className="analytics-stop-list">
          {idle.map((item) => <li key={item.trailer} style={{ display: 'grid', gridTemplateColumns: 'minmax(96px, auto) minmax(0, 1fr) auto', alignItems: 'center', gap: 12, padding: '10px 0', borderTop: '1px solid var(--an-line)' }}>
            <b className="num">{item.trailer}</b>
            {item.lastUse ? <span className="analytics-small" style={{ color: 'var(--an-body)' }}>
              последний раз <b className="num" style={{ whiteSpace: 'nowrap' }}>{exactTime(item.lastUse.at)}</b>
              <LastUseLine use={item.lastUse} link={search} />
            </span> : <span className="analytics-small" style={{ color: 'var(--an-body)' }}>последний тур {formatBerlinDate(item.lastAt)} с LKW {item.lastVehicleNumber}</span>}
            {item.idleDays !== undefined ? <span className="analytics-pill analytics-pill-alert num">{item.idleDays} дн.</span> : null}
          </li>)}
        </ul> : <p className="analytics-empty">{scope === 'own' ? 'Все наши трейлеры, что ездили раньше, были в турах и в этот период.' : 'Все прицепы, что ездили раньше, были в турах и в этот период.'}</p>}
      </section>
      <section className="analytics-card" aria-labelledby="trailers-quality">
        <h3 id="trailers-quality">Что не попало в отчёт</h3>
        <div className="analytics-quality">
          <div><b>{data.other.withoutTrailer}</b><span>туров без прицепа — в Auftrag поле пустое</span></div>
          <div><b>{data.other.otherTrailer}</b><span>{data.trailers.some((item) => item.own === false) ? 'туров, где в поле прицепа нет номера' : 'туров с чужим прицепом (не GÖ-FX)'}</span></div>
        </div>
        <Link className="analytics-link" to="/tours">Открыть туры</Link>
      </section>
    </div>
  </div>
}
