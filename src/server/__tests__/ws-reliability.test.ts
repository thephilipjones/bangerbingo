import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import { connect as netConnect, type AddressInfo } from 'node:net'
import WebSocket, { type WebSocketServer } from 'ws'
import { initDb, upsertHost, createRoom, setRoomHostName, getRoomByCode } from '../db.ts'

vi.stubEnv('SPOTIFY_CLIENT_ID', 'test_client_id')
vi.stubEnv('SPOTIFY_REDIRECT_URI', 'http://127.0.0.1:3000/auth/callback')
vi.stubEnv('SESSION_SECRET', 'test_session_secret')
vi.stubEnv('NODE_ENV', 'test')

const { setupWebSocketServer, roomSockets, joinRateLimit, emptySessionStats } = await import('../ws.ts')
const { authEvents } = await import('../refresh.ts')
const { signUserId } = await import('../auth.ts')

type Msg = Record<string, unknown>

const CID_A = 'a'.repeat(32)
const CID_B = 'b'.repeat(32)

let server: Server
let wss: WebSocketServer
let port: number
let clients: WebSocket[]

beforeEach(async () => {
  initDb(':memory:')
  roomSockets.clear()
  joinRateLimit.clear()
  upsertHost({ user_id: 'host_1', display_name: 'Host', email: '', access_token: 't', refresh_token: 'r', token_expires_at: Date.now() + 3_600_000 })
  createRoom('AAAA', 'host_1')
  clients = []
  server = createServer()
  wss = setupWebSocketServer(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterEach(async () => {
  for (const ws of clients) ws.terminate()
  for (const ws of wss.clients) ws.terminate()
  roomSockets.clear()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

// ── Helpers ────────────────────────────────────────────────────────────────

function open(query: string, asHost = false) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?${query}`, {
    headers: {
      Origin: `http://127.0.0.1:${port}`,
      ...(asHost ? { Cookie: `session=${signUserId('host_1')}` } : {}),
    },
  })
  clients.push(ws)
  const msgs: Msg[] = []
  ws.on('message', (raw) => msgs.push(JSON.parse(raw.toString())))
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }))
  })
  const next = (type: string) => vi.waitFor(() => {
    const found = msgs.find((m) => m.type === type)
    if (!found) throw new Error(`no ${type} yet`)
    return found
  })
  const send = (msg: Msg) => ws.send(JSON.stringify(msg))
  return { ws, msgs, closed, next, send }
}

function guestQuery(name: string, cid?: string): string {
  const params = new URLSearchParams({ code: 'AAAA', name })
  if (cid !== undefined) params.set('cid', cid)
  return params.toString()
}

const hostQuery = (cid?: string) => (cid === undefined ? 'code=AAAA' : `code=AAAA&cid=${cid}`)

async function joinGuest(name: string, cid?: string) {
  const client = open(guestQuery(name, cid))
  await client.next('session:connect')
  return client
}

