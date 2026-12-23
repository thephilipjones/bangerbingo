// WebSocket client with heartbeat awareness, exponential-backoff reconnect,
// and explicit state machine. A dropped connection is retried for as long as it
// takes; only the server ending it makes the client 'dead'.

export type WsState = 'connecting' | 'open' | 'reconnecting' | 'dead'

const BACKOFF_DELAYS_MS = [1000, 2000, 4000, 8000, 16000] as const
const PING_WATCHDOG_TIMEOUT_MS = 45_000
const WATCHDOG_CHECK_INTERVAL_MS = 5_000
// Matches server's HEARTBEAT_INTERVAL_MS — anything older than one ping
// interval is suspicious enough to replace on resume (see nudge()).
const STALE_ON_RESUME_MS = 20_000
// The server's join rate limit. Every guest behind one router or proxy shares
// it, so it passes and is worth waiting out.
const RATE_LIMITED_CLOSE_CODE = 4429

export function computeBackoffDelay(failureIdx: number): number {
  const clamped = Math.max(0, Math.min(failureIdx, BACKOFF_DELAYS_MS.length - 1))
  return BACKOFF_DELAYS_MS[clamped]
}

export interface WsClientOptions {
  url: string
  onMessage: (data: unknown) => void
  onStateChange?: (state: WsState) => void
  // Fired when the server ends the connection for good (1000, or 4xxx other
  // than 4429), which moves the client to 'dead'.
  onDead?: (closeCode: number) => void
  // Adopt an already-created socket (used by guest flow where JoinPage opens
  // the initial socket for validation, then hands it off to RoomPage).
  existingSocket?: WebSocket
  // Injectable dependencies (tests)
  now?: () => number
  WebSocketCtor?: typeof WebSocket
  setTimeoutFn?: typeof setTimeout
  clearTimeoutFn?: typeof clearTimeout
  setIntervalFn?: typeof setInterval
  clearIntervalFn?: typeof clearInterval
}

export interface WsClient {
  getState(): WsState
  send(data: string | object): void
  nudge(): void
  onResume(cb: () => void): () => void
  setUrl(nextUrl: string): void
  close(): void
}

