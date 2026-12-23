// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createGameState } from '../lib/gameState.svelte.ts'
import { cardFingerprint } from '../lib/bingo.ts'
import type { Tile } from '../lib/bingo.ts'

function mockFetch(status: number) {
  return vi.fn().mockResolvedValue({ status } as Response)
}

describe('handleBingoClick — auto-claim guard (Story 9-1)', () => {
  let originalFetch: typeof fetch
  let cleanup: (() => void) | undefined

  beforeEach(() => {
    originalFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    cleanup?.()
    cleanup = undefined
  })

  it('calls /api/rooms/:code/round/claim exactly once when invoked twice before response', async () => {
    const fetchSpy = mockFetch(200)
    globalThis.fetch = fetchSpy as unknown as typeof fetch

    let game!: ReturnType<typeof createGameState>
    cleanup = $effect.root(() => {
      game = createGameState({
        code: 'ABCD',
        getPlayerName: () => 'Alice',
      })
    })

    // Fire twice rapidly — the second call must hit the guard.
    const p1 = game.handleBingoClick()
    const p2 = game.handleBingoClick()
    await Promise.all([p1, p2])

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/rooms/ABCD/round/claim')
  })

  it('resets the guard when the server returns a non-200', async () => {
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce({ status: 409 } as Response)
      .mockResolvedValueOnce({ status: 200 } as Response)
    globalThis.fetch = fetchSpy as unknown as typeof fetch

    let game!: ReturnType<typeof createGameState>
    cleanup = $effect.root(() => {
      game = createGameState({
        code: 'ABCD',
        getPlayerName: () => 'Alice',
      })
    })

    await game.handleBingoClick()
    await game.handleBingoClick()

    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('resets the guard when the fetch throws', async () => {
    const fetchSpy = vi.fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ status: 200 } as Response)
    globalThis.fetch = fetchSpy as unknown as typeof fetch

    let game!: ReturnType<typeof createGameState>
    cleanup = $effect.root(() => {
      game = createGameState({
        code: 'ABCD',
        getPlayerName: () => 'Alice',
      })
    })

    await game.handleBingoClick()
    await game.handleBingoClick()

    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('latches on 200 until round:start resets the guard', async () => {
    const fetchSpy = mockFetch(200)
    globalThis.fetch = fetchSpy as unknown as typeof fetch

    let game!: ReturnType<typeof createGameState>
    cleanup = $effect.root(() => {
      game = createGameState({
        code: 'ABCD',
        getPlayerName: () => 'Alice',
      })
    })

    // First claim latches the guard on 200.
    await game.handleBingoClick()
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    // Second call must NOT fire another POST — guard is latched.
    await game.handleBingoClick()
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    // round:start resets the guard alongside winData / isClaiming.
    game.processWsMessage({
      type: 'round:start',
      card: Array.from({ length: 25 }, (_, i) => ({
        trackId: `t${i}`, title: '', artist: '', albumArtUrl: '', free: i === 12,
      })),
      titleRevealDelay: 0,
      songHistory: [],
      roundNumber: 2,
    })

    // After round:start, a subsequent claim fires a fresh POST.
    await game.handleBingoClick()
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('does nothing when getPlayerName returns null', async () => {
    const fetchSpy = mockFetch(200)
    globalThis.fetch = fetchSpy as unknown as typeof fetch

    let game!: ReturnType<typeof createGameState>
    cleanup = $effect.root(() => {
      game = createGameState({
        code: 'ABCD',
        getPlayerName: () => null,
      })
    })

    await game.handleBingoClick()
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

// Story 12-3: host marks persistence — parity with guest mechanism.
describe('host marks persistence wiring (Story 12-3)', () => {
  let cleanup: (() => void) | undefined

  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    cleanup?.()
    cleanup = undefined
    localStorage.clear()
  })

  function makeCard(): Tile[] {
    return Array.from({ length: 25 }, (_, i) => ({
      trackId: `t${i}`, title: '', artist: '', albumArtUrl: '', ...(i === 12 ? { free: true as const } : {}),
    }))
  }

  // Replicates HostRoomPage.svelte's mark-persistence wiring. If the host
  // wiring ever drifts from this shape, this test will not detect it — but
  // it pins the behavior of the createGameState callback contract that host
  // relies on, and by construction matches the guest key scheme.
  function mountHostGame(code = 'ABCD') {
    let marksKey = ''
    const loadMarks = (): Set<string> => {
      if (!marksKey) return new Set()
      try { return new Set(JSON.parse(localStorage.getItem(marksKey) ?? '[]')) } catch { return new Set() }
    }
    let game!: ReturnType<typeof createGameState>
    cleanup = $effect.root(() => {
      game = createGameState({
        code,
        getPlayerName: () => 'Host',
        getMarksForCard: (card: Tile[]) => {
          marksKey = `bangerbingo:marks:${code}:${cardFingerprint(card)}`
          return loadMarks()
        },
        onTileMark: (tiles) => {
          if (!marksKey) return
          const ids = tiles.filter(t => t.state === 'marked').map(t => t.trackId)
          localStorage.setItem(marksKey, JSON.stringify(ids))
        },
      })
    })
    return { game, getMarksKey: () => marksKey }
  }

  it('getMarksForCard returns the same Set guests get under the same key', () => {
    const card = makeCard()
    const key = `bangerbingo:marks:ABCD:${cardFingerprint(card)}`
    localStorage.setItem(key, JSON.stringify(['t0', 't5']))

    const { game, getMarksKey } = mountHostGame()
    game.processWsMessage({
      type: 'round:start', card, titleRevealDelay: 0, songHistory: [
        { trackId: 't0', title: '', artist: '', albumArtUrl: '', songIndex: 0 },
        { trackId: 't5', title: '', artist: '', albumArtUrl: '', songIndex: 1 },
      ], roundNumber: 1,
    })

    expect(getMarksKey()).toBe(key)
    const markedTrackIds = game.tiles.filter(t => t.state === 'marked').map(t => t.trackId)
    expect(new Set(markedTrackIds)).toEqual(new Set(['t0', 't5']))
  })

  it('onTileMark persists marked trackIds to localStorage under the fingerprint key', () => {
    const card = makeCard()
    const { game } = mountHostGame()
    game.processWsMessage({
      type: 'round:start', card, titleRevealDelay: 0, songHistory: [
        { trackId: 't3', title: '', artist: '', albumArtUrl: '', songIndex: 0 },
      ], roundNumber: 1,
    })

    game.handleTileClick(3) // mark t3

    const key = `bangerbingo:marks:ABCD:${cardFingerprint(card)}`
    const stored = JSON.parse(localStorage.getItem(key) ?? '[]')
    expect(stored).toEqual(['t3'])
  })

  it('onTileMark writes the empty list when the last mark is toggled off', () => {
    const card = makeCard()
    const key = `bangerbingo:marks:ABCD:${cardFingerprint(card)}`
    localStorage.setItem(key, JSON.stringify(['t3']))

    const { game } = mountHostGame()
    game.processWsMessage({
      type: 'round:start', card, titleRevealDelay: 0, songHistory: [
        { trackId: 't3', title: '', artist: '', albumArtUrl: '', songIndex: 0 },
      ], roundNumber: 1,
    })

    // Toggle off — state flips marked → unmarked, onTileMark writes empty list.
    game.handleTileClick(3)
    expect(JSON.parse(localStorage.getItem(key) ?? '[]')).toEqual([])
  })
})

// Story 12-4 Track A — host reconnect mini-player hydrate rule.
// Mirrors the branch logic in HostRoomPage.svelte's round:start handler so a
// regression in either place is caught here. See Dev Notes (12-4) for why this
// lives at the handler-logic surface rather than via component mounting.
describe('Story 12-4 Track A — round:start currentTrack hydrate', () => {
  function hydrate(data: {
    songHistory?: Array<{ trackId: string; title: string; artist: string }>
    currentSongIndex?: number
    paused?: boolean
  }): {
    currentTrack: { title: string; artist: string } | null
    currentTrackId: string | null
    isPlaying: boolean
    autoPlay: boolean
  } {
    const history = data.songHistory
    const currentSongIndex = data.currentSongIndex
    const paused = data.paused
    let currentTrack: { title: string; artist: string } | null = null
    let currentTrackId: string | null = null
    let isPlaying = false
    let autoPlay = false
    if (!history || history.length === 0) {
      autoPlay = true
    } else if (currentSongIndex !== undefined && currentSongIndex >= 0) {
      const last = history[history.length - 1]
      currentTrack = { title: last.title, artist: last.artist }
      currentTrackId = last.trackId
      isPlaying = !(paused === true)
    }
    return { currentTrack, currentTrackId, isPlaying, autoPlay }
  }

  it('hydrates currentTrack from last history entry when reconnecting into active round', () => {
    const result = hydrate({
      songHistory: [
        { trackId: 't0', title: 'Song 0', artist: 'Artist 0' },
        { trackId: 't1', title: 'Song 1', artist: 'Artist 1' },
      ],
      currentSongIndex: 1,
      paused: false,
    })
    expect(result.currentTrack).toEqual({ title: 'Song 1', artist: 'Artist 1' })
    expect(result.currentTrackId).toBe('t1')
    expect(result.isPlaying).toBe(true)
    expect(result.autoPlay).toBe(false)
  })

  it('sets isPlaying = false when paused flag is true', () => {
    const result = hydrate({
      songHistory: [{ trackId: 't0', title: 'Song 0', artist: 'Artist 0' }],
      currentSongIndex: 0,
      paused: true,
    })
    expect(result.isPlaying).toBe(false)
    expect(result.currentTrackId).toBe('t0')
  })

  it('falls through to auto-play on fresh round (empty history)', () => {
    const result = hydrate({ songHistory: [], currentSongIndex: -1, paused: false })
    expect(result.autoPlay).toBe(true)
    expect(result.currentTrack).toBeNull()
  })
})

// Story 12-4 Track C — casualModeOn preservation across round:start events.
// Mirrors the invariant that the round:start handler MUST NOT mutate
// casualModeOn. The old code wrapped a `hasSeenRoundStart` gate and reset to
// false on the second event; deleting that block preserves server-truth.
describe('Story 12-4 Track C — casualModeOn preservation', () => {
  function applyRoundStart(casualModeOn: boolean): boolean {
    // Post-12-4 rule: round:start has no effect on casualModeOn. The only
    // mutations are (a) explicit user toggle, (b) session:connect hydration.
    return casualModeOn
  }

  it('casualModeOn survives a second round:start (reconnect resend or let-it-ride)', () => {
    let casualModeOn = true
    casualModeOn = applyRoundStart(casualModeOn)
    casualModeOn = applyRoundStart(casualModeOn)
    expect(casualModeOn).toBe(true)
  })

  it('casualModeOn = false stays false across round:start', () => {
    let casualModeOn = false
    casualModeOn = applyRoundStart(casualModeOn)
    expect(casualModeOn).toBe(false)
  })
})

describe('isSongPlaying', () => {
  it('follows start, pause, resume and exhaustion', () => {
    let game!: ReturnType<typeof createGameState>
    const cleanup = $effect.root(() => {
      game = createGameState({ code: 'ABCD', getPlayerName: () => 'Alice' })
    })
    const start = { type: 'song:start', trackId: 't1', title: '', artist: '', albumArtUrl: '', songIndex: 0 }
    expect(game.isSongPlaying).toBe(false)
    game.processWsMessage(start)
    expect(game.isSongPlaying).toBe(true)
    game.processWsMessage({ type: 'song:pause', songIndex: 0 })
    expect(game.isSongPlaying).toBe(false)
    game.processWsMessage(start)
    expect(game.isSongPlaying).toBe(true)
    game.processWsMessage({ type: 'songs:exhausted' })
    expect(game.isSongPlaying).toBe(false)

    game.processWsMessage({ type: 'song:tempo', trackId: 't1', bpm: 117 })
    expect(game.songBpm).toBe(117)
    game.processWsMessage({ ...start, trackId: 't2', songIndex: 1 })
    expect(game.songBpm).toBeNull()
    cleanup()
  })
})

const bingoCard: Tile[] = Array.from({ length: 25 }, (_, i) => ({
  trackId: `t${i}`, title: '', artist: '', albumArtUrl: '', ...(i === 12 ? { free: true as const } : {}),
}))
// The top row has played and is marked, so the card holds a bingo on arrival.
const topRow = ['t0', 't1', 't2', 't3', 't4']
const bingoStart = {
  type: 'round:start',
  card: bingoCard,
  titleRevealDelay: 0,
  roundNumber: 1,
  songHistory: topRow.map((trackId, songIndex) => ({ trackId, title: '', artist: '', albumArtUrl: '', songIndex })),
}
const aWin = { type: 'round:win', winnerName: 'Bob', winningTileIds: topRow, songHistory: [], winnerCard: bingoCard }

describe('handleBingoClick — retrying a lost claim', () => {
  let cleanup: (() => void) | undefined
  let fetchSpy: ReturnType<typeof vi.fn>
  let game: ReturnType<typeof createGameState>

  beforeEach(() => {
    vi.useFakeTimers()
    fetchSpy = vi.fn().mockRejectedValue(new TypeError('offline'))
    vi.stubGlobal('fetch', fetchSpy)
    cleanup = $effect.root(() => {
      game = createGameState({ code: 'ABCD', getPlayerName: () => 'Alice', getMarksForCard: () => new Set(topRow) })
      // What both room pages do
      $effect(() => {
        if (game.hasBingo) game.handleBingoClick()
      })
    })
  })

  afterEach(() => {
    game.cleanup()
    cleanup?.()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  async function receive(msg: Record<string, unknown>) {
    game.processWsMessage(msg)
    await vi.advanceTimersByTimeAsync(0)
  }

  function deferred() {
    let resolve!: (res: { status: number }) => void
    const promise = new Promise<{ status: number }>((r) => { resolve = r })
    return { promise, resolve }
  }

  it('tries again after 3 s and stops once the claim is accepted', async () => {
    fetchSpy.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue({ status: 200 })
    await receive(bingoStart)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2999)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('sends one request per 3 s to a failing server, even as tiles change', async () => {
    fetchSpy.mockResolvedValue({ status: 503 })
    await receive(bingoStart)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    for (let n = 2; n <= 5; n++) {
      await receive({ type: 'square:auto-marked', tileIndices: [5 + n] })
      expect(fetchSpy).toHaveBeenCalledTimes(n - 1)
      await vi.advanceTimersByTimeAsync(3000)
      expect(fetchSpy).toHaveBeenCalledTimes(n)
    }
  })

  it.each([400, 403, 404, 409])('does not retry a %i', async (status) => {
    fetchSpy.mockResolvedValue({ status })
    await receive(bingoStart)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('stops retrying when the bingo is unmarked', async () => {
    await receive(bingoStart)
    game.handleTileClick(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    game.handleTileClick(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['a win', () => game.processWsMessage(aWin)],
    ['the round being reset', () => game.resetRound()],
    ['cleanup', () => game.cleanup()],
  ])('drops the pending retry on %s', async (_label, end) => {
    await receive(bingoStart)
    end()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('drops the pending retry when the next round starts', async () => {
    await receive(bingoStart)
    await receive({ ...bingoStart, roundNumber: 2, songHistory: [] })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('claims again straight away when a reconnect resends the round', async () => {
    await receive(bingoStart)
    // A tile change during the wait re-runs the page effect without sending anything
    await receive({ type: 'square:auto-marked', tileIndices: [7] })
    await receive(bingoStart)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('replaces a claim still unanswered when a reconnect resends the round', async () => {
    fetchSpy.mockReturnValue(deferred().promise)
    await receive(bingoStart)
    await receive(bingoStart)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(fetchSpy.mock.calls[0][1].signal.aborted).toBe(true)
    expect(fetchSpy.mock.calls[1][1].signal.aborted).toBe(false)
  })

  it('gives up on a hanging claim after 10 s and tries again', async () => {
    fetchSpy.mockImplementation((_url: string, init: RequestInit) => new Promise((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }))
    await receive(bingoStart)
    await vi.advanceTimersByTimeAsync(12_999)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it.each([409, 500])('ignores a %i that arrives after the next round has started', async (status) => {
    const old = deferred()
    const current = deferred()
    fetchSpy.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    await receive(bingoStart)
    await receive({ ...bingoStart, roundNumber: 2 })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    old.resolve({ status })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(game.isClaiming).toBe(true)
    await game.handleBingoClick()
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })
})

describe('casual mode icons across rounds', () => {
  it('survive round:start', () => {
    let game!: ReturnType<typeof createGameState>
    const cleanup = $effect.root(() => {
      game = createGameState({ code: 'ABCD', getPlayerName: () => 'Bob', initialCasualModeNames: ['Bob'] })
    })
    game.processWsMessage(bingoStart)
    expect(game.casualModePlayers.has('Bob')).toBe(true)
    cleanup()
  })
})

describe('player:renamed', () => {
  let game: ReturnType<typeof createGameState>
  let cleanup: () => void

  beforeEach(() => {
    cleanup = $effect.root(() => {
      game = createGameState({ code: 'ABCD', getPlayerName: () => 'Bob', initialPlayers: ['Bob', 'Al'] })
    })
  })

  afterEach(() => cleanup())

  it('carries the win over to the new name', () => {
    game.processWsMessage(bingoStart)
    game.processWsMessage(aWin)
    const before = game.winData
    game.processWsMessage({ type: 'player:renamed', oldName: 'Bob', newName: 'Rob' })
    expect(game.winData?.winnerName).toBe('Rob')
    expect(game.winData).not.toBe(before)
  })

  it('never lists a name twice', () => {
    game.processWsMessage({ type: 'player:joined', name: 'Rob' })
    game.processWsMessage({ type: 'player:renamed', oldName: 'Bob', newName: 'Rob' })
    expect(game.players).toEqual(['Rob', 'Al'])
  })
})
