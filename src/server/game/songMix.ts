import type { Track } from '../music/spotify.ts'
import { shuffle, type Tile } from './cards.ts'

// Songs per round. Every card holds 24 of them, so this sets the pace: at 45 a
// player has just over half the songs, and 2-8 players finish in about 15 minutes
// with 45s clips. src/server/__tests__/songMix.test.ts simulates it.
export const ROUND_POOL_SIZE = 45

// A player who has missed this many songs in a row gets one of theirs next.
export const MAX_MISSES = 2

// 'top' draws from the first 100 songs, where curated playlists put the hits.
// 'whole' draws from everything, evenly across albums.
export type SongMix = 'top' | 'whole'
export const TOP_COUNT = 100

// A playlist that runs album by album has no "top": its first 100 songs are just
// the first few albums.
export function suggestSongMix(tracks: Track[]): SongMix {
  const head = tracks.slice(0, TOP_COUNT)
  if (head.length < 2) return 'top'
  let sameAlbum = 0
  for (let i = 1; i < head.length; i++) {
    if (head[i].albumId && head[i].albumId === head[i - 1].albumId) sameAlbum++
  }
  return sameAlbum / (head.length - 1) >= 0.5 ? 'whole' : 'top'
}

// Random order that takes one song from each album before taking a second from any.
function shuffleAcrossAlbums(tracks: Track[]): Track[] {
  const albums = new Map<string, Track[]>()
  for (const t of shuffle(tracks)) {
    const key = t.albumId ?? t.id
    const album = albums.get(key)
    if (album) album.push(t)
    else albums.set(key, [t])
  }
  const out: Track[] = []
  for (let turn = 0; out.length < tracks.length; turn++) {
    for (const album of shuffle([...albums.values()])) {
      if (album[turn]) out.push(album[turn])
    }
  }
  return out
}

// Picks a round's songs, in play order. Unplayed songs come first; if there are too
// few, the ones played longest ago fill the gap so every round has the same pace.
export function pickRoundSongs(
  tracks: Track[],
  playedIdsOldestFirst: string[],
  mix: SongMix,
): { songs: Track[]; repeats: number } {
  const played = new Set(playedIdsOldestFirst)
  const unplayed = tracks.filter(t => !played.has(t.id))
  const fresh = (mix === 'whole' ? shuffleAcrossAlbums(unplayed) : shuffle(unplayed)).slice(0, ROUND_POOL_SIZE)

  const byId = new Map(tracks.map(t => [t.id, t]))
  const repeats = playedIdsOldestFirst
    .flatMap(id => byId.get(id) ?? [])
    .slice(0, ROUND_POOL_SIZE - fresh.length)

  return { songs: shuffle([...fresh, ...repeats]), repeats: repeats.length }
}

// Index of the song to play at `nextIndex`: normally that one, but if anyone is on a
// losing streak, the song that helps the most of them, longest waits counting more.
export function chooseNextSong(playlist: Track[], nextIndex: number, cards: Tile[][]): number {
  const waiting = cards.flatMap((card) => {
    const ids = new Set(card.map(t => t.trackId))
    let misses = 0
    while (misses < nextIndex && !ids.has(playlist[nextIndex - 1 - misses].id)) misses++
    return misses >= MAX_MISSES ? [{ ids, misses }] : []
  })

  let best = nextIndex
  let bestScore = 0
  for (let i = nextIndex; waiting.length > 0 && i < playlist.length; i++) {
    const score = waiting.reduce((sum, w) => sum + (w.ids.has(playlist[i].id) ? w.misses : 0), 0)
    if (score > bestScore) {
      best = i
      bestScore = score
    }
  }
  return best
}
