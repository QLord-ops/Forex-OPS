// TomTom stopped serving its map tiles (30.11.2026: no credits left, the map and the satellite stayed black under the
// traffic lines). After such a refusal the base map comes from free tiles for a while; TomTom traffic stays on.
export const TOMTOM_TILES_PAUSE_MS = 6 * 60 * 60 * 1000
export const TOMTOM_TILES_STORAGE_KEY = 'ops-map-tomtom-refused'

/** A refusal of the base or label tiles that will not pass by itself on the next tile: no access, no credits, quota. */
export function tomTomTilesRefused(sourceId: string | undefined, status: number | undefined): boolean {
  return (sourceId === 'base' || sourceId === 'labels') && (status === 401 || status === 402 || status === 403 || status === 429)
}

/** The HTTP status of the world tile of a tile template; undefined when the network itself failed. */
export async function tomTomTileStatus(template: string, fetcher: typeof fetch = fetch): Promise<number | undefined> {
  try {
    const response = await fetcher(template.replace('{z}', '0').replace('{x}', '0').replace('{y}', '0'), { cache: 'no-store' })
    return response.status
  } catch {
    return undefined
  }
}

/** The free base map stays until the pause ends, then TomTom is asked again (credits may have been topped up). */
export function tomTomTilesPaused(refusedAt: string | null, now = Date.now()): boolean {
  const at = Number(refusedAt)
  return Number.isFinite(at) && at > 0 && at <= now && now - at < TOMTOM_TILES_PAUSE_MS
}
