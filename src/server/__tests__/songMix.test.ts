import { describe, it, expect } from 'vitest'
import { chooseNextSong, pickRoundSongs, suggestSongMix, ROUND_POOL_SIZE } from '../game/songMix.ts'
import { generateCards, type Tile } from '../game/cards.ts'
import { expectedSongs } from '../../client/lib/roundConfig.ts'
import type { Track } from '../music/spotify.ts'

function makeTracks(n: number, albumSize = 1): Track[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `t${i}`, title: `Song ${i}`, artist: 'A', albumId: `album${Math.floor(i / albumSize)}`, albumArtUrl: '', durationMs: 180_000,
  }))
}
const ids = (tracks: Track[]) => tracks.map(t => t.id)
const cardOf = (...trackIds: string[]): Tile[] => trackIds.map(trackId => ({ trackId, title: '', artist: '', albumArtUrl: '' }))

describe('suggestSongMix', () => {
  it('uses the whole playlist when it runs album by album, otherwise the top', () => {
    expect(suggestSongMix(makeTracks(250, 13))).toBe('whole')
    expect(suggestSongMix(makeTracks(250))).toBe('top')
    expect(suggestSongMix(makeTracks(50).map(t => ({ ...t, albumId: undefined })))).toBe('top')
  })
})

describe('pickRoundSongs', () => {
  it('uses only unplayed songs while there are enough', () => {
    const { songs, repeats } = pickRoundSongs(makeTracks(60), ['t0', 't1'], 'top')
    expect(new Set(ids(songs)).size).toBe(ROUND_POOL_SIZE)
    expect(repeats).toBe(0)
    expect(ids(songs)).not.toContain('t0')
  })

  it('tops up with the songs played longest ago, ignoring ones from other playlists', () => {
    const { songs, repeats } = pickRoundSongs(makeTracks(46), ['other', 't9', 't3', 't5'], 'top')
    expect(repeats).toBe(2)
    expect(ids(songs)).toEqual(expect.arrayContaining(['t9', 't3']))
    expect(ids(songs)).not.toContain('t5')
  })

  it('uses every song of a short playlist', () => {
    expect(pickRoundSongs(makeTracks(30), ids(makeTracks(30)), 'top').songs).toHaveLength(30)
  })

  it('spreads a whole playlist evenly across albums', () => {
    const { songs } = pickRoundSongs(makeTracks(200, 20), [], 'whole') // 10 albums
    const perAlbum = new Map<string, number>()
    for (const s of songs) perAlbum.set(s.albumId!, (perAlbum.get(s.albumId!) ?? 0) + 1)
    expect([...perAlbum.values()].sort()).toEqual([4, 4, 4, 4, 4, 5, 5, 5, 5, 5])
  })
})

describe('chooseNextSong', () => {
  const playlist = makeTracks(8)

  it('keeps the order until someone has missed two in a row', () => {
    expect(chooseNextSong(playlist, 1, [cardOf('t7')])).toBe(1)
    expect(chooseNextSong(playlist, 2, [cardOf('t1', 't7')])).toBe(2)
    expect(chooseNextSong(playlist, 2, [cardOf('t7')])).toBe(7)
  })

  it('prefers the song that helps the most waiting players', () => {
    expect(chooseNextSong(playlist, 2, [cardOf('t4', 't6'), cardOf('t5', 't6')])).toBe(6)
  })

  it('keeps the order when nothing left can help', () => {
    expect(chooseNextSong(playlist, 5, [cardOf('nope')])).toBe(5)
  })
})

// Plays rounds with the real selection code, to the first possible bingo.
describe('pacing', () => {
  const LINES = [0, 1, 2, 3, 4].flatMap(i => [
    [0, 1, 2, 3, 4].map(j => i * 5 + j),
    [0, 1, 2, 3, 4].map(j => j * 5 + i),
  ]).concat([[0, 6, 12, 18, 24], [4, 8, 12, 16, 20]])

  function play(players: number) {
    const playlist = pickRoundSongs(makeTracks(100), [], 'top').songs
    const cards = [...generateCards(playlist, Array.from({ length: players }, (_, i) => `p${i}`)).values()]
    const played = new Set([''])
    const misses = cards.map(() => 0)
    let worst = 0
    for (let n = 0; ; n++) {
      const chosen = chooseNextSong(playlist, n, cards);
      [playlist[n], playlist[chosen]] = [playlist[chosen], playlist[n]]
      played.add(playlist[n].id)
      cards.forEach((card, i) => {
        misses[i] = card.some(t => t.trackId === playlist[n].id) ? 0 : misses[i] + 1
        worst = Math.max(worst, misses[i])
      })
      if (cards.some(card => LINES.some(line => line.every(i => played.has(card[i].trackId))))) {
        return { songs: n + 1, worst }
      }
    }
  }

  // Wide margins: these catch a pacing change, not sampling noise.
  it.each([2, 4, 6, 8, 12])('%i players: 10-20 minutes at 45s, few dry spells, honest estimate', (players) => {
    const games = Array.from({ length: 400 }, () => play(players))
    const median = games.map(g => g.songs).sort((a, b) => a - b)[200]
    expect(median * 45 / 60).toBeGreaterThan(10)
    expect(median * 45 / 60).toBeLessThan(20)
    expect(Math.abs(median - expectedSongs(players))).toBeLessThan(3)
    expect(games.filter(g => g.worst > 2).length / games.length).toBeLessThan(players <= 8 ? 0.1 : 0.25)
  })
})
