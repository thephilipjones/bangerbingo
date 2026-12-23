import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { Hono } from 'hono'
import WebSocket from 'ws'
import { initDb, upsertHost, createRoom, getRoomByCode, getHostById, setRoomHostName, recordPlayedSongs } from '../db.ts'
import type { RoomState } from '../ws.ts'

vi.mock('../music/tempo.ts', () => ({ lookupTempo: async () => null }))

vi.stubEnv('SPOTIFY_CLIENT_ID', 'test_client_id')
vi.stubEnv('SPOTIFY_REDIRECT_URI', 'http://127.0.0.1:3000/auth/callback')
vi.stubEnv('SESSION_SECRET', 'test_session_secret')
vi.stubEnv('NODE_ENV', 'test')

const { roomsRouter } = await import('../rooms.ts')
const { roomSockets } = await import('../ws.ts')
const { signUserId } = await import('../auth.ts')
const refresh = await import('../refresh.ts')
const spotify = await import('../music/spotify.ts')

const app = new Hono().route('/api', roomsRouter)
const headers = { Cookie: `session=${signUserId('h')}`, 'Content-Type': 'application/json' }
const post = (path: string, body: unknown = {}) =>
  app.request(`/api/rooms/${path}`, { method: 'POST', headers, body: JSON.stringify(body) })

const tracks = Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, title: `S${i}`, artist: `A${i}`, albumArtUrl: '', durationMs: 180_000 }))
const config = { playlistId: 'a'.repeat(22), clipDuration: 20, titleRevealDelay: 0 }

type Message = { type: string; [key: string]: unknown }
type FakeSocket = WebSocket & { send: ReturnType<typeof vi.fn> }
const socket = (readyState: number = WebSocket.OPEN) =>
  ({ readyState, send: vi.fn(), close: vi.fn() }) as unknown as FakeSocket
const sent = (ws: WebSocket | null, type: string): Message[] =>
  (ws as FakeSocket).send.mock.calls.map((c) => JSON.parse(c[0] as string) as Message).filter((m) => m.type === type)

function room(code: string, hostName: string | null = 'Host'): RoomState {
  createRoom(code, 'h')
  if (hostName !== null) setRoomHostName(code, hostName)
  const state: RoomState = {
    host: socket(), hostUserId: 'h', hostHasEverConnected: true, guests: new Map(),
    sessionStats: { winsByName: {}, lastRoundWinner: null }, playerCasualModes: new Map(),
    pendingClaims: new Set(), activeDeviceId: 'dev',
  }
  roomSockets.set(code, state)
  return state
}

beforeEach(() => {
  initDb(':memory:')
  roomSockets.clear()
  upsertHost({ user_id: 'h', display_name: 'h', email: '', access_token: 't', refresh_token: 'r', token_expires_at: Date.now() + 3_600_000 })
  vi.spyOn(spotify, 'getPlaylistTracks').mockResolvedValue(tracks)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 204 }))
  vi.useFakeTimers()
})

