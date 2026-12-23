// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/svelte'
import { tick } from 'svelte'
import HostRoomPage from '../pages/HostRoomPage.svelte'
import * as audio from '../lib/winAudio.ts'

class FakeWS extends EventTarget {
  static OPEN = 1
  static all: FakeWS[] = []
  readyState = 1
  constructor(public url = '') { super(); FakeWS.all.push(this) }
  send() {}
  close() { this.readyState = 3 }
  open() { this.dispatchEvent(new Event('open')) }
  msg(data: object) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) })) }
}

type Listener = (payload?: unknown) => unknown

class FakePlayer {
  static all: FakePlayer[] = []
  static throwNext = false
  listeners: Record<string, Listener> = {}
  getOAuthToken: (cb: (token: string) => void) => unknown
  constructor(options: { getOAuthToken: FakePlayer['getOAuthToken'] }) {
    if (FakePlayer.throwNext) {
      FakePlayer.throwNext = false
      throw new Error('boom')
    }
    this.getOAuthToken = options.getOAuthToken
    FakePlayer.all.push(this)
  }
  addListener(name: string, fn: Listener) { this.listeners[name] = fn }
  connect() {}
  disconnect() {}
  activateElement() { return Promise.resolve() }
  emit(name: string, payload?: unknown) { return this.listeners[name]?.(payload) }
}

const card = Array.from({ length: 25 }, (_, i) => ({
  trackId: i === 12 ? '' : `t${i}`, title: `S${i}`, artist: 'A', albumArtUrl: '', ...(i === 12 ? { free: true } : {}),
}))
const history = card.slice(0, 5).map((t, i) => ({ ...t, songIndex: i }))
const roundStart = {
  type: 'round:start', roundNumber: 1, card, titleRevealDelay: 0, clipDuration: 30, startOffset: 0,
  audioPreset: 'minimal', allowCasualMode: true,
}
const playingRound = { ...roundStart, songHistory: history, currentSongIndex: 4, paused: false }
const win = { type: 'round:win', winnerName: 'Al', winningTileIds: ['t0'], songHistory: history, winnerCard: card }

type Route = () => Response | Promise<Response>
let calls: string[]
let routes: Record<string, Route>
const count = (call: string) => calls.filter((c) => c === call).length
const post = (path: string) => `POST /api/rooms/AAAA${path}`

beforeEach(() => {
  FakeWS.all = []
  FakePlayer.all = []
  FakePlayer.throwNext = false
  calls = []
  routes = {}
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('WebSocket', FakeWS)
  vi.stubGlobal('Spotify', { Player: FakePlayer })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const call = `${init?.method ?? 'GET'} ${url}`
    calls.push(call)
    return routes[call]?.() ?? Response.json({ devices: [] })
  }))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function settle() {
  for (let i = 0; i < 5; i++) {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0)
    else await new Promise((r) => setTimeout(r, 0))
    await tick()
  }
}

async function mountHost() {
  const onRoundEnded = vi.fn()
  const view = render(HostRoomPage, { code: 'AAAA', onRoundEnded, onSessionEnded: vi.fn() })
  const ws = FakeWS.all[0]
  ws.open()
  ws.msg({ type: 'session:connect', players: [], hostName: 'Host' })
  await settle()
  return { view, ws }
}

async function send(ws: FakeWS, data: object) {
  ws.msg(data)
  await settle()
}

it('identifies the tab on the WebSocket URL', async () => {
  await mountHost()
  const url = new URL(FakeWS.all[0].url)
  expect(url.searchParams.get('code')).toBe('AAAA')
  expect(url.searchParams.get('cid')).toBeTruthy()
})

