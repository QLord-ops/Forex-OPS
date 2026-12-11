import { authHeaders, notifySessionExpired } from './auth'
import { ApiError, readErrorMessage } from './api'

export interface AnalyticsPeriod { from: string; to: string }

/** The last time a trailer was used: the completion of its tour's last stop, or the tour that runs now. */
export interface LastUse { at: string; active: boolean; vehicleId: string; vehicleNumber: string; orderNumber: string; tourId: string; place: string | null }
export interface TrailerUse {
  trailer: string; tours: number; days: number; firstAt: string; lastAt: string
  /** Ours (GÖ-FX) or any other trailer; absent from older servers, which listed only ours. */
  own?: boolean; lastUse?: LastUse
  vehicles: Array<{ vehicleId: string; vehicleNumber: string; tours: number }>
  orders: string[]; currentVehicle: { id: string; vehicleNumber: string } | null
  /** Berlin days of the period it was on a tour; absent from older servers. */
  usedDays?: string[]
  km?: number | null
}
export interface TrailerReport extends AnalyticsPeriod {
  trailers: TrailerUse[]
  idle: Array<{ trailer: string; lastAt: string; lastVehicleNumber: string; idleDays?: number; own?: boolean; lastUse?: LastUse }>
  other: { total: number; withoutTrailer: number; otherTrailer: number }
}

export type DistanceCell = { km: number; source: 'ODOMETER' | 'TRIPS' } | null
export interface DistanceRow {
  vehicleId: string; vehicleNumber: string; licensePlate: string | null
  days: Record<string, DistanceCell>; totalKm: number; drivingDays: number; averageKm: number | null
}
export interface DistanceReport extends AnalyticsPeriod {
  days: string[]; vehicles: DistanceRow[]; totals: { km: number; byDay: Record<string, number> }; todayAsOf: string | null
}

export const STOP_KINDS = ['UNKNOWN', 'TRAFFIC', 'BREAK_LONG', 'WAITING', 'WORK', 'BREAK', 'DAILY_REST', 'AT_STOP'] as const
export type StopKind = (typeof STOP_KINDS)[number]
export const STOP_KIND_LABEL: Record<StopKind, string> = {
  UNKNOWN: 'неизвестно', TRAFFIC: 'пробка', BREAK_LONG: 'пауза дольше нужного', WAITING: 'ожидание', WORK: 'работа не на точке',
  BREAK: 'пауза 45 мин', DAILY_REST: 'суточный отдых', AT_STOP: 'на точке Auftrag'
}
/** The usual ones: the legal break, the daily rest and the work at the Auftrag's own stops. Hidden from the list by default. */
export const ROUTINE_KINDS: StopKind[] = ['BREAK', 'DAILY_REST', 'AT_STOP']
export const STOP_REASONS = ['BREAKDOWN', 'FUEL', 'CHECK', 'WAITING_FOR_LOAD', 'TRAFFIC', 'DRIVER_CHANGE', 'OTHER'] as const
export type StopReason = (typeof STOP_REASONS)[number]
export const STOP_REASON_LABEL: Record<StopReason, string> = {
  BREAKDOWN: 'поломка / мастерская', FUEL: 'заправка', CHECK: 'контроль / полиция', WAITING_FOR_LOAD: 'ждёт груз', TRAFFIC: 'пробка', DRIVER_CHANGE: 'смена водителя', OTHER: 'другое'
}
export interface StopTacho { breakSec: number; restSec: number; workSec: number; waitSec: number; driveSec: number }
export interface StopRecord {
  id: string; vehicleId: string; vehicleNumber: string; startAt: string; endAt: string; seconds: number; open: boolean
  latitude: number; longitude: number; place: string | null; placeKind: string | null; kind: StopKind
  tourId: string | null; orderNumber: string | null; tacho: StopTacho
  reason: StopReason | null; reasonNote: string | null; reasonBy: string | null; reasonAt: string | null
}
export interface StopSummary { vehicleId: string; vehicleNumber: string; seconds: Record<StopKind, number>; totalSeconds: number; count: number }
export interface StopReport extends AnalyticsPeriod { stops: StopRecord[]; truncated: boolean; vehicles: StopSummary[]; totals: Record<StopKind, number> }

export type SearchType = 'vehicle' | 'tour' | 'trailer'
export interface SearchResult { type: SearchType; id: string; label: string; detail: string; vehicleNumber: string | null }
export interface TourLine {
  id: string; orderNumber: string; status: string; vehicleId: string; vehicleNumber: string; route: string; trailer: string | null
  startAt: string; endAt: string | null; km: number | null; kmFinal: boolean; lateMinutes: number | null
}
export interface VehicleAnalytics extends AnalyticsPeriod {
  vehicle: { id: string; vehicleNumber: string; licensePlate: string | null; dispatcher: string | null; currentTrailer: string | null }
  km: { days: Array<{ day: string; km: number | null; source: 'ODOMETER' | 'TRIPS' | null }>; totalKm: number; drivingDays: number; averageKm: number | null }
  tours: TourLine[]; trailers: string[]
  stops: { seconds: Record<StopKind, number>; count: number; list: Array<{ id: string; startAt: string; endAt: string; seconds: number; open: boolean; kind: StopKind; place: string | null; reason: StopReason | null }> }
}
export interface TourPoint {
  id: string; type: string; place: string; appointment: string | null; arrivedAt: string | null; completedAt: string | null
  lateMinutes: number | null; state: 'DONE' | 'CURRENT' | 'PLANNED'
  leg: { km: number | null; plannedKm: number | null; stops: Array<{ kind: StopKind; seconds: number; place: string | null; reason: StopReason | null }> } | null
}
export interface TourAnalytics {
  id: string; orderNumber: string; status: string; customer: string | null; vehicle: { id: string; vehicleNumber: string }; trailer: string | null
  startAt: string | null; endAt: string | null; km: number | null; kmFinal: boolean
  durationSeconds: number; standingSeconds: number; drivingSeconds: number; unexplainedSeconds: number; lateMinutes: number | null
  points: TourPoint[]
}
export interface TrailerAnalytics extends AnalyticsPeriod {
  trailer: string; own?: boolean; usedDays: string[]; currentVehicle: { id: string; vehicleNumber: string } | null
  vehicles: Array<{ id: string; vehicleNumber: string; tours: number }>; totalKm: number; tours: TourLine[]
}