afterEach(() => {
  roomSockets.clear()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('claiming a win', () => {
  async function roundWithWinnableBob() {
    const state = room('AAAA')
    state.guests.set('Bob', socket())
    await post('AAAA/round', config)
    const round = state.currentRound!
    const card = round.cards.get('Bob')!
    round.songHistory = card.map((t, i) => ({ ...t, songIndex: i }))
    return { state, round, ids: card.slice(0, 5).map((t) => t.trackId) }
  }

  // A claim whose body only finishes arriving when the test says so.
  function slowClaim(body: string) {
    let finish!: () => void
    const stream = new ReadableStream({
      start(controller) {
        finish = () => { controller.enqueue(new TextEncoder().encode(body)); controller.close() }
      },
    })
    const response = app.request(new Request('http://x/api/rooms/AAAA/round/claim', { method: 'POST', body: stream, duplex: 'half' } as RequestInit))
    return { response, finish }
  }

  it('accepts a name typed with a trailing space, and records it trimmed', async () => {
    const { state, round, ids } = await roundWithWinnableBob()
    expect((await post('AAAA/round/claim', { playerName: 'Bob ', claimedTileIds: ids })).status).toBe(200)
    expect(round.winData!.winnerName).toBe('Bob')
    expect(state.sessionStats.winsByName).toEqual({ Bob: 1 })
  })

  it('rejects a blank name', async () => {
    const { ids } = await roundWithWinnableBob()
    expect((await post('AAAA/round/claim', { playerName: '   ', claimedTileIds: ids })).status).toBe(400)
  })

  it('is not blocked by a slow bad claim, which still holds off renames until it ends', async () => {
    const { state, round, ids } = await roundWithWinnableBob()
    const stalled = slowClaim('{}')
    await vi.advanceTimersByTimeAsync(0)
    expect(state.pendingClaims.size).toBe(1)
    expect(round.ended).toBeFalsy()

    expect((await post('AAAA/round/claim', { playerName: 'Bob', claimedTileIds: ids })).status).toBe(200)
    expect(state.pendingClaims.size).toBe(1)

    stalled.finish()
    expect((await stalled.response).status).toBe(400)
    expect(state.pendingClaims.size).toBe(0)
  })

  it('refuses a claim that arrives after someone else has won', async () => {
    const { state, ids } = await roundWithWinnableBob()
    const late = slowClaim(JSON.stringify({ playerName: 'Bob', claimedTileIds: ids }))
    await vi.advanceTimersByTimeAsync(0)
    await post('AAAA/round/claim', { playerName: 'Bob', claimedTileIds: ids })
    late.finish()
    expect((await late.response).status).toBe(409)
    expect(state.sessionStats.winsByName).toEqual({ Bob: 1 })
    expect(state.pendingClaims.size).toBe(0)
  })

  it('leaves the round open and nothing pending after a refused claim', async () => {
    const { state, round, ids } = await roundWithWinnableBob()
    expect((await post('AAAA/round/claim', { playerName: 'Nobody', claimedTileIds: ids })).status).toBe(422)
    expect(round.ended).toBeFalsy()
    expect(state.pendingClaims.size).toBe(0)
  })
})

describe('starting a round twice', () => {
  async function finishedRound() {
    const state = room('AAAA')
    recordPlayedSongs('AAAA', ['zzz'])
    await post('AAAA/round', config)
    state.currentRound!.ended = true
    state.currentRound!.active = false
    ;(state.host as FakeSocket).send.mockClear()
    return state
  }

  it('starts one round for a double tap on Let It Ride', async () => {
    const state = await finishedRound()
    const results = await Promise.all([post('AAAA/round/next-round'), post('AAAA/round/next-round')])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect(await results.find((r) => r.status === 409)!.json()).toEqual({ message: 'A round is already starting' })
    expect(sent(state.host, 'round:start')).toHaveLength(1)
  })

  it('refuses a start from one route while the other is starting', async () => {
    const state = await finishedRound()
    let load!: () => void
    vi.mocked(spotify.getPlaylistTracks).mockImplementationOnce(() => new Promise((resolve) => { load = () => resolve(tracks) }))
    const first = post('AAAA/round/next-round')
    await vi.advanceTimersByTimeAsync(0)
    expect((await post('AAAA/round', config)).status).toBe(409)
    load()
    expect((await first).status).toBe(200)
    expect(sent(state.host, 'round:start')).toHaveLength(1)
  })

  it('allows another start after one that failed', async () => {
    room('AAAA')
    vi.mocked(spotify.getPlaylistTracks).mockRejectedValueOnce(new spotify.SpotifyApiError(500, 'nope'))
    expect((await post('AAAA/round', config)).status).toBe(502)
    expect((await post('AAAA/round', config)).status).toBe(200)
  })

  it('answers 503 when the room is torn down while the playlist loads', async () => {
    const state = room('AAAA')
    vi.mocked(spotify.getPlaylistTracks).mockImplementationOnce(async () => {
      roomSockets.delete('AAAA')
      return tracks
    })
    const res = await post('AAAA/round', config)
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ message: 'Room session not active' })
    expect(state.currentRound).toBeUndefined()
  })

  it('stops the replaced round\'s timers', async () => {
    const state = room('AAAA')
    await post('AAAA/round', { ...config, titleRevealDelay: 5 })
    await post('AAAA/round/play')
    const old = state.currentRound!
    await post('AAAA/round', config)
    expect(old.timers).toEqual({ autoAdvance: undefined, reveal: undefined })
  })

  it('ignores a timer left from a round with the same number', async () => {
    const state = room('AAAA')
    await post('AAAA/round', config)
    await post('AAAA/round/play')
    const replacement = { ...state.currentRound!, timers: {} }
    state.currentRound = replacement
    await vi.advanceTimersByTimeAsync(20_000)
    expect(replacement.currentSongIndex).toBe(0)
  })
})

