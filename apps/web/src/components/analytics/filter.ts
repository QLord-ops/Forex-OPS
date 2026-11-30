import { searchKey, type SearchResult } from '../../lib/analytics'

/** What the header search narrows a report to: the typed text plus the trucks and trailers the server found for it. */
export interface AnalyticsFilter { query: string; key: string; vehicles: Set<string>; trailers: Set<string> }

export function filterOf(query: string, results: SearchResult[]): AnalyticsFilter {
  return {
    query, key: searchKey(query),
    vehicles: new Set(results.map((item) => item.vehicleNumber).filter((number): number is string => Boolean(number))),
    trailers: new Set(results.filter((item) => item.type === 'trailer').map((item) => item.id))
  }
}

/** A truck stays in the report when nothing is typed, when the server found it (also through one of its Auftrag) or its number or plate holds the text. */
export function showsVehicle(filter: AnalyticsFilter, vehicleNumber: string, plate?: string | null): boolean {
  if (!filter.key) return true
  if (filter.vehicles.has(vehicleNumber)) return true
  const number = searchKey(vehicleNumber)
  return number.includes(filter.key) || `lkw${number}`.includes(filter.key) || Boolean(plate && searchKey(plate).includes(filter.key))
}

export function showsTrailer(filter: AnalyticsFilter, trailer: string, vehicleNumbers: string[]): boolean {
  if (!filter.key) return true
  if (filter.trailers.has(trailer) || searchKey(trailer).includes(filter.key)) return true
  return vehicleNumbers.some((number) => filter.vehicles.has(number))
}
