import { describe, expect, it } from 'vitest'
import { TOMTOM_TILES_PAUSE_MS, tomTomTileStatus, tomTomTilesPaused, tomTomTilesRefused } from '../src/lib/map-tiles'

describe('free base map when TomTom refuses its tiles (30.11)', () => {
  it('switches on a refusal of the base or label tiles', () => {
    expect(tomTomTilesRefused('base', 403)).toBe(true)
    expect(tomTomTilesRefused('labels', 403)).toBe(true)
    expect(tomTomTilesRefused('base', 429)).toBe(true)
  })

  it('ignores traffic tiles, other layers and passing network errors', () => {
    expect(tomTomTilesRefused('traffic', 403)).toBe(false)
    expect(tomTomTilesRefused('route', 403)).toBe(false)
    expect(tomTomTilesRefused('base', 500)).toBe(false)
    expect(tomTomTilesRefused('base', undefined)).toBe(false)
  })

  it('keeps the free map for six hours, then asks TomTom again', () => {
    const now = 1_000_000_000_000
    expect(tomTomTilesPaused(String(now - 60_000), now)).toBe(true)
    expect(tomTomTilesPaused(String(now - TOMTOM_TILES_PAUSE_MS), now)).toBe(false)
    expect(tomTomTilesPaused(null, now)).toBe(false)
    expect(tomTomTilesPaused('garbage', now)).toBe(false)
    expect(tomTomTilesPaused(String(now + 60_000), now)).toBe(false)
  })

  it('asks the world tile once to read the status the image error hides', async () => {
    const asked: string[] = []
    const refused = (async (url: string) => { asked.push(url); return new Response('{}', { status: 403 }) }) as unknown as typeof fetch
    expect(await tomTomTileStatus('https://api.tomtom.com/map/1/tile/sat/main/{z}/{x}/{y}.jpg?key=k', refused)).toBe(403)
    expect(asked).toEqual(['https://api.tomtom.com/map/1/tile/sat/main/0/0/0.jpg?key=k'])
    const offline = (async () => { throw new TypeError('Failed to fetch') }) as unknown as typeof fetch
    expect(await tomTomTileStatus('https://x/{z}/{x}/{y}.png', offline)).toBeUndefined()
  })
})