describe('naming the host', () => {
  it('refuses a name a connected guest is using, and saves nothing', async () => {
    const state = room('AAAA', null)
    state.guests.set('Sam', socket())
    const res = await post('AAAA/round', { ...config, hostName: ' Sam ' })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'name_taken', message: 'A guest is already using that name' })
    expect(getRoomByCode('AAAA')!.host_name).toBeNull()
    expect(state.currentRound).toBeUndefined()
  })

  it('allows the name of a guest who has left', async () => {
    const state = room('AAAA', null)
    state.guests.set('Sam', socket(WebSocket.CLOSED))
    expect((await post('AAAA/round', { ...config, hostName: 'Sam' })).status).toBe(200)
    expect(getRoomByCode('AAAA')!.host_name).toBe('Sam')
  })

  it('tells the room the host\'s name, once', async () => {
    const state = room('AAAA', null)
    const guest = socket()
    state.guests.set('Bob', guest)
    await post('AAAA/round', { ...config, hostName: 'Sam' })
    await post('AAAA/round', { ...config, hostName: 'Other' })
    expect(sent(guest, 'host:named')).toEqual([{ type: 'host:named', hostName: 'Sam' }])
  })
})

describe('one Spotify account, one room', () => {
  async function playing(code: string, clipDuration = 20) {
    const state = room(code)
    await post(`${code}/round`, { ...config, clipDuration })
    await post(`${code}/round/play`)
    await vi.advanceTimersByTimeAsync(0)
    return state
  }

  it('pauses the host\'s other room without sending Spotify a pause', async () => {
    const a = await playing('AAAA')
    await vi.advanceTimersByTimeAsync(3_000)
    const b = room('BBBB')
    await post('BBBB/round', { ...config, clipDuration: 60 })
    vi.mocked(globalThis.fetch).mockClear()
    await post('BBBB/round/play')
    await vi.advanceTimersByTimeAsync(0)

    expect(a.currentRound!.paused).toBe(true)
    expect(a.currentRound!.clipElapsedMs).toBe(3_000)
    expect(sent(a.host, 'song:pause')).toEqual([{ type: 'song:pause', songIndex: 0 }])
    // Only the new room's defensive pause.
    const pauses = vi.mocked(globalThis.fetch).mock.calls.filter((c) => String(c[0]).includes('/pause'))
    expect(pauses).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(30_000)
    expect(a.currentRound!.currentSongIndex).toBe(0)
    expect(b.currentRound!.paused).toBe(false)
  })

  it('drops the other room\'s pending command', async () => {
    const a = await playing('AAAA')
    await post('AAAA/round/pause')
    const pending = a.playbackCommand!.signal
    await playing('BBBB')
    expect(pending.aborted).toBe(true)
  })

  it('leaves another host\'s room alone', async () => {
    const a = await playing('AAAA')
    a.hostUserId = 'someone_else'
    await playing('BBBB')
    expect(a.currentRound!.paused).toBe(false)
    expect(a.playbackCommand!.signal.aborted).toBe(false)
  })
})

describe('returning to a paused game', () => {
  it('does not start music when Spotify is on another track', async () => {
    const state = room('AAAA')
    await post('AAAA/round', config)
    await post('AAAA/round/play')
    await post('AAAA/round/pause')
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(globalThis.fetch).mockClear().mockImplementation(async () =>
      Response.json({ device: { id: 'dev', name: 'd', type: 'Computer' }, item: { uri: 'spotify:track:other' }, is_playing: true, progress_ms: 5 }))

    const res = await post('AAAA/host/resume')

    expect(await res.json()).toMatchObject({ state: 'ok', track: 'spotify:track:other', isPlaying: true })
    expect(state.currentRound!.paused).toBe(true)
    expect(vi.mocked(globalThis.fetch).mock.calls.filter((c) => c[1]?.method === 'PUT')).toEqual([])
  })
})

