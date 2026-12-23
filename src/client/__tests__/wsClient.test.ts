import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createWsClient, computeBackoffDelay, type WsClient, type WsState } from '../lib/wsClient.ts'

// ── Fake WebSocket ─────────────────────────────────────────────────────────

class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  static instances: FakeSocket[] = []

  url: string
  readyState = FakeSocket.CONNECTING
  sent: string[] = []
  private listeners: Record<string, ((ev: unknown) => void)[]> = {}

  constructor(url: string) {
    this.url = url
    FakeSocket.instances.push(this)
  }

  addEventListener(type: string, cb: (ev: unknown) => void) {
    (this.listeners[type] ??= []).push(cb)
  }

  send(data: string) {
    if (this.readyState !== FakeSocket.OPEN) return
    this.sent.push(data)
  }

  close(code = 1005, reason = '') {
    if (this.readyState === FakeSocket.CLOSED) return
    this.readyState = FakeSocket.CLOSED
    this.dispatch('close', { code, reason })
  }

  // Test-only API
  simulateOpen() {
    this.readyState = FakeSocket.OPEN
    this.dispatch('open', {})
  }
  simulateMessage(data: unknown) {
    this.dispatch('message', { data: typeof data === 'string' ? data : JSON.stringify(data) })
  }
  simulateDrop(code = 1006) {
    if (this.readyState === FakeSocket.CLOSED) return
    this.readyState = FakeSocket.CLOSED
    this.dispatch('close', { code })
  }

  private dispatch(type: string, ev: unknown) {
    (this.listeners[type] ?? []).slice().forEach((cb) => cb(ev))
  }
}

function latest(): FakeSocket {
  return FakeSocket.instances[FakeSocket.instances.length - 1]
}

function makeHarness(extra: { onDead?: (code: number) => void } = {}) {
  const messages: unknown[] = []
  const states: WsState[] = []
  const client = createWsClient({
    url: 'ws://test.local/ws',
    onMessage: (m) => messages.push(m),
    onStateChange: (s) => states.push(s),
    onDead: extra.onDead,
    WebSocketCtor: FakeSocket as unknown as typeof WebSocket,
  })
  return { client, messages, states }
}

