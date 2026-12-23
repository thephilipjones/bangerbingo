import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createAdaptorServer } from '@hono/node-server'
import type { AddressInfo } from 'node:net'
import WebSocket from 'ws'
import { initDb, upsertHost, createRoom } from '../db.ts'

vi.stubEnv('SPOTIFY_CLIENT_ID', 'test_client_id')
vi.stubEnv('SPOTIFY_CLIENT_SECRET', 'test_secret')
vi.stubEnv('SPOTIFY_REDIRECT_URI', 'http://127.0.0.1:3000/auth/callback')
vi.stubEnv('SESSION_SECRET', 'test_session_secret')
vi.stubEnv('PORT', '3000')
vi.stubEnv('NODE_ENV', 'test')

const { app } = await import('../index.ts')
const { setupWebSocketServer, roomSockets, joinRateLimit, persistRoomState, rehydrateRooms } = await import('../ws.ts')
const { SUGGESTION_GRACE_MS, expireSuggestionIfGone } = await import('../suggestions.ts')
const { signUserId } = await import('../auth.ts')
const { PRESETS } = await import('../music/presets.ts')
const spotify = await import('../music/spotify.ts')

const [ROCK, DISCO] = PRESETS
const LINK_ID = '1AbCdEfGhIjKlMnOpQrStU'
const TRACKS = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, title: `S${i}`, artist: 'A', albumArtUrl: '', durationMs: 180_000 }))

let server: ReturnType<typeof createAdaptorServer>
let port: number
const sockets: WebSocket[] = []

beforeEach(async () => {
  initDb(':memory:')
  roomSockets.clear()
  joinRateLimit.clear()
  upsertHost({ user_id: 'host_1', display_name: 'H', email: 'h@example.com', access_token: 'tok', refresh_token: 'ref', token_expires_at: Date.now() + 3_600_000 })
  createRoom('ABCD', 'host_1')
  vi.spyOn(spotify, 'getPlaylistTracks').mockResolvedValue(TRACKS)
  vi.spyOn(spotify, 'getPlaylistMeta').mockResolvedValue({ name: 'Road Trip', owner: 'x', trackCount: 84 })
  server = createAdaptorServer({ fetch: app.fetch })
  setupWebSocketServer(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const s of sockets.splice(0)) s.terminate()
  roomSockets.clear()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

type Msg = Record<string, any>
async function join(name: string | null) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?code=ABCD${name === null ? '' : `&name=${name}`}`, {
    headers: { Origin: `http://127.0.0.1:${port}`, ...(name === null ? { Cookie: `session=${signUserId('host_1')}` } : {}) },
  })
  sockets.push(ws)
  const log: Msg[] = []
  ws.on('message', (raw) => log.push(JSON.parse(raw.toString())))
  await vi.waitFor(() => expect(log.some((m) => m.type === 'session:connect')).toBe(true))
  return { ws, log, send: (m: object) => ws.send(JSON.stringify(m)) }
}
const picks = () => Array.from(roomSockets.get('ABCD')?.suggestions ?? [], ([who, s]) => [who, s.name])
const latest = (log: Msg[]) => log.filter((m) => m.type === 'suggestions:updated').at(-1)?.suggestions