describe('Spotify refusing a command', () => {
  interface Call { path: 'play' | 'pause' | 'transfer'; token: string; body: { uris?: string[]; position_ms?: number }; at: number }
  let calls: Call[]
  let answer: (call: Call, nth: number) => number
  let state: RoomState
  const to = (path: Call['path']) => calls.filter((c) => c.path === path)
  const failures = () => sent(state.host, 'host:playback-failed')
  const settle = () => vi.advanceTimersByTimeAsync(15_000)
  const tokenIsReplaced = () => vi.spyOn(refresh, 'refreshWithRetry').mockImplementation(async () => {
    upsertHost({ ...getHostById('h')!, access_token: 'new' })
  })

  // A round on its fourth song, so commands go out without a drift read or defensive pause.
  beforeEach(async () => {
    state = room('AAAA')
    await post('AAAA/round', { ...config, clipDuration: 60, startOffset: 60 })
    state.currentRound!.currentSongIndex = 3
    state.currentRound!.paused = false
    state.currentRound!.clipStartedAt = Date.now()
    calls = []
    answer = () => 204
    vi.spyOn(refresh, 'refreshWithRetry').mockResolvedValue(undefined)
    vi.mocked(globalThis.fetch).mockImplementation(async (url, init) => {
      const u = String(url)
      const call: Call = {
        path: u.includes('/play?') ? 'play' : u.includes('/pause?') ? 'pause' : 'transfer',
        token: (init!.headers as Record<string, string>).Authorization.slice('Bearer '.length),
        body: JSON.parse(String(init!.body ?? '{}')),
        at: Date.now(),
      }
      calls.push(call)
      const status = answer(call, to(call.path).length)
      return new Response(null, { status })
    })
  })

  const resume = async () => {
    state.currentRound!.paused = true
    state.currentRound!.clipElapsedMs = 7_000
    await post('AAAA/round/play')
  }
  const named = () => ({ uris: [`spotify:track:${state.currentRound!.playlist[3].id}`], position_ms: 67_000 })

  describe('5xx', () => {
    it('retries a play, joining the song where the clip timer has got to', async () => {
      answer = (_, nth) => (nth === 1 ? 503 : 204)
      await post('AAAA/round/sync')
      await settle()
      expect(to('play').map((c) => c.body.position_ms)).toEqual([60_000, 60_500])
      expect(failures()).toEqual([])
    })

    it('tells the host when it keeps failing', async () => {
      answer = () => 502
      await post('AAAA/round/sync')
      await settle()
      expect(to('play')).toHaveLength(4)
      expect(failures()).toEqual([{ type: 'host:playback-failed', action: 'play' }])
    })

    it('retries a pause', async () => {
      answer = (_, nth) => (nth === 1 ? 500 : 204)
      await post('AAAA/round/pause')
      await settle()
      expect(to('pause')).toHaveLength(2)
      expect(failures()).toEqual([])
    })

    it('retries when the transfer fails', async () => {
      answer = (c, nth) => (nth > 1 ? 204 : c.path === 'play' ? 404 : 503)
      await post('AAAA/round/sync')
      await settle()
      expect(calls.map((c) => c.path)).toEqual(['play', 'transfer', 'play'])
      expect(failures()).toEqual([])
    })

    it('retries when the resend after a transfer fails', async () => {
      answer = (c, nth) => (c.path === 'transfer' ? 204 : nth === 1 ? 404 : nth === 2 ? 503 : 204)
      await post('AAAA/round/sync')
      await settle()
      expect(calls.map((c) => c.path)).toEqual(['play', 'transfer', 'play', 'play'])
      expect(failures()).toEqual([])
    })
  })

  describe('401', () => {
    it('sends once more with the refreshed token, at the current position', async () => {
      vi.mocked(refresh.refreshWithRetry).mockRestore()
      vi.spyOn(refresh, 'refreshWithRetry').mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 2_000))
        upsertHost({ ...getHostById('h')!, access_token: 'new' })
      })
      answer = (c) => (c.token === 't' ? 401 : 204)
      await post('AAAA/round/sync')
      await settle()
      expect(to('play').map((c) => [c.token, c.body.position_ms])).toEqual([['t', 60_000], ['new', 62_000]])
      expect(failures()).toEqual([])
    })

    it('tells the host when there is no new token', async () => {
      answer = () => 401
      await post('AAAA/round/sync')
      await settle()
      expect(to('play')).toHaveLength(1)
      expect(failures()).toEqual([{ type: 'host:playback-failed', action: 'play' }])
    })

    it('tells the host when the new token is refused too', async () => {
      tokenIsReplaced()
      answer = () => 401
      await post('AAAA/round/pause')
      await settle()
      expect(to('pause').map((c) => c.token)).toEqual(['t', 'new'])
      expect(failures()).toEqual([{ type: 'host:playback-failed', action: 'pause' }])
    })

    it('handles a 401 from the transfer the same way', async () => {
      tokenIsReplaced()
      answer = (c, nth) => (c.path === 'transfer' ? (c.token === 't' ? 401 : 204) : nth === 1 ? 404 : 204)
      await post('AAAA/round/sync')
      await settle()
      expect(calls.map((c) => [c.path, c.token])).toEqual([['play', 't'], ['transfer', 't'], ['transfer', 'new'], ['play', 'new']])
      expect(failures()).toEqual([])
    })

    it('does not resend or report a command superseded during the refresh', async () => {
      vi.mocked(refresh.refreshWithRetry).mockImplementation(async () => {
        state.playbackCommand!.abort()
        upsertHost({ ...getHostById('h')!, access_token: 'new' })
      })
      answer = () => 401
      await post('AAAA/round/sync')
      await settle()
      expect(calls).toHaveLength(1)
      expect(failures()).toEqual([])
    })

    it('does not report once the round has ended', async () => {
      vi.mocked(refresh.refreshWithRetry).mockImplementation(async () => { state.currentRound!.active = false })
      answer = () => 401
      await post('AAAA/round/sync')
      await settle()
      expect(failures()).toEqual([])
    })
  })

  describe('after a 404', () => {
    it('tells the host when the transfer is refused', async () => {
      answer = (c) => (c.path === 'transfer' ? 403 : 404)
      await post('AAAA/round/sync')
      await settle()
      expect(failures()).toHaveLength(1)
    })

    it('tells the host when the resend is refused', async () => {
      answer = (c) => (c.path === 'transfer' ? 204 : 404)
      await post('AAAA/round/sync')
      await settle()
      expect(calls.map((c) => c.path)).toEqual(['play', 'transfer', 'play'])
      expect(failures()).toHaveLength(1)
    })

    it('only reports the lost device when the transfer also answers 404', async () => {
      answer = () => 404
      await post('AAAA/round/sync')
      await settle()
      expect(sent(state.host, 'host:sdk-stale')).toHaveLength(1)
      expect(failures()).toEqual([])
    })

    it('does not report a pause refused after the transfer', async () => {
      answer = (c, nth) => (c.path === 'transfer' ? 204 : nth === 1 ? 404 : 403)
      await post('AAAA/round/pause')
      await settle()
      expect(to('pause')).toHaveLength(2)
      expect(failures()).toEqual([])
    })
  })

  describe('other refusals', () => {
    it('names the track when a resume is refused', async () => {
      answer = (c) => (c.body.uris ? 204 : 403)
      await resume()
      await settle()
      expect(to('play').map((c) => c.body)).toEqual([{}, named()])
      expect(failures()).toEqual([])
    })

    it('tells the host when the named track is refused too', async () => {
      answer = () => 403
      await resume()
      await settle()
      expect(to('play')).toHaveLength(2)
      expect(failures()).toHaveLength(1)
    })

    it('tells the host straight away when there is nothing else to try', async () => {
      answer = () => 429
      await post('AAAA/round/sync')
      await settle()
      expect(to('play')).toHaveLength(1)
      expect(failures()).toEqual([{ type: 'host:playback-failed', action: 'play' }])
    })

    it('says nothing about a refused pause', async () => {
      answer = () => 403
      await post('AAAA/round/pause')
      await settle()
      expect(to('pause')).toHaveLength(1)
      expect(failures()).toEqual([])
    })
  })

  it('never reports the defensive pause before the first song', async () => {
    state.currentRound!.currentSongIndex = -1
    state.activeDeviceId = 'dev'
    vi.mocked(globalThis.fetch).mockImplementation(async (url) =>
      new Response(null, { status: String(url).includes('/pause?') ? 503 : 204 }))
    await post('AAAA/round/play')
    await settle()
    expect(failures()).toEqual([])
    expect(vi.mocked(globalThis.fetch).mock.calls.filter((c) => String(c[0]).includes('/pause?'))).toHaveLength(1)
  })
})