export function createWsClient(opts: WsClientOptions): WsClient {
  const {
    url: initialUrl,
    onMessage,
    onStateChange,
    onDead,
    existingSocket,
    now = () => Date.now(),
    WebSocketCtor = (typeof WebSocket !== 'undefined' ? WebSocket : undefined) as typeof WebSocket,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
  } = opts

  let url = initialUrl
  let state: WsState = 'connecting'
  let ws: WebSocket | null = null
  let failures = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let watchdog: ReturnType<typeof setInterval> | undefined
  let lastPingAt = now()
  let thisAttemptReachedOpen = false
  let openedAtLeastOnce = false
  let disposed = false
  const resumeListeners = new Set<() => void>()

  function setState(next: WsState) {
    if (state === next) return
    state = next
    try { onStateChange?.(state) } catch { /* ignore */ }
  }

  function fireResume() {
    for (const cb of Array.from(resumeListeners)) {
      try { cb() } catch { /* ignore */ }
    }
  }

  function attachSocket(sock: WebSocket, alreadyOpen: boolean) {
    ws = sock
    thisAttemptReachedOpen = alreadyOpen

    const onOpen = () => {
      if (disposed || ws !== sock) return
      failures = 0
      thisAttemptReachedOpen = true
      lastPingAt = now()
      const wasReconnect = openedAtLeastOnce && state !== 'open'
      openedAtLeastOnce = true
      setState('open')
      if (wasReconnect) fireResume()
    }

    const onClose = (ev: { code: number } | CloseEvent) => {
      if (disposed || ws !== sock) return
      ws = null
      const code = (ev as { code: number }).code
      // 1000 is reserved for intentional normal closure (session:end,
      // navigation, manual client.close()). Do NOT reconnect.
      // 4xxx are application-defined codes (unauthorized, room-not-found,
      // name-taken, …). Retrying cannot fix these — go straight to dead so
      // the UI surfaces the refresh banner. The rate limit is the exception.
      if (code === 1000 || (code >= 4000 && code < 5000 && code !== RATE_LIMITED_CLOSE_CODE)) {
        setState('dead')
        try { onDead?.(code) } catch { /* ignore */ }
        stopWatchdog()
        return
      }
      if (code === RATE_LIMITED_CLOSE_CODE) {
        // Skip to the longest delay: retrying sooner only adds to the limit.
        failures = BACKOFF_DELAYS_MS.length
      } else if (!thisAttemptReachedOpen) {
        failures++
      } else {
        // Previously open; count this as the first failure of a new streak.
        failures = 1
      }
      setState('reconnecting')
      scheduleRetry()
    }

    const onError = () => {
      // Let close drive state — some environments fire error without close.
    }

    const onMsg = (event: MessageEvent) => {
      if (disposed || ws !== sock) return
      lastPingAt = now()
      let parsed: unknown
      try { parsed = JSON.parse(String(event.data)) } catch { return }
      if (parsed && typeof parsed === 'object' && (parsed as { type?: unknown }).type === 'ping') {
        const t = (parsed as { t?: number }).t
        try { sock.send(JSON.stringify({ type: 'pong', t })) } catch { /* ignore */ }
        return
      }
      onMessage(parsed)
    }

    sock.addEventListener('open', onOpen)
    sock.addEventListener('close', onClose as EventListener)
    sock.addEventListener('error', onError)
    sock.addEventListener('message', onMsg as EventListener)
  }

  function scheduleRetry() {
    if (retryTimer) clearTimeoutFn(retryTimer)
    const delay = computeBackoffDelay(failures - 1)
    retryTimer = setTimeoutFn(() => {
      retryTimer = undefined
      if (disposed) return
      tryConnect()
    }, delay)
  }

  function tryConnect() {
    if (disposed) return
    try {
      const sock = new WebSocketCtor(url)
      attachSocket(sock, false)
    } catch {
      failures++
      setState('reconnecting')
      scheduleRetry()
    }
  }

  // Detaches the current socket before closing it: on a dead link its close
  // event can take a long time, and the listeners ignore a detached socket.
  function reconnectNow() {
    if (retryTimer) {
      clearTimeoutFn(retryTimer)
      retryTimer = undefined
    }
    failures = 0
    const old = ws
    ws = null
    if (old && old.readyState !== 3 /* CLOSED */) {
      try { old.close() } catch { /* ignore */ }
    }
    setState('reconnecting')
    tryConnect()
  }

  function startWatchdog() {
    if (watchdog) return
    watchdog = setIntervalFn(() => {
      if (disposed) return
      if (state !== 'open' || !ws) return
      if (now() - lastPingAt > PING_WATCHDOG_TIMEOUT_MS) reconnectNow()
    }, WATCHDOG_CHECK_INTERVAL_MS)
  }

  function stopWatchdog() {
    if (watchdog) {
      clearIntervalFn(watchdog)
      watchdog = undefined
    }
  }

  // ── Init ──────────────────────────────────────────────────────────────────
  if (existingSocket) {
    const alreadyOpen = existingSocket.readyState === 1 /* OPEN */
    if (alreadyOpen) {
      failures = 0
      lastPingAt = now()
      openedAtLeastOnce = true
      setState('open')
    } else {
      setState('connecting')
    }
    attachSocket(existingSocket, alreadyOpen)
  } else {
    setState('connecting')
    tryConnect()
  }
  startWatchdog()

  function nudge() {
    if (disposed) return
    // iOS Safari resume: the socket's readyState often still reports OPEN
    // for a second or two after a long background-suspend, so nudge() on
    // `visibilitychange` would no-op and the page would wait for the next
    // heartbeat to detect the dead connection. If lastPingAt is stale
    // (server normally pings every 20s), replace the socket immediately.
    if (state === 'open') {
      if (ws && now() - lastPingAt > STALE_ON_RESUME_MS) reconnectNow()
      return
    }
    // Stopped if the client had died.
    startWatchdog()
    reconnectNow()
  }

  const onlineTarget = typeof window !== 'undefined' ? window : undefined
  onlineTarget?.addEventListener?.('online', nudge)

  return {
    getState: () => state,
    send(data) {
      if (state !== 'open' || !ws) return
      const payload = typeof data === 'string' ? data : JSON.stringify(data)
      try { ws.send(payload) } catch { /* ignore */ }
    },
    nudge,
    onResume(cb) {
      resumeListeners.add(cb)
      return () => { resumeListeners.delete(cb) }
    },
    setUrl(nextUrl) {
      url = nextUrl
    },
    close() {
      if (disposed) return
      disposed = true
      if (retryTimer) {
        clearTimeoutFn(retryTimer)
        retryTimer = undefined
      }
      stopWatchdog()
      onlineTarget?.removeEventListener?.('online', nudge)
      if (ws && ws.readyState !== 3 /* CLOSED */) {
        try { ws.close(1000, 'client_close') } catch { /* ignore */ }
      }
      ws = null
      setState('dead')
    },
  }
}