async function joinHost(cid?: string) {
  const client = open(hostQuery(cid), true)
  await client.next('session:connect')
  return client
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Everything `observer` hears up to and including a later guest joining. */
async function heardBy(observer: ReturnType<typeof open>): Promise<Msg[]> {
  await delay(50)
  await joinGuest('Barrier')
  await vi.waitFor(() => expect(observer.msgs).toContainEqual({ type: 'player:joined', name: 'Barrier' }))
  return observer.msgs.filter((m) => m.type !== 'session:connect' && m.name !== 'Barrier')
}

function endedRound(winData?: Record<string, unknown>) {
  const tile = { trackId: 't0', title: 'S0', artist: 'A0', albumArtUrl: '' }
  return {
    roundNumber: 1,
    config: { allowCasualMode: false },
    playlist: [],
    cards: new Map([['host_1', [tile]], ['Alice', [tile]]]),
    roundStartPayload: { type: 'round:start', roundNumber: 1 },
    active: false,
    ended: true,
    winData,
    currentSongIndex: 0,
    currentSongRevealed: true,
    songHistory: [],
    paused: false,
    timers: {},
    autoMarkedTileIndices: new Map(),
  } as any
}

function liveRoom(code = 'AAAA') {
  roomSockets.set(code, { host: null, hostUserId: 'host_1', hostHasEverConnected: false, guests: new Map(), sessionStats: emptySessionStats(), playerCasualModes: new Map(), pendingClaims: new Set() })
  return roomSockets.get(code)!
}

// ── Upgrade handling ───────────────────────────────────────────────────────

function upgradeRequest(path: string, origin = `http://127.0.0.1:${port}`): string {
  return [
    `GET ${path} HTTP/1.1`,
    `Host: 127.0.0.1:${port}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
    'Sec-WebSocket-Version: 13',
    `Origin: ${origin}`,
    '', '',
  ].join('\r\n')
}

describe('upgrade handling', () => {
  it('answers 400 to an unparseable request path and keeps serving', async () => {
    const response = await new Promise<string>((resolve, reject) => {
      const socket = netConnect(port, '127.0.0.1', () => socket.write(upgradeRequest('//')))
      let data = ''
      socket.on('data', (chunk) => { data += chunk })
      socket.on('close', () => resolve(data))
      socket.on('error', reject)
    })

    expect(response).toMatch(/^HTTP\/1\.1 400 /)
    await joinGuest('Alice')
  })

  it('survives a socket error on a rejected upgrade', async () => {
    let raw: import('node:stream').Duplex | undefined
    server.on('upgrade', (_req, socket) => { raw = socket })
    const socket = netConnect(port, '127.0.0.1', () => socket.write(upgradeRequest('/nope')))
    socket.on('error', () => {})
    await vi.waitFor(() => expect(raw).toBeDefined())

    expect(() => raw!.emit('error', new Error('read ECONNRESET'))).not.toThrow()
    socket.destroy()
  })
})

// ── Reconnect takeover ─────────────────────────────────────────────────────

describe('guest reconnect takeover', () => {
  it('same cid replaces the open socket with 4010, without left/joined broadcasts', async () => {
    const host = await joinHost()
    const first = await joinGuest('Alice', CID_A)
    await host.next('player:joined')
    host.msgs.length = 0

    const second = await joinGuest('Alice', CID_A)

    expect(await first.closed).toEqual({ code: 4010, reason: 'replaced' })
    expect(await heardBy(host)).toEqual([])
    expect(second.ws.readyState).toBe(WebSocket.OPEN)
    expect(roomSockets.get('AAAA')!.guests.has('Alice')).toBe(true)
  })

  it.each([
    ['a different cid', CID_A, CID_B],
    ['no cid on the newcomer', CID_A, undefined],
    ['no cid on the holder', undefined, CID_A],
    ['no cid on either', undefined, undefined],
    ['a too-short cid', 'short', 'short'],
    ['a too-long cid', 'a'.repeat(65), 'a'.repeat(65)],
    ['a cid with other characters', `${CID_A}!`, `${CID_A}!`],
  ])('refuses the name with 4009 given %s', async (_label, held, offered) => {
    const first = await joinGuest('Alice', held)

    const second = open(guestQuery('Alice', offered))

    expect(await second.closed).toEqual({ code: 4009, reason: 'name taken' })
    expect(first.ws.readyState).toBe(WebSocket.OPEN)
  })

  it('replays the ended round to the new socket', async () => {
    const room = liveRoom()
    const first = await joinGuest('Alice', CID_A)
    room.currentRound = endedRound({ winnerName: 'Alice', winningTileIds: ['t0'], songHistory: [], winnerCard: [] })

    const second = await joinGuest('Alice', CID_A)

    expect(await second.next('round:start')).toMatchObject({ lateJoin: false })
    expect(await second.next('round:win')).toMatchObject({ winnerName: 'Alice' })
    await first.closed
  })

  it('takes over under the new name after a rename', async () => {
    const first = await joinGuest('Alice', CID_A)
    first.send({ type: 'player:rename', newName: 'Alicia' })
    await first.next('player:renamed')

    await joinGuest('Alicia', CID_A)

    expect((await first.closed).code).toBe(4010)
    expect([...roomSockets.get('AAAA')!.guests.keys()]).toEqual(['Alicia'])
  })

  it('ignores messages from a replaced socket that is still sending', async () => {
    const host = await joinHost()
    const first = await joinGuest('Alice', CID_A)
    await host.next('player:joined')
    host.msgs.length = 0
    // Not reading: the close frame goes unseen and this end stays able to send.
    first.ws.pause()
    await joinGuest('Alice', CID_A)

    first.send({ type: 'player:casual-mode-changed', enabled: true })
    first.send({ type: 'player:rename', newName: 'Ghost' })
    first.send({ type: 'guest:leave' })

    expect(await heardBy(host)).toEqual([])
    const room = roomSockets.get('AAAA')!
    expect([...room.guests.keys()].sort()).toEqual(['Alice', 'Barrier'])
    expect(room.playerCasualModes.size).toBe(0)
  })
})

describe('host reconnect takeover', () => {
  it('same cid replaces the open socket with 4010, without host broadcasts', async () => {
    const first = await joinHost(CID_A)
    const guest = await joinGuest('Alice')

    const second = await joinHost(CID_A)

    expect(await first.closed).toEqual({ code: 4010, reason: 'replaced' })
    expect(await heardBy(guest)).toEqual([])
    expect(second.ws.readyState).toBe(WebSocket.OPEN)
    expect(roomSockets.get('AAAA')!.host).not.toBeNull()
  })

  it.each([
    ['a different cid', CID_A, CID_B],
    ['no cid on the newcomer', CID_A, undefined],
    ['no cid on the holder', undefined, CID_A],
    ['a malformed cid', 'short', 'short'],
  ])('refuses with 4003 given %s', async (_label, held, offered) => {
    const first = await joinHost(held)

    const second = open(hostQuery(offered), true)

    expect(await second.closed).toEqual({ code: 4003, reason: 'not your room' })
    expect(first.ws.readyState).toBe(WebSocket.OPEN)
  })

  it('replays the ended round to the new socket', async () => {
    const room = liveRoom()
    await joinHost(CID_A)
    room.currentRound = endedRound()

    const second = await joinHost(CID_A)

    await second.next('round:start')
    await second.next('round:end')
  })

  it('ignores messages from a replaced socket that is still sending', async () => {
    setRoomHostName('AAAA', 'Sarah')
    const first = await joinHost(CID_A)
    const guest = await joinGuest('Alice')
    first.ws.pause()
    await joinHost(CID_A)

    first.send({ type: 'player:casual-mode-changed', enabled: true })
    first.send({ type: 'player:rename', newName: 'Ghost' })

    expect(await heardBy(guest)).toEqual([])
    expect(getRoomByCode('AAAA')!.host_name).toBe('Sarah')
    expect(roomSockets.get('AAAA')!.playerCasualModes.size).toBe(0)
  })
})

// ── Guest using the host's name ────────────────────────────────────────────

describe("guest using the host's name", () => {
  it.each(['Sarah', '  Sarah  '])('refuses %j with 4009 and adds no player', async (name) => {
    setRoomHostName('AAAA', 'Sarah')
    const host = await joinHost()

    const guest = open(guestQuery(name, CID_A))

    expect(await guest.closed).toEqual({ code: 4009, reason: 'name taken' })
    expect(roomSockets.get('AAAA')!.guests.size).toBe(0)
    expect(await heardBy(host)).toEqual([])
  })

  it('refuses a takeover of a slot that now matches the host name', async () => {
    const first = await joinGuest('Sarah', CID_A)
    setRoomHostName('AAAA', 'Sarah')

    const second = open(guestQuery('Sarah', CID_A))

    expect((await second.closed).code).toBe(4009)
    expect(first.ws.readyState).toBe(WebSocket.OPEN)
  })
})

// ── Sign-in events ─────────────────────────────────────────────────────────

describe('sign-in events with several rooms for one host', () => {
  beforeEach(() => {
    createRoom('BBBB', 'host_1')
    // An earlier room with nobody in it.
    liveRoom('AAAA')
  })

  it('auth:degraded reaches every room of the host', async () => {
    const host = open('code=BBBB', true)
    await host.next('session:connect')
    const guest = open('code=BBBB&name=Alice')
    await guest.next('session:connect')

    authEvents.emit('degraded', 'host_1')

    await host.next('auth:degraded')
    await guest.next('auth:degraded')
  })

  it('auth:restored reaches the host socket of every room', async () => {
    const host = open('code=BBBB', true)
    await host.next('session:connect')

    authEvents.emit('restored', 'host_1')

    await host.next('auth:restored')
  })
})

// ── Replay flag ────────────────────────────────────────────────────────────

describe('replayed round:win', () => {
  it.each([
    ['host', () => joinHost()],
    ['guest', () => joinGuest('Alice')],
  ])('is marked replay: true for the %s', async (_role, join) => {
    liveRoom().currentRound = endedRound({ winnerName: 'Alice', winningTileIds: ['t0'], songHistory: [], winnerCard: [], replay: false })

    const client = await join()

    expect(await client.next('round:win')).toMatchObject({ replay: true, winnerName: 'Alice' })
  })
})

// ── Ended round without a winner ───────────────────────────────────────────

describe('ended round without a winner', () => {
  it.each([
    ['host', () => joinHost()],
    ['guest', () => joinGuest('Alice')],
  ])('replays round:end to the %s even while a claim is being processed', async (_role, join) => {
    const room = liveRoom()
    room.currentRound = endedRound()
    room.pendingClaims.add('__claim_pending__')

    const client = await join()

    await client.next('round:end')
  })
})