describe('running out of songs', () => {
  let plays: { uris?: string[]; position_ms?: number }[]
  let pauses: number
  let spotifyPlayer: () => Response

  beforeEach(() => {
    plays = []
    pauses = 0
    spotifyPlayer = () => new Response(null, { status: 204 })
    vi.mocked(globalThis.fetch).mockImplementation(async (url, init) => {
      if (init?.method !== 'PUT') return spotifyPlayer()
      if (String(url).includes('/play?')) plays.push(JSON.parse(init.body as string))
      if (String(url).includes('/pause?')) pauses++
      return new Response(null, { status: 204 })
    })
  })

  async function lastSongEnded(code = 'AAAA') {
    const state = room(code)
    state.guests.set('Bob', socket())
    await post(`${code}/round`, config)
    const round = state.currentRound!
    round.playlist = round.playlist.slice(0, 5)
    await post(`${code}/round/play`)
    await vi.advanceTimersByTimeAsync(4 * 20_000)
    expect(plays.at(-1)!.uris).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(20_000)
    return { state, round, uris: round.playlist.map((t) => `spotify:track:${t.id}`) }
  }

  function bobWins(round: NonNullable<RoomState['currentRound']>) {
    const card = round.cards.get('Bob')!
    round.songHistory = card.map((t, i) => ({ ...t, songIndex: i }))
    return post('AAAA/round/claim', { playerName: 'Bob', claimedTileIds: card.slice(0, 5).map((t) => t.trackId) })
  }

  it('hands Spotify every song again, the last one heard at the end, then leaves it alone', async () => {
    const { state, uris } = await lastSongEnded()
    expect(sent(state.host, 'songs:exhausted')).toEqual([{ type: 'songs:exhausted', playingOn: true }])
    const list = plays.at(-1)!.uris!
    expect([...list].sort()).toEqual([...uris].sort())
    expect(list.at(-1)).toBe(uris.at(-1))

    const before = plays.length
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(plays).toHaveLength(before)
  })

  it('pauses, resumes where it was, and moves on with Next', async () => {
    const { state, round } = await lastSongEnded()
    const before = pauses
    expect((await post('AAAA/round/pause')).status).toBe(200)
    expect(round.paused).toBe(true)
    expect(pauses).toBe(before + 1)

    expect((await post('AAAA/round/play')).status).toBe(200)
    await vi.advanceTimersByTimeAsync(0)
    expect(plays.at(-1)).toEqual({})
    expect(sent(state.host, 'songs:exhausted')).toHaveLength(2)

    expect((await post('AAAA/round/next')).status).toBe(200)
    await vi.advanceTimersByTimeAsync(0)
    expect(plays.at(-1)!.uris).toHaveLength(5)
  })

  it('carries on after a win, still under the host\'s control', async () => {
    const { round } = await lastSongEnded()
    const before = pauses
    expect((await bobWins(round)).status).toBe(200)
    expect(pauses).toBe(before)
    expect((await post('AAAA/round/pause')).status).toBe(200)
    expect((await post('AAAA/round/play')).status).toBe(200)
  })

  it('gives way to the next game', async () => {
    const { state, round } = await lastSongEnded()
    await bobWins(round)
    expect((await post('AAAA/round/next-round')).status).toBe(200)
    expect((await post('AAAA/round/play')).status).toBe(200)
    await vi.advanceTimersByTimeAsync(0)
    expect(plays.at(-1)!.uris).toEqual([`spotify:track:${state.currentRound!.playlist[0].id}`])
  })

  it('is not dragged back to the last song when the host reconnects', async () => {
    await lastSongEnded()
    spotifyPlayer = () => Response.json({ device: { id: 'dev', name: 'd', type: 'Computer' }, item: { uri: 'spotify:track:t59' }, is_playing: true, progress_ms: 5 })
    const before = plays.length
    expect(await (await post('AAAA/host/resume')).json()).toMatchObject({ state: 'ok' })
    expect(plays).toHaveLength(before)
  })

  it('moves the whole list to a device picked meanwhile', async () => {
    await lastSongEnded()
    expect((await post('AAAA/player/device', { deviceId: 'speaker', deviceType: 'Speaker' })).status).toBe(200)
    expect(plays.at(-1)!.uris).toHaveLength(5)
  })

  it('stops for a game in another of the host\'s rooms', async () => {
    const { round } = await lastSongEnded()
    room('BBBB')
    await post('BBBB/round', config)
    await post('BBBB/round/play')
    expect(round.paused).toBe(true)
  })

  it('stops when the session is deleted', async () => {
    await lastSongEnded()
    const before = pauses
    expect((await app.request('/api/rooms/AAAA', { method: 'DELETE', headers })).status).toBe(204)
    expect(pauses).toBe(before + 1)
  })
})