const API = '/api'
const query = (period: AnalyticsPeriod) => new URLSearchParams({ from: period.from, to: period.to }).toString()

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, { ...init, credentials: 'same-origin', headers: { ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...authHeaders() } })
  if (!response.ok) {
    if (response.status === 401) notifySessionExpired()
    throw new ApiError(await readErrorMessage(response), response.status)
  }
  return response.json() as Promise<T>
}

export const analyticsApi = {
  distance: (period: AnalyticsPeriod) => call<DistanceReport>(`/analytics/distance?${query(period)}`),
  trailers: (period: AnalyticsPeriod) => call<TrailerReport>(`/analytics/trailers?${query(period)}`),
  search: (text: string) => call<{ results: SearchResult[] }>(`/analytics/search?${new URLSearchParams({ q: text.slice(0, 60) }).toString()}`),
  vehicle: (id: string, period: AnalyticsPeriod) => call<VehicleAnalytics>(`/analytics/vehicles/${encodeURIComponent(id)}?${query(period)}`),
  tour: (id: string) => call<TourAnalytics>(`/analytics/tours/${encodeURIComponent(id)}`),
  trailer: (plate: string, period: AnalyticsPeriod) => call<TrailerAnalytics>(`/analytics/trailer?${query(period)}&plate=${encodeURIComponent(plate)}`),
  stops: (period: AnalyticsPeriod, vehicleId?: string) => call<StopReport>(`/analytics/stops?${query(period)}${vehicleId ? `&vehicleId=${encodeURIComponent(vehicleId)}` : ''}`),
  setStopReason: (id: string, input: { reason: StopReason | null; note?: string | null }) =>
    call<{ id: string; reason: StopReason | null; reasonNote: string | null; reasonAt: string | null }>(`/analytics/stops/${encodeURIComponent(id)}/reason`, { method: 'PATCH', body: JSON.stringify(input) })
}

/** Saves a report of the period as Excel, e.g. "Трейлеры 2026-11-24 – 2026-11-30.xlsx". */
export async function downloadAnalyticsExcel(report: 'trailers' | 'distance' | 'stops', period: AnalyticsPeriod, fileName: string) {
  const response = await fetch(`${API}/analytics/${report}.xlsx?${query(period)}`, { credentials: 'same-origin', headers: authHeaders() })
  if (!response.ok) {
    if (response.status === 401) notifySessionExpired()
    throw new ApiError(await readErrorMessage(response), response.status)
  }
  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = `${fileName} ${period.from} – ${period.to}.xlsx`
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Today in Berlin as YYYY-MM-DD: the report days are Berlin days, wherever the browser is. */
export function berlinDayKey(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

export function shiftDay(day: string, count: number): string {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(Date.UTC(year!, month! - 1, date! + count)).toISOString().slice(0, 10)
}

export function defaultPeriod(now = new Date()): AnalyticsPeriod {
  const to = berlinDayKey(now)
  return { from: shiftDay(to, -6), to }
}

const BERLIN_DATE = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric' })
export const formatBerlinDate = (iso: string) => BERLIN_DATE.format(new Date(iso))

/** Letters and digits only, Ö as O: "GÖ-FX 503", "goe fx503" and "gofx503" are the same key (as on the server). */
export function searchKey(value: string | null | undefined): string {
  return String(value ?? '').toLocaleLowerCase('de-DE').replace(/ö/g, 'o').replace(/oe/g, 'o').replace(/[^a-z0-9]/g, '')
}

/** Hours and minutes in Russian: "1 ч 35 мин", "45 мин". */
export function durationText(seconds: number): string {
  const total = Math.max(0, Math.round(seconds / 60))
  const days = Math.floor(total / 1440)
  const hours = Math.floor((total % 1440) / 60)
  const minutes = total % 60
  const parts: string[] = []
  if (days) parts.push(`${days} д`)
  if (hours) parts.push(`${hours} ч`)
  if (minutes || !parts.length) parts.push(`${minutes} мин`)
  return parts.join(' ')
}

export const kmText = (km: number | null | undefined) => km === null || km === undefined ? '–' : `${Math.round(km).toLocaleString('ru-RU')} км`

const BERLIN_DAY_TIME = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
const BERLIN_TIME = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' })
export const berlinDayTime = (iso: string) => BERLIN_DAY_TIME.format(new Date(iso)).replace(',', '')
export const berlinTime = (iso: string) => BERLIN_TIME.format(new Date(iso))
