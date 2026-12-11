import { ChevronRight, Search, X } from 'lucide-react'
import { useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import { ErrorState, LoadingState } from '../States'
import { usePolling } from '../../hooks/usePolling'
import {
  analyticsApi, berlinDayTime, berlinTime, durationText, kmText, ROUTINE_KINDS, STOP_KIND_LABEL, STOP_KINDS, STOP_REASON_LABEL,
  type AnalyticsPeriod, type SearchResult, type SearchType, type TourLine
} from '../../lib/analytics'
import { KindDot } from './KindDot'

const TYPE_LABEL: Record<SearchType, string> = { vehicle: 'Машина', tour: 'Auftrag', trailer: 'Трейлер' }
const SCOPES: Array<[SearchType | 'all', string]> = [['all', 'Всё'], ['vehicle', 'Машины'], ['tour', 'Auftrag'], ['trailer', 'Трейлеры']]
const dateOf = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}`
const periodText = (period: AnalyticsPeriod) => `${dateOf(period.from)} – ${dateOf(period.to)}.${period.to.slice(0, 4)}`
type Select = (type: SearchType, id: string, label: string) => void

function lateText(minutes: number | null) {
  if (minutes === null) return { text: 'без Termin', tone: 'plan' }
  return minutes > 0 ? { text: `+${durationText(minutes * 60)}`, tone: 'late' } : { text: 'вовремя', tone: 'ok' }
}

/** One truck, one Auftrag or one trailer (any, since 11.12.2026): everything about it over the period (owner, 30.11.2026). */
export function SearchTab({ period, text, onText, query, results, selected, onSelect }: {
  period: AnalyticsPeriod; text: string; onText: (value: string) => void; query: string; results: SearchResult[]
  selected: { type: SearchType; id: string } | null; onSelect: Select
}) {
  const [scope, setScope] = useState<SearchType | 'all'>('all')
  const shown = results.filter((item) => scope === 'all' || item.type === scope)
  return <div className="analytics">
    <section className="analytics-card" aria-label="Поиск">
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
        <label className="analytics-search analytics-search-big">
          <Search className="h-5 w-5" aria-hidden="true" />
          <span className="sr-only">Поиск по машине, номеру Auftrag или трейлеру</span>
          <input type="search" autoFocus={!selected} value={text} placeholder="Номер машины, Auftrag или трейлер — например 187, 71125151, GÖ-FX 503" onChange={(event) => onText(event.target.value)} />
          {text ? <button type="button" className="analytics-icon-button" aria-label="Очистить поиск" onClick={() => onText('')}><X className="h-4 w-4" aria-hidden="true" /></button> : null}
        </label>
        <div role="group" aria-label="Что искать" style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {SCOPES.map(([id, label]) => <button key={id} type="button" className="analytics-chip" style={{ minHeight: 36, fontSize: '.875rem' }} aria-pressed={scope === id} onClick={() => setScope(id)}>{label}</button>)}
        </div>
      </div>
      {!selected && query && shown.length ? <ul className="analytics-suggestions" aria-label="Найдено">
        {shown.map((item) => <li key={`${item.type}-${item.id}`}>
          <button type="button" className="analytics-suggestion" onClick={() => onSelect(item.type, item.id, item.label)}>
            <span className={`analytics-type analytics-type-${item.type}`}>{TYPE_LABEL[item.type]}</span>
            <b className="num">{item.label}</b>
            <span className="analytics-muted" style={{ fontSize: '.8125rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.detail}</span>
            <ChevronRight className="h-4 w-4 analytics-muted" aria-hidden="true" />
          </button>
        </li>)}
      </ul> : null}
      {!selected && query && !shown.length ? <p className="analytics-empty" role="status">По «{query}» ничего не нашлось. Ищите по номеру машины (187), номеру Auftrag (71125151) или прицепа (GÖ-FX 503, Z-S3153).</p> : null}
      {!selected && !query ? <p className="analytics-hint">Введите номер машины, Auftrag или трейлера — откроется вся его статистика за выбранный период: км, туры, стоянки, Termin.</p> : null}
    </section>
    {selected?.type === 'vehicle' ? <VehicleResult id={selected.id} period={period} onSelect={onSelect} /> : null}
    {selected?.type === 'tour' ? <TourResult id={selected.id} onSelect={onSelect} /> : null}
    {selected?.type === 'trailer' ? <TrailerResult plate={selected.id} period={period} onSelect={onSelect} /> : null}
  </div>
}

function ToursTable({ tours, onSelect, showVehicle = false }: { tours: TourLine[]; onSelect: Select; showVehicle?: boolean }) {
  if (!tours.length) return <p className="analytics-empty">За период туров нет.</p>
  return <div className="analytics-scroll">
    <table className="analytics-table">
      <thead><tr>
        <th scope="col">Auftrag</th>{showVehicle ? <th scope="col">Машина</th> : null}<th scope="col">Маршрут</th><th scope="col">Трейлер</th>
        <th scope="col">Когда</th><th scope="col" className="analytics-right">Км</th><th scope="col">Termin</th>
      </tr></thead>
      <tbody>
        {tours.map((tour) => {
          const late = lateText(tour.lateMinutes)
          return <tr key={tour.id}>
            <td data-label="Auftrag"><button type="button" className="analytics-link num" onClick={() => onSelect('tour', tour.id, tour.orderNumber)}>{tour.orderNumber}</button></td>
            {showVehicle ? <td className="num" data-label="Машина"><button type="button" className="analytics-truck-button" onClick={() => onSelect('vehicle', tour.vehicleId, `LKW ${tour.vehicleNumber}`)}>LKW {tour.vehicleNumber}</button></td> : null}
            <td data-label="Маршрут" style={{ whiteSpace: 'normal', minWidth: 200 }}>{tour.route || '–'}</td>
            <td className="num" data-label="Трейлер">{tour.trailer ?? '–'}</td>
            <td className="num analytics-muted" data-label="Когда">{berlinDayTime(tour.startAt)} – {tour.endAt ? berlinDayTime(tour.endAt) : 'идёт'}</td>
            <td className="num analytics-right" data-label="Км" style={{ fontWeight: 600 }}>{kmText(tour.km)}{tour.km !== null && !tour.kmFinal ? <span className="analytics-muted analytics-small" style={{ display: 'block', fontWeight: 400 }}>пока</span> : null}</td>
            <td data-label="Termin"><span className={`analytics-pill analytics-pill-${late.tone}`}>{late.text}</span></td>
          </tr>
        })}
      </tbody>
    </table>
  </div>
}

function VehicleResult({ id, period, onSelect }: { id: string; period: AnalyticsPeriod; onSelect: Select }) {
  const fetcher = useCallback(() => analyticsApi.vehicle(id, period), [id, period])
  const { data, error, loading, refetch } = usePolling(fetcher, 0, true, `${id}|${period.from}|${period.to}`)
  if (loading && !data) return <LoadingState label="Собираю статистику машины" />
  if (error && !data) return <ErrorState error={error} onRetry={refetch} />
  if (!data) return null
  const attention = STOP_KINDS.filter((kind) => !ROUTINE_KINDS.includes(kind)).reduce((sum, kind) => sum + data.stops.seconds[kind], 0)
  const maxKm = Math.max(1, ...data.km.days.map((day) => day.km ?? 0))
  const running = data.tours.filter((tour) => tour.status === 'ACTIVE').length
  return <section className="analytics" aria-label="Статистика машины">
    <div className="analytics-card">
      <div className="analytics-result-head">
        <div>
          <span className="analytics-eyebrow">Машина · {periodText(period)}</span>
          <h3 className="num">LKW {data.vehicle.vehicleNumber}{data.vehicle.licensePlate ? <small>{data.vehicle.licensePlate}</small> : null}</h3>
          <p className="analytics-hint">{data.vehicle.dispatcher ? `Ведёт ${data.vehicle.dispatcher}` : 'Свободна'}{data.vehicle.currentTrailer ? ` · сейчас с трейлером ${data.vehicle.currentTrailer}` : ''}</p>
        </div>
        <Link className="analytics-secondary" to={`/?vehicleId=${data.vehicle.id}`}>Открыть на карте</Link>
      </div>
    </div>
    <dl className="analytics-kpis">
      <div className="analytics-kpi"><dt>Проехала</dt><dd>{kmText(data.km.totalKm)}</dd><span>{data.km.averageKm !== null ? `Ø ${kmText(data.km.averageKm)} за день в пути` : 'без пробега за период'}</span></div>
      <div className="analytics-kpi"><dt>Туров</dt><dd>{data.tours.length}</dd><span>{running ? `${running} в пути сейчас` : 'все завершены'}</span></div>
      <div className="analytics-kpi"><dt>Стоянки, кроме пауз и точек</dt><dd>{durationText(attention)}</dd><span>{data.stops.list.length} шт. · неизвестно {durationText(data.stops.seconds.UNKNOWN)}</span></div>
      <div className="analytics-kpi"><dt>Трейлеры</dt><dd className="num" style={{ fontSize: '1.375rem' }}>{data.trailers[0] ?? '–'}</dd><span>{data.trailers.length > 1 ? `и ещё: ${data.trailers.slice(1).join(', ')}` : data.trailers.length ? 'во всех турах периода' : 'без прицепа'}</span></div>
    </dl>
    <div className="analytics-row">
      <div className="analytics-card">
        <h3>Км по дням</h3>
        <div className="analytics-scroll">
          <div className={data.km.days.length > 14 ? 'analytics-days-many' : undefined} style={{ minWidth: data.km.days.length > 14 ? data.km.days.length * 30 : undefined }}>
            <div className="analytics-columns" style={{ ['--cols' as string]: data.km.days.length, height: 160 }} role="img" aria-label={`Км по дням: ${data.km.days.map((day) => `${dateOf(day.day)} ${day.km === null ? 'нет данных' : Math.round(day.km)}`).join(', ')}`}>
              {data.km.days.map((day) => <div key={day.day} className="analytics-column"><span>{data.km.days.length > 14 ? '' : day.km === null ? '–' : `${day.source === 'TRIPS' ? '≈' : ''}${Math.round(day.km)}`}</span><i style={{ height: `${Math.max(3, Math.round((day.km ?? 0) / maxKm * 110))}px` }} /></div>)}
            </div>
            <div className="analytics-column-labels" style={{ ['--cols' as string]: data.km.days.length }}>{data.km.days.map((day) => <div key={day.day}><b>{data.km.days.length > 14 ? day.day.slice(8, 10) : dateOf(day.day)}</b></div>)}</div>
          </div>
        </div>
      </div>
      <div className="analytics-card">
        <h3>Стоянки, кроме пауз и точек</h3>
        {data.stops.list.length ? <ul className="analytics-stop-list">
          {data.stops.list.map((stop) => <li key={stop.id} style={{ display: 'grid', gridTemplateColumns: '140px 80px minmax(0, 1fr)', gap: 10, alignItems: 'center', padding: '8px 0', borderTop: '1px solid var(--an-line)', fontSize: '.8125rem' }}>
            <span className="num analytics-muted">{berlinDayTime(stop.startAt)}–{stop.open ? 'стоит' : berlinTime(stop.endAt)}</span>
            <b className="num">{durationText(stop.seconds)}</b>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}><KindDot kind={stop.kind} /><b style={{ fontWeight: 600 }}>{stop.reason ? STOP_REASON_LABEL[stop.reason] : STOP_KIND_LABEL[stop.kind]}</b><span className="analytics-muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{stop.place ? `· ${stop.place}` : ''}</span></span>
          </li>)}
        </ul> : <p className="analytics-empty">Только законные паузы, отдых и точки Auftrag.</p>}
      </div>
    </div>
    <div className="analytics-card">
      <h3>Туры за период</h3>
      <ToursTable tours={data.tours} onSelect={onSelect} />
    </div>
  </section>
}

function TourResult({ id, onSelect }: { id: string; onSelect: Select }) {
  const fetcher = useCallback(() => analyticsApi.tour(id), [id])
  const { data, error, loading, refetch } = usePolling(fetcher, 60_000, true, id)
  if (loading && !data) return <LoadingState label="Собираю статистику тура" />
  if (error && !data) return <ErrorState error={error} onRetry={refetch} />
  if (!data) return null
  const running = data.status === 'ACTIVE'
  const planned = data.points.reduce((sum, point) => sum + (point.leg?.plannedKm ?? 0), 0)
  const late = lateText(data.lateMinutes)
  return <section className="analytics" aria-label="Статистика тура">
    <div className="analytics-card">
      <div className="analytics-result-head">
        <div>
          <span className="analytics-eyebrow">Auftrag{data.customer ? ` · ${data.customer}` : ''}</span>
          <h3 className="num">{data.orderNumber} <span className={`analytics-pill analytics-pill-${running ? 'now' : 'plan'}`} style={{ verticalAlign: 'middle' }}>{running ? 'в пути' : data.status === 'COMPLETED' ? 'завершён' : 'в очереди'}</span></h3>
          <p className="analytics-hint num">{data.startAt ? `${berlinDayTime(data.startAt)} – ${data.endAt ? berlinDayTime(data.endAt) : 'сейчас'}` : 'ещё не начат'}{data.trailer ? ` · трейлер ${data.trailer}` : ''}</p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button type="button" className="analytics-secondary num" onClick={() => onSelect('vehicle', data.vehicle.id, `LKW ${data.vehicle.vehicleNumber}`)}>LKW {data.vehicle.vehicleNumber} — вся статистика</button>
          <Link className="analytics-secondary" to={`/?vehicleId=${data.vehicle.id}`}>На карте</Link>
        </div>
      </div>
    </div>
    <dl className="analytics-kpis">
      <div className="analytics-kpi"><dt>Км за тур</dt><dd>{kmText(data.km)}</dd><span>{data.km === null ? 'одометр ещё не пришёл' : running ? `пока, с прибытия на первую точку${planned ? ` · по плану ~${kmText(planned)}` : ''}` : 'по одометру, от первой точки до последней'}</span></div>
      <div className="analytics-kpi"><dt>В пути</dt><dd>{durationText(data.drivingSeconds)}</dd><span>из {durationText(data.durationSeconds)} тура</span></div>
      <div className="analytics-kpi"><dt>Стоянки</dt><dd>{durationText(data.standingSeconds)}</dd><span>{data.unexplainedSeconds ? `без объяснения ${durationText(data.unexplainedSeconds)}` : 'все объяснены'}</span></div>
      <div className="analytics-kpi"><dt>Termin</dt><dd style={{ color: late.tone === 'late' ? 'var(--an-late-fg)' : undefined }}>{late.text}</dd><span>{data.lateMinutes === null ? 'ни одной точки с Termin ещё не было' : 'по самой поздней точке'}</span></div>
    </dl>
    <div className="analytics-card">
      <h3>Маршрут и что было в пути</h3>
      <ol className="analytics-route">
        {data.points.map((point, index) => {
          const pointLate = point.lateMinutes === null ? null : lateText(point.lateMinutes)
          const last = index === data.points.length - 1
          return <li key={point.id}>
            <div className="analytics-route-rail" aria-hidden="true">
              <b className={point.state === 'CURRENT' ? 'current' : point.state === 'PLANNED' ? 'planned' : undefined} />
              {last ? null : <i className={point.state === 'DONE' ? 'done' : undefined} />}
            </div>
            <div className="analytics-route-body">
              <div className="analytics-route-title">
                <small>{point.type === 'LOAD' ? 'BELADEN' : point.type === 'UNLOAD' ? 'ENTLADEN' : point.type}</small>
                <strong>{point.place}</strong>
                <span className="num analytics-muted" style={{ fontSize: '.8125rem' }}>
                  {[point.appointment ? `Termin ${point.appointment}` : null, point.arrivedAt ? `прибыл ${berlinDayTime(point.arrivedAt)}` : null, point.completedAt ? `готово ${berlinTime(point.completedAt)}` : null].filter(Boolean).join(' · ') || 'по плану'}
                </span>
                {pointLate ? <span className={`analytics-pill analytics-pill-${pointLate.tone}`}>{pointLate.text}</span> : point.state === 'CURRENT' ? <span className="analytics-pill analytics-pill-now">едет</span> : null}
              </div>
              {point.leg ? <div className="analytics-leg">
                <b className="num">{point.leg.km !== null ? (point.leg.km < 1 ? 'то же место' : `дальше ${kmText(point.leg.km)}`) : point.leg.plannedKm !== null ? (point.leg.plannedKm < 1 ? 'то же место' : `дальше ~${kmText(point.leg.plannedKm)} по плану`) : 'дальше'}</b>
                {point.leg.stops.map((stop, stopIndex) => <span key={stopIndex}><KindDot kind={stop.kind} />{stop.reason ? STOP_REASON_LABEL[stop.reason] : STOP_KIND_LABEL[stop.kind]} · {durationText(stop.seconds)}{stop.place ? ` · ${stop.place}` : ''}</span>)}
                {!point.leg.stops.length && point.state === 'DONE' ? <span>без стоянок от 15 мин</span> : null}
              </div> : null}
            </div>
          </li>
        })}
      </ol>
    </div>
  </section>
}

function TrailerResult({ plate, period, onSelect }: { plate: string; period: AnalyticsPeriod; onSelect: Select }) {
  const fetcher = useCallback(() => analyticsApi.trailer(plate, period), [plate, period])
  const { data, error, loading, refetch } = usePolling(fetcher, 0, true, `${plate}|${period.from}|${period.to}`)
  if (loading && !data) return <LoadingState label="Собираю статистику трейлера" />
  if (error && !data) return <ErrorState error={error} onRetry={refetch} />
  if (!data) return null
  return <section className="analytics" aria-label="Статистика трейлера">
    <div className="analytics-card">
      <span className="analytics-eyebrow">{data.own === false ? 'Прицеп' : 'Трейлер GÖ-FX'} · {periodText(period)}</span>
      <h3 className="num" style={{ fontSize: '1.625rem', fontWeight: 700 }}>{data.trailer}</h3>
      <p className="analytics-hint">{data.currentVehicle ? `Сейчас на LKW ${data.currentVehicle.vehicleNumber}` : 'Сейчас свободен'}</p>
    </div>
    <dl className="analytics-kpis">
      <div className="analytics-kpi"><dt>Туров</dt><dd>{data.tours.length}</dd><span>за период</span></div>
      <div className="analytics-kpi"><dt>Дней в работе</dt><dd>{data.usedDays.length}</dd><span>дни по Берлину</span></div>
      <div className="analytics-kpi"><dt>Км под трейлером</dt><dd>{kmText(data.totalKm)}</dd><span>сумма км его туров</span></div>
      <div className="analytics-kpi"><dt>С машинами</dt><dd className="num" style={{ fontSize: '1.375rem' }}>{data.vehicles.map((vehicle) => `LKW ${vehicle.vehicleNumber}`).join(', ') || '–'}</dd><span>{data.vehicles.length === 1 ? 'одна машина' : `${data.vehicles.length} машины`}</span></div>
    </dl>
    <div className="analytics-card">
      <h3>Туры с этим трейлером</h3>
      <ToursTable tours={data.tours} onSelect={onSelect} showVehicle />
    </div>
  </section>
}