describe('a win before the songs run out', () => {
  let plays: { uris?: string[] }[]
  let player: object | null

  beforeEach(() => {
    plays = []
    player = null
    vi.mocked(globalThis.fetch).mockImplementation(async (url, init) => {
      if (init?.method !== 'PUT') return player ? Response.json({ device: { id: 'dev', name: 'd', type: 'Computer' }, ...player }) : new Response(null, { status: 204 })
      if (String(url).includes('/play?')) plays.push(JSON.parse(init.body as string))
      return new Response(null, { status: 204 })
    })
  })

  // Bob wins 10 s into the first song: 40 s in, as clips start at 0:30, so 140 s before it ends.
  async function wonMidSong({ paused = false } = {}) {
    const state = room('AAAA')
    state.guests.set('Bob', socket())
    await post('AAAA/round', config)
    const round = state.currentRound!
    await post('AAAA/round/play')
    await vi.advanceTimersByTimeAsync(10_000)
    if (paused) await post('AAAA/round/pause')
    const card = round.cards.get('Bob')!
    round.songHistory = card.map((t, i) => ({ ...t, songIndex: i }))
    expect((await post('AAAA/round/claim', { playerName: 'Bob', claimedTileIds: card.slice(0, 5).map((t) => t.trackId) })).status).toBe(200)
    plays.length = 0
    const song = round.playlist[0]
    return { state, round, song, item: { id: song.id, name: song.title } }
  }
  const wait = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1_000)

  it('lets the song finish, then plays the round\'s songs in full', async () => {
    const { state, round, song } = await wonMidSong()
    await wait(135)
    expect(plays).toEqual([])
    await wait(5)
    expect(plays).toHaveLength(1)
    expect(plays[0].uris).toHaveLength(round.playlist.length)
    expect(plays[0].uris!.at(-1)).toBe(`spotify:track:${song.id}`)
    expect(sent(state.host, 'songs:exhausted')).toHaveLength(1)
    await wait(3600)
    expect(plays).toHaveLength(1)
  })

  it('carries on when Spotify reports the song finished', async () => {
    const { item } = await wonMidSong()
    player = { item, is_playing: false, progress_ms: 0 }
    await wait(140)
    expect(plays).toHaveLength(1)
  })

  it('waits for a song that is running late', async () => {
    const { item } = await wonMidSong()
    player = { item, is_playing: true, progress_ms: 150_000 }
    await wait(140)
    expect(plays).toEqual([])
    player = { item, is_playing: true, progress_ms: 178_500 }
    await wait(30)
    expect(plays).toHaveLength(1)
  })

  it.each([
    ['put on other music', { item: { id: 'theirs', name: 'Theirs' }, is_playing: true, progress_ms: 9_000 }],
    ['paused in the Spotify app', { item: { id: 't0', name: 'x' }, is_playing: false, progress_ms: 60_000 }],
  ])('stays out of the way if the host %s', async (_, spotify) => {
    const { state, round } = await wonMidSong()
    player = spotify
    await wait(600)
    expect(plays).toEqual([])
    expect(round.paused).toBe(true)
    expect(sent(state.host, 'song:pause')).toHaveLength(1)

    await post('AAAA/round/next')
    await wait(0)
    expect(plays.at(-1)!.uris).toHaveLength(round.playlist.length)
  })

  it('pauses and resumes the song, then still carries on', async () => {
    const { round } = await wonMidSong()
    await wait(60)
    expect((await post('AAAA/round/pause')).status).toBe(200)
    await wait(600)
    expect(plays).toEqual([])

    expect((await post('AAAA/round/play')).status).toBe(200)
    await wait(0)
    expect(plays).toEqual([{}])
    expect(round.active).toBe(false)
    await wait(75)
    expect(plays).toHaveLength(1)
    await wait(5)
    expect(plays[1].uris).toHaveLength(round.playlist.length)
  })

  it('goes straight to the list with Next', async () => {
    const { round } = await wonMidSong()
    expect(await (await post('AAAA/round/next')).json()).toMatchObject({ exhausted: true })
    await wait(600)
    expect(plays).toHaveLength(1)
    expect(plays[0].uris).toHaveLength(round.playlist.length)
  })

  it('stays silent if the host had paused before the win', async () => {
    await wonMidSong({ paused: true })
    await wait(600)
    expect(plays).toEqual([])
  })

  it('never interrupts the next game', async () => {
    const { state } = await wonMidSong()
    await wait(60)
    expect((await post('AAAA/round/next-round')).status).toBe(200)
    await post('AAAA/round/play')
    await wait(15)
    await post('AAAA/round/pause')
    plays.length = 0
    await wait(600)
    expect(plays).toEqual([])
    expect(state.currentRound!.playingOn).toBeUndefined()
  })

  it('stops when the session is deleted', async () => {
    await wonMidSong()
    await app.request('/api/rooms/AAAA', { method: 'DELETE', headers })
    await wait(600)
    expect(plays).toEqual([])
  })
})