describe('Tap to resume', () => {
  beforeEach(() => {
    routes[post('/host/resume')] = () => Response.json({ state: 'spotify-paused' })
  })

  async function mountWithChip(round: object = playingRound) {
    const mounted = await mountHost()
    await send(mounted.ws, round)
    await mounted.view.findByRole('button', { name: 'Tap to resume' })
    calls = []
    return mounted
  }
  const chip = (view: Awaited<ReturnType<typeof mountHost>>['view']) =>
    view.queryByRole('button', { name: 'Tap to resume' })

  it('rejoins the song when the game thinks it is playing, without pausing', async () => {
    const { view } = await mountWithChip()
    await fireEvent.click(chip(view)!)
    await settle()

    expect(calls).toEqual([post('/round/sync')])
    expect(chip(view)).toBeNull()
  })

  it('plays when the game is paused', async () => {
    const { view } = await mountWithChip({ ...playingRound, paused: true })
    await fireEvent.click(chip(view)!)
    await settle()

    expect(calls).toEqual([post('/round/play')])
    expect(chip(view)).toBeNull()
  })

  it('stays and reports the failure', async () => {
    routes[post('/round/sync')] = () => new Response(null, { status: 502 })
    const { view } = await mountWithChip()
    await fireEvent.click(chip(view)!)
    await settle()

    expect(chip(view)).toBeTruthy()
    expect(view.queryByText(/Playback control failed/)).toBeTruthy()
  })

  it('waits for the browser player while it reconnects', async () => {
    const { view, ws } = await mountWithChip()
    await send(ws, { type: 'auth:restored' })
    await fireEvent.click(chip(view)!)
    await settle()
    expect(count(post('/round/sync'))).toBe(0)

    await FakePlayer.all.at(-1)!.emit('ready', { device_id: 'd1' })
    await settle()
    expect(count(post('/round/sync'))).toBe(1)
  })

  it('survives the round being resent after Spotify has answered', async () => {
    const { view, ws } = await mountWithChip()
    await send(ws, playingRound)
    expect(chip(view)).toBeTruthy()
  })

  it.each([
    { type: 'song:start', title: 'S5', artist: 'A', trackId: 't5', songIndex: 5 },
    win,
    { type: 'round:end' },
    { type: 'songs:exhausted' },
  ])('goes away on $type', async (message) => {
    vi.spyOn(audio, 'playWinAudio').mockImplementation(() => {})
    const { view, ws } = await mountWithChip()
    await send(ws, message)

    expect(chip(view)).toBeNull()
  })
})

describe('when the songs run out', () => {
  const button = (view: Awaited<ReturnType<typeof mountHost>>['view'], name: string) => view.queryByRole('button', { name })

  it('shows that music plays on, with working controls, also after a win', async () => {
    vi.spyOn(audio, 'playWinAudio').mockImplementation(() => {})
    const { view, ws } = await mountHost()
    await send(ws, playingRound)
    await send(ws, { type: 'songs:exhausted', playingOn: true })
    expect(view.queryByText('All songs played')).toBeTruthy()

    await send(ws, win)
    await fireEvent.click(button(view, 'Pause')!)
    expect(count(post('/round/pause'))).toBe(1)
    await send(ws, { type: 'song:pause', songIndex: 4 })
    expect(button(view, 'Play')).toBeTruthy()

    await send(ws, { ...roundStart, roundNumber: 2, songHistory: [], paused: false })
    expect(view.queryByText('All songs played')).toBeNull()
  })

  it('keeps the controls working after an ordinary win', async () => {
    vi.spyOn(audio, 'playWinAudio').mockImplementation(() => {})
    const { view, ws } = await mountHost()
    await send(ws, playingRound)
    await send(ws, win)
    await fireEvent.click(button(view, 'Pause')!)
    expect(count(post('/round/pause'))).toBe(1)

    await send(ws, { type: 'songs:exhausted', playingOn: true })
    expect(view.queryByText('Round over')).toBeTruthy()
    expect(view.queryByText('All songs played')).toBeNull()
  })

  it('is still shown after a reconnect', async () => {
    const { view, ws } = await mountHost()
    await send(ws, { ...playingRound, playingOn: true })
    expect(view.queryByText('All songs played')).toBeTruthy()
    expect(button(view, 'Pause')).toBeTruthy()
  })
})