describe('playlist suggestions', () => {
  it('gives each guest one pick that everyone sees; changing it goes to the back of the line', async () => {
    const host = await join(null)
    const ann = await join('Ann')
    const bo = await join('Bo')
    ann.send({ type: 'suggestion:set', playlistId: ROCK.playlistId })
    await vi.waitFor(() => expect(picks()).toHaveLength(1))
    bo.send({ type: 'suggestion:set', playlistId: ROCK.playlistId })
    await vi.waitFor(() => expect(picks()).toHaveLength(2))
    ann.send({ type: 'suggestion:set', playlistId: DISCO.playlistId })
    const expected = [
      { playerName: 'Bo', playlistId: ROCK.playlistId, name: ROCK.name, description: ROCK.description },
      { playerName: 'Ann', playlistId: DISCO.playlistId, name: DISCO.name, description: DISCO.description },
    ]
    await vi.waitFor(() => expect(latest(host.log)).toEqual(expected))
    await vi.waitFor(() => expect(latest(bo.log)).toEqual(expected))
    // Someone joining later gets them too
    const cy = await join('Cy')
    await vi.waitFor(() => expect(latest(cy.log)).toEqual(expected))

    ann.send({ type: 'suggestion:clear' })
    await vi.waitFor(() => expect(picks()).toEqual([['Bo', ROCK.name]]))
  })

  it('looks up a pasted playlist, and refuses one that cannot be played', async () => {
    const ann = await join('Ann')
    ann.send({ type: 'suggestion:set', playlistId: LINK_ID })
    await vi.waitFor(() => expect(latest(ann.log)).toEqual([{ playerName: 'Ann', playlistId: LINK_ID, name: 'Road Trip', description: '84 songs' }]))

    vi.mocked(spotify.getPlaylistTracks).mockRejectedValue(new spotify.SpotifyApiError(404, ''))
    ann.send({ type: 'suggestion:set', playlistId: '2AbCdEfGhIjKlMnOpQrStU' })
    await vi.waitFor(() => expect(ann.log.at(-1)).toMatchObject({ type: 'suggestion:rejected', message: expect.stringMatching(/public/) }))
    expect(picks()).toEqual([['Ann', 'Road Trip']]) // the earlier pick stands
  })

  it('keeps a later choice when an earlier link is slow to check', async () => {
    let finish!: (t: typeof TRACKS) => void
    vi.mocked(spotify.getPlaylistTracks).mockReturnValue(new Promise((r) => { finish = r }))
    const ann = await join('Ann')
    ann.send({ type: 'suggestion:set', playlistId: LINK_ID })
    ann.send({ type: 'suggestion:set', playlistId: ROCK.playlistId })
    await vi.waitFor(() => expect(picks()).toEqual([['Ann', ROCK.name]]))
    finish(TRACKS)
    await new Promise((r) => setTimeout(r, 20))
    expect(picks()).toEqual([['Ann', ROCK.name]])
  })

  it('limits how many links a room can check', async () => {
    const ann = await join('Ann')
    for (let i = 0; i < 25; i++) ann.send({ type: 'suggestion:set', playlistId: LINK_ID })
    await vi.waitFor(() => expect(ann.log.some((m) => m.type === 'suggestion:rejected' && /Too many/.test(m.message))).toBe(true))
    expect(spotify.getPlaylistTracks).toHaveBeenCalledTimes(20)
  })

  it('follows a rename, survives a dropped connection, and goes when the guest leaves', async () => {
    const ann = await join('Ann')
    ann.send({ type: 'suggestion:set', playlistId: ROCK.playlistId })
    await vi.waitFor(() => expect(picks()).toHaveLength(1))
    ann.send({ type: 'player:rename', newName: 'Anna' })
    await vi.waitFor(() => expect(picks()).toEqual([['Anna', ROCK.name]]))
    ann.ws.terminate()
    await vi.waitFor(() => expect(roomSockets.get('ABCD')!.guests.size).toBe(0))
    expect(picks()).toEqual([['Anna', ROCK.name]])
    const back = await join('Anna')
    back.send({ type: 'guest:leave' })
    await vi.waitFor(() => expect(picks()).toEqual([]))
  })

  it('drops the pick of a guest who never comes back', async () => {
    await join('Ann')
    const room = roomSockets.get('ABCD')!
    room.suggestions = new Map([['Ann', ROCK], ['Gone', DISCO]])
    vi.useFakeTimers()
    expireSuggestionIfGone('ABCD', room, 'Ann')
    expireSuggestionIfGone('ABCD', room, 'Gone')
    vi.advanceTimersByTime(SUGGESTION_GRACE_MS)
    expect(picks()).toEqual([['Ann', ROCK.name]])
  })

  it('survives a server restart', async () => {
    await join('Ann')
    roomSockets.get('ABCD')!.suggestions = new Map([['Ann', ROCK]])
    persistRoomState('ABCD')
    roomSockets.clear()
    rehydrateRooms()
    expect(picks()).toEqual([['Ann', ROCK.name]])
  })

  it('clears a playlist once it is played, and keeps the settings when starting one after a win', async () => {
    const host = await join(null)
    const post = (path: string, body: object) => app.request(`/api/rooms/ABCD/${path}`, {
      method: 'POST', headers: { Cookie: `session=${signUserId('host_1')}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    const room = roomSockets.get('ABCD')!
    room.suggestions = new Map([['Ann', ROCK], ['Bo', DISCO], ['Cy', DISCO]])
    expect((await post('round', { playlistId: ROCK.playlistId, clipDuration: 20, titleRevealDelay: 5, songMix: 'top' })).status).toBe(200)
    expect(picks().map(([who]) => who)).toEqual(['Bo', 'Cy'])

    room.currentRound!.active = false
    room.currentRound!.ended = true
    expect((await post('round/next-round', { playlistId: 'nope' })).status).toBe(400)
    expect((await post('round/next-round', { playlistId: DISCO.playlistId })).status).toBe(200)
    expect(room.pendingRound).toMatchObject({ playlistId: DISCO.playlistId, playlistName: DISCO.name, clipDuration: 20, roundNumber: 2 })
    expect(room.pendingRound!.songMix).toBeUndefined()
    expect(picks()).toEqual([])
    await vi.waitFor(() => expect(host.log.filter((m) => m.type === 'round:start').at(-1)).toMatchObject({ playlistName: DISCO.name }))
  })

  it('serves the preset list to guests of a real room only', async () => {
    expect((await app.request('/api/rooms/ABCD/presets')).status).toBe(200)
    expect((await app.request('/api/rooms/ZZZZ/presets')).status).toBe(404)
  })
})
