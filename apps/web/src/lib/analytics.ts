import { authHeaders, notifySessionExpired } from './auth'
import { ApiError, readErrorMessage } from './api'

export interface AnalyticsPeriod { from: string; to: string }

export interface TrailerUse {
  trailer: string; tours: number; days: number; firstAt: string; lastAt: string
  vehicles: Array<{ vehicleId: string; vehicleNumber: string; tours: number }>
  orders: string[]; currentVehicle: { id: string; vehicleNumber: string } | null
}
export interface TrailerReport extends AnalyticsPeriod {
  trailers: TrailerUse[]
  idle: Array<{ trailer: string; lastAt: string; lastVehicleNumber: string }>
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

const API = '/api'
const query = (period: AnalyticsPeriod) => new URLSearchParams({ from: period.from, to: period.to }).toString()

async function call<T>(path: string): Promise<T> {
  const response = await fetch(`${API}${path}`, { credentials: 'same-origin', headers: authHeaders() })
  if (!response.ok) {
    if (response.status === 401) notifySessionExpired()
    throw new ApiError(await readErrorMessage(response), response.status)
  }
  return response.json() as Promise<T>
}

export const analyticsApi = {
  distance: (period: AnalyticsPeriod) => call<DistanceReport>(`/analytics/distance?${query(period)}`),
  trailers: (period: AnalyticsPeriod) => call<TrailerReport>(`/analytics/trailers?${query(period)}`)
}

/** Saves a report of the period as Excel, e.g. "Трейлеры 2026-11-24 – 2026-11-30.xlsx". */
export async function downloadAnalyticsExcel(report: 'trailers' | 'distance', period: AnalyticsPeriod, fileName: string) {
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