describe('Let It Ride', () => {
  beforeEach(() => { vi.spyOn(audio, 'playWinAudio').mockImplementation(() => {}) })

  async function mountWon() {
    const mounted = await mountHost()
    await send(mounted.ws, playingRound)
    await send(mounted.ws, win)
    return mounted
  }

  it('sends one request for a double tap, and another once it has finished', async () => {
    let answer!: (res: Response) => void
    routes[post('/round/next-round')] = () => new Promise<Response>((r) => { answer = r })
    const { view } = await mountWon()
    const button = view.getByRole('button', { name: 'Let It Ride' })

    await fireEvent.click(button)
    await fireEvent.click(button)
    expect(count(post('/round/next-round'))).toBe(1)

    answer(new Response(null, { status: 502 }))
    await settle()
    await fireEvent.click(button)
    expect(count(post('/round/next-round'))).toBe(2)
  })

  it('says nothing when a round is already starting', async () => {
    routes[post('/round/next-round')] = () => Response.json({ message: 'A round is already starting' }, { status: 409 })
    const { view } = await mountWon()
    await fireEvent.click(view.getByRole('button', { name: 'Let It Ride' }))
    await settle()

    expect(view.queryByRole('alert')).toBeNull()
  })

  it('keeps the message for a round that has not ended', async () => {
    routes[post('/round/next-round')] = () => Response.json({ message: 'Round still active' }, { status: 409 })
    const { view } = await mountWon()
    await fireEvent.click(view.getByRole('button', { name: 'Let It Ride' }))
    await settle()

    expect(view.queryByText("Previous round hasn't ended yet")).toBeTruthy()
  })
})

describe('win jingle', () => {
  it.each([
    { replay: false, plays: 1 },
    { replay: true, plays: 0 },
  ])('plays $plays time(s) when replay is $replay', async ({ replay, plays }) => {
    const spy = vi.spyOn(audio, 'playWinAudio').mockImplementation(() => {})
    const { view, ws } = await mountHost()
    await send(ws, playingRound)
    await send(ws, replay ? { ...win, replay } : win)

    expect(view.getByRole('button', { name: 'Let It Ride' })).toBeTruthy()
    expect(spy).toHaveBeenCalledTimes(plays)
  })
})

