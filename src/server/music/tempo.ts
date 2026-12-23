/**
 * Song tempo, for decoration only: the ripples behind the card pulse to it.
 *
 * Spotify no longer shares tempo with apps like this one, so ask Deezer's public
 * catalogue, which needs no login. Only the song title and artist are sent. Many
 * songs have no tempo there; every failure just means "unknown".
 */
const TIMEOUT_MS = 4_000
const MAX_CACHED = 2_000
const CANDIDATES = 4

const cache = new Map<string, number | null>()

interface DeezerSearch {
  data?: Array<{ id: number; title: string; artist: { name: string } }>
}

function simplify(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{N}]/gu, '')
}

/** "Dreams - 2004 Remaster" and "Uptown Funk (feat. Bruno Mars)" → the bare song name. */
export function bareTitle(title: string): string {
  const bare = title.replace(/\s+-\s+.*$/, '').replace(/\s*[([].*$/, '').trim()
  return bare || title
}

async function getJson<T>(path: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(`https://api.deezer.com${path}`, { signal })
  if (!res.ok) throw new Error(`Deezer ${res.status}`)
  const body = await res.json() as T & { error?: { message?: string } }
  // Deezer reports errors, its rate limit included, with status 200.
  if (body.error) throw new Error(`Deezer: ${body.error.message}`)
  return body
}

/** Beats per minute, or null when nobody knows. Never throws. */
export async function lookupTempo(track: { id: string; title: string; artist: string }): Promise<number | null> {
  const known = cache.get(track.id)
  if (known !== undefined) return known
  try {
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    const title = bareTitle(track.title)
    const q = encodeURIComponent(`${track.artist} ${title}`)
    const found = await getJson<DeezerSearch>(`/search?limit=15&q=${q}`, signal)
    // Same artist and same song name keeps out covers and karaoke; the bare name
    // must match in full so a live or remixed take doesn't set the tempo.
    const matches = (found.data ?? []).filter(d =>
      simplify(d.artist.name) === simplify(track.artist)
      && simplify(bareTitle(d.title)) === simplify(title)
      && !/\b(live|remix|mix|sped|slowed|acoustic|demo)\b/i.test(d.title.slice(bareTitle(d.title).length)))
    let bpm: number | null = null
    for (const { id } of matches.slice(0, CANDIDATES)) {
      const value = (await getJson<{ bpm?: number }>(`/track/${id}`, signal)).bpm
      if (typeof value === 'number' && value >= 40 && value <= 260) {
        bpm = value
        break
      }
    }
    if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!)
    cache.set(track.id, bpm)
    return bpm
  } catch {
    // Not cached: the next play of this song can try again.
    return null
  }
}