beforeEach(() => {
  FakeSocket.instances = []
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('computeBackoffDelay', () => {
  it('returns 1s / 2s / 4s / 8s / 16s for attempts 0..4', () => {
    expect(computeBackoffDelay(0)).toBe(1000)
    expect(computeBackoffDelay(1)).toBe(2000)
    expect(computeBackoffDelay(2)).toBe(4000)
    expect(computeBackoffDelay(3)).toBe(8000)
    expect(computeBackoffDelay(4)).toBe(16000)
  })

  it('caps at 16s for attempts >= 5', () => {
    expect(computeBackoffDelay(5)).toBe(16000)
    expect(computeBackoffDelay(12)).toBe(16000)
  })

  it('clamps negative attempt to 1s', () => {
    expect(computeBackoffDelay(-1)).toBe(1000)
  })
})

describe('createWsClient — pong reply', () => {
  it('replies {type:"pong", t:X} when server sends {type:"ping", t:X}', () => {
    const { client } = makeHarness()
    latest().simulateOpen()
    latest().simulateMessage({ type: 'ping', t: 12345 })
    expect(latest().sent).toContain(JSON.stringify({ type: 'pong', t: 12345 }))
    // Ping is handled internally — it should not bubble up to onMessage
    client.send({ noop: true }) // ensures no throw
  })

  it('does not forward ping messages to onMessage', () => {
    const { messages } = makeHarness()
    latest().simulateOpen()
    latest().simulateMessage({ type: 'ping', t: 1 })
    expect(messages).toEqual([])
  })

  it('forwards non-ping messages to onMessage', () => {
    const { messages } = makeHarness()
    latest().simulateOpen()
    latest().simulateMessage({ type: 'song:start', title: 'x' })
    expect(messages).toEqual([{ type: 'song:start', title: 'x' }])
  })
})

describe('createWsClient — onResume', () => {
  it('does NOT fire on the first successful open', () => {
    const { client } = makeHarness()
    const resume = vi.fn()
    client.onResume(resume)
    latest().simulateOpen()
    expect(resume).not.toHaveBeenCalled()
  })

  it('fires on reconnect (open → reconnecting → open)', () => {
    const { client } = makeHarness()
    const resume = vi.fn()
    client.onResume(resume)
    latest().simulateOpen()
    latest().simulateDrop(1006)
    vi.advanceTimersByTime(1000) // backoff delay 0 = 1s
    expect(FakeSocket.instances.length).toBe(2)
    latest().simulateOpen()
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it('returns an unsubscribe function', () => {
    const { client } = makeHarness()
    const resume = vi.fn()
    const unsub = client.onResume(resume)
    latest().simulateOpen()
    unsub()
    latest().simulateDrop(1006)
    vi.advanceTimersByTime(1000)
    latest().simulateOpen()
    expect(resume).not.toHaveBeenCalled()
  })
})

describe('createWsClient — failed attempts', () => {
  it('keeps retrying after more than 10 consecutive failures, never dead', () => {
    const deadCodes: number[] = []
    const { client, states } = makeHarness({ onDead: (c) => deadCodes.push(c) })
    for (let i = 0; i < 12; i++) {
      latest().simulateDrop(1006)
      vi.advanceTimersByTime(16_000)
    }
    expect(FakeSocket.instances.length).toBe(13)
    expect(client.getState()).toBe('reconnecting')
    expect(states).not.toContain('dead')
    expect(deadCodes).toEqual([])
  })

  it('caps the retry delay at 16s', () => {
    makeHarness()
    for (let i = 0; i < 8; i++) {
      latest().simulateDrop(1006)
      vi.advanceTimersByTime(16_000)
    }
    const before = FakeSocket.instances.length
    latest().simulateDrop(1006)
    vi.advanceTimersByTime(15_999)
    expect(FakeSocket.instances.length).toBe(before)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.instances.length).toBe(before + 1)
  })

  it('keeps retrying when the WebSocket constructor keeps throwing', () => {
    let attempts = 0
    const client = createWsClient({
      url: 'ws://test.local/ws',
      onMessage: () => {},
      WebSocketCtor: function () { attempts++; throw new Error('nope') } as unknown as typeof WebSocket,
    })
    for (let i = 0; i < 10; i++) vi.advanceTimersByTime(16_000)
    expect(attempts).toBeGreaterThan(10)
    expect(client.getState()).toBe('reconnecting')
  })

  it('successful open resets the backoff', () => {
    makeHarness()
    latest().simulateDrop(1006)
    vi.advanceTimersByTime(1000)
    latest().simulateDrop(1006)
    vi.advanceTimersByTime(2000)
    latest().simulateOpen()
    latest().simulateDrop(1006)
    vi.advanceTimersByTime(1000)
    expect(FakeSocket.instances.length).toBe(4)
  })
})

describe('createWsClient — join rate limit (4429)', () => {
  it('retries after 16s, even though the socket had opened', () => {
    const deadCodes: number[] = []
    const { client } = makeHarness({ onDead: (c) => deadCodes.push(c) })
    latest().simulateOpen()
    latest().simulateDrop(4429)
    expect(client.getState()).toBe('reconnecting')
    expect(deadCodes).toEqual([])
    vi.advanceTimersByTime(15_999)
    expect(FakeSocket.instances.length).toBe(1)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.instances.length).toBe(2)
  })
})

describe('createWsClient — online event', () => {
  let win: EventTarget
  beforeEach(() => {
    win = new EventTarget()
    vi.stubGlobal('window', win)
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('reconnects at once when the network comes back', () => {
    const { client } = makeHarness()
    latest().simulateDrop(1006)
    win.dispatchEvent(new Event('online'))
    expect(FakeSocket.instances.length).toBe(2)
    client.close()
  })

  it('stops listening after close()', () => {
    const remove = vi.spyOn(win, 'removeEventListener')
    const { client } = makeHarness()
    client.close()
    win.dispatchEvent(new Event('online'))
    expect(FakeSocket.instances.length).toBe(1)
    expect(remove).toHaveBeenCalledWith('online', expect.any(Function))
  })
})

describe('createWsClient — nudge', () => {
  it('is a no-op when state === open', () => {
    const { client } = makeHarness()
    latest().simulateOpen()
    const before = FakeSocket.instances.length
    client.nudge()
    expect(FakeSocket.instances.length).toBe(before)
    expect(client.getState()).toBe('open')
  })

  it('forces an immediate reconnect when reconnecting', () => {
    const { client } = makeHarness()
    latest().simulateDrop(1006)
    expect(client.getState()).toBe('reconnecting')
    const before = FakeSocket.instances.length
    client.nudge()
    expect(FakeSocket.instances.length).toBe(before + 1)
  })

  it('resets the backoff so a nudge-triggered resume does not inherit prior attempts', () => {
    const { client } = makeHarness()
    latest().simulateDrop(1006)
    vi.advanceTimersByTime(1000)
    latest().simulateDrop(1006)
    vi.advanceTimersByTime(2000)
    latest().simulateDrop(1006)
    client.nudge()
    latest().simulateDrop(1006)
    const before = FakeSocket.instances.length
    vi.advanceTimersByTime(1000)
    expect(FakeSocket.instances.length).toBe(before + 1)
  })

  it('does nothing after close()', () => {
    const { client } = makeHarness()
    latest().simulateOpen()
    client.close()
    client.nudge()
    expect(client.getState()).toBe('dead')
    expect(FakeSocket.instances.length).toBe(1)
  })
})

describe('createWsClient — close code 1000', () => {
  it('enters dead without reconnect on normal closure (1000)', () => {
    const { client } = makeHarness()
    latest().simulateOpen()
    latest().close(1000)
    expect(client.getState()).toBe('dead')
    // No retry scheduled
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.instances.length).toBe(1)
  })
})

describe('createWsClient — send', () => {
  it('drops silently when not open', () => {
    const { client } = makeHarness()
    // state=connecting; drop
    expect(() => client.send({ type: 'x' })).not.toThrow()
    expect(latest().sent).toEqual([])
    latest().simulateOpen()
    client.send({ type: 'x' })
    expect(latest().sent).toEqual([JSON.stringify({ type: 'x' })])
  })
})

describe('createWsClient — close()', () => {
  it('transitions to dead and does not reconnect', () => {
    const { client } = makeHarness()
    latest().simulateOpen()
    client.close()
    expect(client.getState()).toBe('dead')
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.instances.length).toBe(1)
  })
})

describe('createWsClient — fatal application close codes', () => {
  it.each([4000, 4001, 4003, 4004, 4009])(
    'treats close code %i as terminal (no retry, state=dead)',
    (code) => {
      const { client } = makeHarness()
      latest().simulateDrop(code)
      expect(client.getState()).toBe('dead')
      vi.advanceTimersByTime(60_000)
      expect(FakeSocket.instances.length).toBe(1)
    },
  )
})

describe('createWsClient — onDead callback', () => {
  it('fires onDead with close code when entering dead via 4xxx code', () => {
    const deadCodes: number[] = []
    const { client } = makeHarness({ onDead: (c) => deadCodes.push(c) })
    latest().simulateDrop(4003)
    expect(client.getState()).toBe('dead')
    expect(deadCodes).toEqual([4003])
  })

  it('does not throw if onDead is not provided', () => {
    const { client } = makeHarness()
    expect(() => latest().simulateDrop(4003)).not.toThrow()
    expect(client.getState()).toBe('dead')
  })
})

describe('createWsClient — ping watchdog', () => {
  function makeWatchdogHarness() {
    let currentTime = 1_000_000
    const messages: unknown[] = []
    const states: WsState[] = []
    const client: WsClient = createWsClient({
      url: 'ws://test.local/ws',
      onMessage: (m) => messages.push(m),
      onStateChange: (s) => states.push(s),
      WebSocketCtor: FakeSocket as unknown as typeof WebSocket,
      now: () => currentTime,
    })
    return {
      client,
      messages,
      states,
      advance(ms: number) {
        currentTime += ms
        vi.advanceTimersByTime(ms)
      },
    }
  }

  it('closes the socket when >45s elapse with no inbound traffic', () => {
    const h = makeWatchdogHarness()
    const firstSock = latest()
    firstSock.simulateOpen()
    expect(h.client.getState()).toBe('open')
    // 40s — still under the 45s timeout
    h.advance(40_000)
    expect(h.client.getState()).toBe('open')
    expect(firstSock.readyState).toBe(FakeSocket.OPEN)
    // Cross the 45s threshold — next watchdog tick (every 5s) should close.
    h.advance(6_000)
    expect(firstSock.readyState).toBe(FakeSocket.CLOSED)
    expect(h.client.getState()).toBe('reconnecting')
  })

  it('inbound messages refresh lastPingAt and prevent the watchdog from firing', () => {
    const h = makeWatchdogHarness()
    latest().simulateOpen()
    h.advance(30_000)
    latest().simulateMessage({ type: 'song:start' })
    h.advance(30_000) // Now 60s since open but only 30s since last message
    expect(latest().readyState).toBe(FakeSocket.OPEN)
    expect(h.client.getState()).toBe('open')
  })
})

describe('createWsClient — nudge on stale-but-open socket', () => {
  function makeClockHarness() {
    let currentTime = 1_000_000
    const messages: unknown[] = []
    const client = createWsClient({
      url: 'ws://test.local/ws',
      onMessage: (m) => messages.push(m),
      WebSocketCtor: FakeSocket as unknown as typeof WebSocket,
      now: () => currentTime,
    })
    return {
      client,
      messages,
      advance(ms: number) {
        currentTime += ms
        vi.advanceTimersByTime(ms)
      },
    }
  }

  it('drops a stale open socket and connects again at once (iOS visibility-resume path)', () => {
    const h = makeClockHarness()
    const first = latest()
    first.simulateOpen()
    // Background suspend: still reports OPEN, but no ping for over 20s.
    h.advance(25_000)
    h.client.nudge()
    expect(first.readyState).toBe(FakeSocket.CLOSED)
    expect(h.client.getState()).toBe('reconnecting')
    expect(FakeSocket.instances.length).toBe(2)
  })

  // On a dead link the close event can take minutes to arrive.
  it.each(['nudge', 'watchdog'])('does not wait for the close event (%s)', (trigger) => {
    const h = makeClockHarness()
    const resume = vi.fn()
    h.client.onResume(resume)
    const first = latest()
    first.simulateOpen()
    first.close = () => {}
    if (trigger === 'nudge') {
      h.advance(25_000)
      h.client.nudge()
    } else {
      h.advance(50_000)
    }
    expect(FakeSocket.instances.length).toBe(2)
    latest().simulateOpen()
    expect(h.client.getState()).toBe('open')
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it('ignores late events from the dropped socket', () => {
    const h = makeClockHarness()
    const first = latest()
    first.simulateOpen()
    first.close = () => {}
    h.advance(25_000)
    h.client.nudge()
    const second = latest()
    second.simulateOpen()
    first.simulateMessage({ type: 'song:start' })
    first.simulateMessage({ type: 'ping', t: 1 })
    first.simulateDrop(4010)
    expect(h.messages).toEqual([])
    expect(first.sent).toEqual([])
    expect(h.client.getState()).toBe('open')
    expect(FakeSocket.instances.length).toBe(2)
  })

  it('remains a no-op on a healthy open socket (last message recent)', () => {
    const h = makeClockHarness()
    latest().simulateOpen()
    h.advance(5_000)
    latest().simulateMessage({ type: 'ping', t: 1 })
    h.advance(10_000) // only 10s since last message
    const before = FakeSocket.instances.length
    h.client.nudge()
    expect(latest().readyState).toBe(FakeSocket.OPEN)
    expect(h.client.getState()).toBe('open')
    expect(FakeSocket.instances.length).toBe(before)
  })
})

describe('createWsClient — revival by nudge', () => {
  it('restarts the watchdog after a dead client is revived', () => {
    let currentTime = 1_000_000
    const client = createWsClient({
      url: 'ws://test.local/ws',
      onMessage: () => {},
      WebSocketCtor: FakeSocket as unknown as typeof WebSocket,
      now: () => currentTime,
    })
    latest().simulateDrop(4003)
    expect(client.getState()).toBe('dead')
    client.nudge()
    latest().simulateOpen()
    currentTime += 50_000
    vi.advanceTimersByTime(50_000)
    expect(FakeSocket.instances.length).toBe(3)
    expect(client.getState()).toBe('reconnecting')
  })
})