describe('browser player', () => {
  const TOKEN = 'GET /auth/token'
  const unavailable = /Browser playback unavailable/

  async function askForToken() {
    const callback = vi.fn()
    await FakePlayer.all.at(-1)!.getOAuthToken(callback)
    await settle()
    return callback
  }

  it('passes the token on', async () => {
    routes[TOKEN] = () => Response.json({ accessToken: 'abc' })
    await mountHost()
    expect(await askForToken()).toHaveBeenCalledWith('abc')
  })

  it.each([401, 403])('gives up and asks for a new login on %i', async (status) => {
    routes[TOKEN] = () => Response.json({ message: 'no' }, { status })
    const { view } = await mountHost()
    const callback = await askForToken()

    expect(callback).not.toHaveBeenCalled()
    expect(count(TOKEN)).toBe(1)
    expect(view.queryByText(/Spotify auth expired/)).toBeTruthy()
    expect(view.queryByText(unavailable)).toBeTruthy()
  })

  it.each([
    ['503', () => new Response(null, { status: 503 })],
    ['a network error', () => Promise.reject(new TypeError('offline'))],
  ] as [string, Route][])('tries once more a second after %s', async (_name, failure) => {
    vi.useFakeTimers()
    let attempts = 0
    routes[TOKEN] = () => (++attempts === 1 ? failure() : Response.json({ accessToken: 'abc' }))
    const { view } = await mountHost()
    const callback = vi.fn()
    void FakePlayer.all[0].getOAuthToken(callback)
    await vi.advanceTimersByTimeAsync(999)
    expect(count(TOKEN)).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    await settle()

    expect(callback).toHaveBeenCalledWith('abc')
    expect(view.queryByText(unavailable)).toBeNull()
  })

  it('marks the player failed when the second try fails too', async () => {
    vi.useFakeTimers()
    routes[TOKEN] = () => new Response(null, { status: 503 })
    const { view } = await mountHost()
    const callback = vi.fn()
    void FakePlayer.all[0].getOAuthToken(callback)
    await vi.advanceTimersByTimeAsync(5000)
    await settle()

    expect(count(TOKEN)).toBe(2)
    expect(callback).not.toHaveBeenCalled()
    expect(view.queryByText(unavailable)).toBeTruthy()
    expect(view.queryByText(/Spotify auth expired/)).toBeNull()
  })

  it('does nothing more once the page is gone', async () => {
    vi.useFakeTimers()
    routes[TOKEN] = () => new Response(null, { status: 503 })
    const { view } = await mountHost()
    void FakePlayer.all[0].getOAuthToken(vi.fn())
    await vi.advanceTimersByTimeAsync(0)
    view.unmount()
    await vi.advanceTimersByTimeAsync(5000)

    expect(count(TOKEN)).toBe(1)
  })

  it('can restart again after a restart fails', async () => {
    const { ws } = await mountHost()
    await send(ws, { type: 'auth:restored' })
    FakePlayer.all[1].emit('authentication_error')
    await send(ws, { type: 'auth:restored' })

    expect(FakePlayer.all).toHaveLength(3)
  })

  it('can restart again after the reconnect times out', async () => {
    vi.useFakeTimers()
    const { ws } = await mountHost()
    await send(ws, { type: 'auth:restored' })
    await vi.advanceTimersByTimeAsync(12_000)
    await send(ws, { type: 'auth:restored' })

    expect(FakePlayer.all).toHaveLength(3)
  })

  it('can restart again after a restart throws', async () => {
    const { ws } = await mountHost()
    FakePlayer.throwNext = true
    await send(ws, { type: 'auth:restored' })
    await send(ws, { type: 'auth:restored' })

    expect(FakePlayer.all).toHaveLength(2)
  })

  it('ignores a replaced player', async () => {
    const { view, ws } = await mountHost()
    await send(ws, { type: 'auth:restored' })
    FakePlayer.all[0].emit('account_error')
    await settle()

    expect(view.queryByText(unavailable)).toBeNull()
    expect(view.queryByText('Reconnecting playback…')).toBeTruthy()
  })
})

describe('phone host', () => {
  it('asks the host to open Spotify when the device has vanished', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone)')
    routes['GET /api/rooms/AAAA/player/devices'] = () => Response.json({
      devices: [{ id: 'p1', name: 'Phone', type: 'Smartphone', is_active: true, is_restricted: false }],
    })
    const { view, ws } = await mountHost()
    expect(view.queryByText(/Open Spotify on your phone/)).toBeNull()

    await send(ws, { type: 'host:sdk-stale' })

    expect(view.queryByText(/Open Spotify on your phone/)).toBeTruthy()
    expect(view.getByRole('button', { name: 'Refresh' })).toBeTruthy()
    expect(FakePlayer.all).toHaveLength(0)
  })
})

describe('switching device from the banner', () => {
  it('says so when it fails, for a few seconds', async () => {
    vi.useFakeTimers()
    routes['GET /api/rooms/AAAA/player/devices'] = () => Response.json({
      devices: [{ id: 'k1', name: 'Kitchen', type: 'Speaker', is_active: false, is_restricted: false }],
    })
    routes[post('/player/device')] = () => new Response(null, { status: 502 })
    const { view } = await mountHost()
    FakePlayer.all[0].emit('initialization_error')
    await settle()
    await fireEvent.click(view.getByRole('button', { name: 'Pick a device' }))
    await settle()
    await fireEvent.click(view.getByRole('option', { name: /Kitchen/ }))
    await settle()

    const message = "Couldn't switch device — try another one"
    expect(view.queryByText(message)).toBeTruthy()
    await vi.advanceTimersByTimeAsync(4000)
    await tick()
    expect(view.queryByText(message)).toBeNull()
  })
})
