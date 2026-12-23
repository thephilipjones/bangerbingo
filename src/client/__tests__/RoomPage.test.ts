// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/svelte'
import { tick } from 'svelte'
import RoomPage from '../pages/RoomPage.svelte'
import * as audio from '../lib/winAudio.ts'
import { buildWsUrl } from '../lib/wsUrl.ts'

class FakeWS extends EventTarget {
  static OPEN = 1
  static all: FakeWS[] = []
  readyState = 1
  sent: string[] = []
  constructor(public url = '') { super(); FakeWS.all.push(this) }
  send(data: string) { this.sent.push(data) }
  close() { this.readyState = 3 }
  msg(payload: object) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(payload) })) }
  drop(code: number) {
    this.readyState = 3
    this.dispatchEvent(Object.assign(new Event('close'), { code }))
  }
}

const card = Array.from({ length: 25 }, (_, i) => ({
  trackId: `t${i}`, title: `S${i}`, artist: 'A', albumArtUrl: '', ...(i === 12 ? { free: true } : {}),
}))
const start = { type: 'round:start', roundNumber: 1, card, titleRevealDelay: 0, audioPreset: 'minimal' }
const win = { type: 'round:win', winnerName: 'Al', winningTileIds: ['t0'], songHistory: [], winnerCard: card }

async function settle() {
  await new Promise((r) => setTimeout(r, 0))
  await tick()
}

function renderRoom(props: { hostName?: string | null } = {}) {
  const ws = new FakeWS()
  const view = render(RoomPage, { name: 'Bob', code: 'AAAA', ws: ws as unknown as WebSocket, ...props })
  return { ws, ...view }
}

beforeEach(() => {
  FakeWS.all = []
  localStorage.clear()
  vi.stubGlobal('WebSocket', FakeWS)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('win jingle', () => {
  it('plays for a live win and stays quiet when a reconnect replays it', async () => {
    const play = vi.spyOn(audio, 'playWinAudio').mockImplementation(() => {})
    const { ws, queryByText } = renderRoom()
    ws.msg(start)
    ws.msg(win)
    ws.msg({ type: 'session:connect', players: [] })
    ws.msg(start)
    ws.msg({ ...win, replay: true })
    await settle()
    expect(play).toHaveBeenCalledTimes(1)
    expect(queryByText('Al got BINGO')).toBeTruthy()
  })
})

describe('after the host ends the session', () => {
  it.each([
    ['closed for good', 1000],
    ['dropped', 1006],
  ])('shows no connection banner when the socket is %s', async (_label, code) => {
    const { ws, queryByText } = renderRoom()
    ws.msg({ type: 'session:end' })
    ws.drop(code)
    await settle()
    expect(queryByText('This session has ended.')).toBeTruthy()
    expect(queryByText(/Connection lost|Reconnecting/)).toBeNull()
  })
})

describe('host name', () => {
  it.each(['session:connect', 'host:named'])('is taken from %s', async (type) => {
    const { ws, queryByText } = renderRoom({ hostName: null })
    ws.msg({ type, players: ['Bob'], hostName: 'Philly' })
    await settle()
    expect(queryByText('Philly')).toBeTruthy()
  })
})

describe('reconnect URL', () => {
  it('uses the shared URL for the current name, including after a rename', async () => {
    vi.useFakeTimers()
    const { ws } = renderRoom()
    ws.drop(1006)
    await vi.advanceTimersByTimeAsync(1000)
    const second = FakeWS.all.at(-1)!
    expect(second.url).toBe(buildWsUrl('AAAA', 'Bob'))

    second.dispatchEvent(new Event('open'))
    second.msg({ type: 'player:renamed', oldName: 'Bob', newName: 'Rob' })
    second.drop(1006)
    await vi.advanceTimersByTimeAsync(1000)
    expect(FakeWS.all.at(-1)!.url).toBe(buildWsUrl('AAAA', 'Rob'))
  })
})

describe('a claim lost to a network blip', () => {
  it('is sent again by the page', async () => {
    vi.useFakeTimers()
    const fetchSpy = vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue({ status: 200 })
    vi.stubGlobal('fetch', fetchSpy)
    const { ws, getByRole } = renderRoom()
    const played = card.slice(0, 5).map((t, songIndex) => ({ ...t, songIndex }))
    ws.msg({ ...start, songHistory: played })
    await vi.advanceTimersByTimeAsync(0)
    for (const i of [0, 1, 2, 3, 4]) await fireEvent.click(getByRole('button', { name: new RegExp(`^S${i} by`) }))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })
})