describe('changing settings on the win screen', () => {
  const patch = (body: unknown) => app.request('/api/rooms/AAAA/round-config', { method: 'PATCH', headers, body: JSON.stringify(body) })

  async function wonRound() {
    const state = room('AAAA')
    state.guests.set('Bob', socket())
    await post('AAAA/round', { ...config, allowCasualMode: true })
    const round = state.currentRound!
    const card = round.cards.get('Bob')!
    round.songHistory = card.map((t, i) => ({ ...t, songIndex: i }))
    await post('AAAA/round/claim', { playerName: 'Bob', claimedTileIds: card.slice(0, 5).map((t) => t.trackId) })
    return state
  }

  it('applies them to the next round and leaves this win screen alone', async () => {
    const state = await wonRound()
    const changes = { clipDuration: 45, titleRevealDelay: 5, audioPreset: 'hype', startOffset: 15 }
    expect((await patch(changes)).status).toBe(200)
    expect(sent(state.guests.get('Bob')!, 'round-config:changed')).toEqual([])

    expect((await post('AAAA/round/next-round')).status).toBe(200)
    expect(sent(state.guests.get('Bob')!, 'round:start').at(-1)).toMatchObject(changes)
  })

  it('turns Casual Mode off for everyone, and gives it back', async () => {
    const state = await wonRound()
    state.playerCasualModes.set('Bob', true)
    await patch({ allowCasualMode: false })
    expect(state.playerCasualModes.get('Bob')).toBe(false)
    await patch({ allowCasualMode: true })
    expect(state.playerCasualModes.get('Bob')).toBe(true)
  })
})
