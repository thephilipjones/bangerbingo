import { Hono, type Context } from 'hono'
import crypto from 'node:crypto'
import WebSocket from 'ws'
import { createRoom, getRoomsByHost, getRoomByCode, getHostById, getPlayedSongs, recordPlayedSongs, deleteRoom, setRoomHostName, deleteActiveRoom, clearHostTokens, type Room, type Host } from './db.ts'
import { requireAuth, withFreshToken, type AuthEnv } from './auth.ts'
import { roomSockets, broadcast, destroyRoom, persistRoomState, type RoundConfig, type ClipDuration, type StartOffset, type TitleRevealDelay, type AudioPreset, type RoundState, type RoomState, type SongHistoryEntry } from './ws.ts'
import { getPlaylistTracks, SpotifyApiError, type Track } from './music/spotify.ts'
import { lookupTempo } from './music/tempo.ts'
import { refreshWithRetry } from './refresh.ts'
import { spotifyFetch } from './spotifyFetch.ts'
import { generateCards, shuffle, type Tile } from './game/cards.ts'
import { chooseNextSong, pickRoundSongs, suggestSongMix, type SongMix } from './game/songMix.ts'
import { clearPlayedSuggestions, knownPlaylistName } from './suggestions.ts'
import { PRESETS } from './music/presets.ts'
import { clipWindow, playableMs, DEFAULT_START_OFFSET, type ClipWindow } from './game/clip.ts'

// ── Win detection ─────────────────────────────────────────────────────────

const WIN_LINES: number[][] = [
  [0,1,2,3,4], [5,6,7,8,9], [10,11,12,13,14], [15,16,17,18,19], [20,21,22,23,24], // rows
  [0,5,10,15,20], [1,6,11,16,21], [2,7,12,17,22], [3,8,13,18,23], [4,9,14,19,24], // cols
  [0,6,12,18,24], [4,8,12,16,20], // diagonals
]

// ── Song scheduling helpers ───────────────────────────────────────────────

// The current song keeps the window it started with, so settings changed mid-song
// wait for the next one.
function currentClip(round: RoundState): ClipWindow {
  return round.currentClip ?? clipWindow(round.config, round.playlist[round.currentSongIndex])
}

// The Spotify app on phones accepts a play command but ignores its position_ms and
// starts at 0:00 (seen on iPhone; a seek afterwards is audible and unreliable). So
// songs there start at the beginning, and the clip window has to say so or the
// checks against Spotify's position go wrong. Call before each fresh play command.
function freshStartMs(roomState: RoomState, round: RoundState): number {
  const mobile = roomState.activeDeviceType === 'Smartphone' || roomState.activeDeviceType === 'Tablet'
  if (mobile) round.currentClip = { ...currentClip(round), startMs: 0 }
  return currentClip(round).startMs
}

function clearRoundTimers(round: RoundState): void {
  clearTimeout(round.timers.autoAdvance)
  clearTimeout(round.timers.reveal)
  round.timers.autoAdvance = undefined
  round.timers.reveal = undefined
}

// Whether play, pause and next mean anything: the music carries on after a win.
function hasMusic(round: RoundState | undefined): round is RoundState {
  return round?.active === true || round?.ended === true
}

// Stops the game's clock. Telling Spotify is the caller's business.
function pauseRound(roomCode: string, round: RoundState): void {
  clearRoundTimers(round)
  if (!round.paused && round.clipStartedAt !== undefined) {
    const elapsedMs = Date.now() - round.clipStartedAt
    // Once the round is won the song plays past its clip.
    round.clipElapsedMs = round.ended ? elapsedMs : Math.min(elapsedMs, currentClip(round).durationMs)
  }
  round.paused = true
  broadcast(roomCode, { type: 'song:pause', songIndex: round.currentSongIndex })
}

// A host has one Spotify account, so only one of their rooms can drive it.
function yieldOtherRooms(roomState: RoomState): void {
  for (const [code, other] of roomSockets) {
    if (other === roomState || other.hostUserId !== roomState.hostUserId) continue
    other.playbackCommand?.abort()
    const round = other.currentRound
    if (hasMusic(round) && !round.paused && round.currentSongIndex >= 0) pauseRound(code, round)
  }
}

// Story 13-8: unicast transient info toast to the host socket only.
// Mirrors the broken-socket guards used by runCasualModeSweep.
function sendHostInfo(roomState: RoomState, message: string, autoDismissMs = 6000): void {
  const host = roomState.host
  if (!host || host.readyState !== WebSocket.OPEN) return
  try {
    host.send(JSON.stringify({ type: 'host:info', message, autoDismissMs }))
  } catch { /* ignore broken socket */ }
}

// Tells the host that Spotify never got a command, so what they hear may not
// match the screen. The client offers a retry, which lands on /round/sync.
function sendPlaybackFailed(roomState: RoomState, action: 'play' | 'pause'): void {
  const host = roomState.host
  if (!host || host.readyState !== WebSocket.OPEN) return
  try {
    host.send(JSON.stringify({ type: 'host:playback-failed', action }))
  } catch { /* ignore broken socket */ }
}

// Only the newest play/pause matters. Starting one cancels whatever the last one
// still had in flight or waiting to retry, so a late pause can't silence a song
// the host has since resumed or skipped to.
function beginPlaybackCommand(roomState: RoomState): AbortSignal {
  roomState.playbackCommand?.abort()
  roomState.playbackCommand = new AbortController()
  return roomState.playbackCommand.signal
}

const PLAYBACK_TIMEOUT_MS = 5_000
const PLAYBACK_RETRY_DELAYS_MS = [500, 1_000, 2_000]
const PLAYBACK_RETRY_BUDGET_MS = 10_000 // no new attempt after this; clips can be as short as 20s

// `delayedMs` is 0 on the first attempt, then how late this attempt is running.
type PlaybackRequestBuilder = (deviceId: string, accessToken: string, delayedMs: number) => { url: string; init: RequestInit }

interface PlaybackCommand {
  signal: AbortSignal
  buildRequest: PlaybackRequestBuilder
  retryBuildRequest?: PlaybackRequestBuilder // used after a 404 reactivation
  bestEffort?: boolean // one attempt, and no message to the host
}

// Shared Spotify Web API caller for device-scoped PUTs (play, pause).
// Handles 401 → refresh and resend, 404 → transfer-playback reactivation + single
// retry, network failure or 5xx → short backoff, and telling the host when the
// command is given up on.
// Spotify drops dormant Web Playback SDK devices from the active-devices list; a
// transfer-playback PUT /me/player wakes the stored device_id without any client work.
async function callSpotifyOnDevice(
  roomCode: string,
  roomState: RoomState,
  label: 'play' | 'pause',
  command: PlaybackCommand,
): Promise<void> {
  const { signal, bestEffort = false } = command
  const originalDevice = roomState.activeDeviceId
  if (!originalDevice || signal.aborted) return
  const round = roomState.currentRound
  const startedAt = Date.now()
  let sends = 0
  const delayedMs = (): number => (sends++ === 0 ? 0 : Date.now() - startedAt)

  // A newer command aborts `signal`; these are the endings that issue no command.
  const stillWanted = (): boolean =>
    !signal.aborted
    && roomSockets.get(roomCode) === roomState
    && (label === 'pause' || (roomState.currentRound === round && hasMusic(round)))

  const giveUp = (): void => {
    if (!bestEffort && stillWanted()) sendPlaybackFailed(roomState, label)
  }

  for (let attempt = 0; ; attempt++) {
    // Play follows the host to a device picked mid-retry. Pause stays on the
    // device that was playing when they pressed it.
    const deviceId = label === 'play' ? roomState.activeDeviceId ?? originalDevice : originalDevice
    try {
      const outcome = await attemptOnDevice(roomCode, roomState, label, deviceId, delayedMs, stillWanted, command)
      if (outcome === 'failed') giveUp()
      return
    } catch (err) {
      // A failed fetch or a 5xx throws: other HTTP errors are handled in the attempt.
      if (!stillWanted()) return
      console.error(`[spotify:${label}] attempt ${attempt + 1} failed`, err)
      if (bestEffort) return
      const delay = PLAYBACK_RETRY_DELAYS_MS[attempt]
      if (delay === undefined || Date.now() - startedAt + delay > PLAYBACK_RETRY_BUDGET_MS) {
        console.error(`[spotify:${label}] code=${roomCode} gave up after ${attempt + 1} attempts`)
        giveUp()
        return
      }
      await new Promise((resolve) => setTimeout(resolve, delay))
      if (!stillWanted()) return
    }
  }
}

const transferRequest: PlaybackRequestBuilder = (deviceId, token) => ({
  url: 'https://api.spotify.com/v1/me/player',
  init: {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_ids: [deviceId], play: false }),
  },
})

async function attemptOnDevice(
  roomCode: string,
  roomState: RoomState,
  label: 'play' | 'pause',
  deviceId: string,
  delayedMs: () => number,
  stillWanted: () => boolean,
  { signal, buildRequest, retryBuildRequest = buildRequest }: PlaybackCommand,
): Promise<'done' | 'failed'> {
  const storedToken = (): string | undefined => getHostById(roomState.hostUserId)?.access_token
  // Read per attempt: the token may have been refreshed while we waited.
  let accessToken = storedToken()
  if (!accessToken) {
    console.warn(`[spotify:${label}] no access_token for host`, roomState.hostUserId)
    return 'done'
  }

  const request = (builder: PlaybackRequestBuilder): Promise<Response> => {
    const { url, init } = builder(deviceId, accessToken!, delayedMs())
    return spotifyFetch(url, { ...init, signal }, PLAYBACK_TIMEOUT_MS)
  }

  const send = async (builder: PlaybackRequestBuilder): Promise<Response> => {
    let res = await request(builder)
    if (res.status === 401) {
      console.warn(`[spotify:${label}] 401 — refreshing the token`)
      await refreshWithRetry(roomState.hostUserId).catch(() => {})
      const fresh = stillWanted() ? storedToken() : undefined
      if (fresh && fresh !== accessToken) {
        accessToken = fresh
        res = await request(builder)
      }
    }
    if (res.status >= 500) throw new Error(`Spotify answered ${res.status}`)
    return res
  }

  const logRefusal = async (what: string, res: Response): Promise<void> => {
    console.error(`[spotify:${label}] ${what} ${res.status}`, await res.text().catch(() => ''))
  }

  let res = await send(buildRequest)

  if (res.status === 404) {
    const body = await res.text().catch(() => '')
    console.warn(`[spotify:${label}] 404 — attempting device reactivation`, body)
    const transferRes = await send(transferRequest)
    if (!transferRes.ok) {
      await logRefusal('transfer failed', transferRes)
      if (transferRes.status !== 404) return 'failed'
      // Device is gone for good — drop the pin too so the reinitialised SDK
      // (or the next pick) is free to take over routing.
      roomState.activeDeviceId = undefined
      roomState.deviceExplicit = false
      broadcast(roomCode, { type: 'host:sdk-stale' })
      return 'done'
    }
    res = await send(retryBuildRequest)
    if (res.ok) return 'done'
    await logRefusal('retry', res)
    // Pausing what is already paused is refused, and nothing is wrong then.
    return label === 'play' || res.status === 401 || res.status === 404 ? 'failed' : 'done'
  }

  if (res.ok) return 'done'
  await logRefusal('refused', res)
  if (res.status === 401) return 'failed'
  if (label === 'pause') return 'done'

  // A resume names no track, and Spotify refuses it if something is already playing.
  if (retryBuildRequest !== buildRequest && stillWanted()) {
    res = await send(retryBuildRequest)
    if (res.ok) return 'done'
    await logRefusal('retry', res)
  }
  return 'failed'
}

const pauseRequest: PlaybackRequestBuilder = (deviceId, token) => ({
  url: `https://api.spotify.com/v1/me/player/pause?device_id=${encodeURIComponent(deviceId)}`,
  init: { method: 'PUT', headers: { Authorization: `Bearer ${token}` } },
})

const resumeRequest: PlaybackRequestBuilder = (deviceId, token) => ({
  url: `https://api.spotify.com/v1/me/player/play?device_id=${encodeURIComponent(deviceId)}`,
  init: {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  },
})

// The clip timer runs from song:start whether or not Spotify has answered, so a
// late attempt joins the song where the timer has got to.
const playTrackRequest = (trackId: string, positionMs: number): PlaybackRequestBuilder => (deviceId, token, delayedMs) => ({
  url: `https://api.spotify.com/v1/me/player/play?device_id=${encodeURIComponent(deviceId)}`,
  init: {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ uris: [`spotify:track:${trackId}`], position_ms: positionMs + delayedMs }),
  },
})

// Spotify plays the whole list by itself, so nobody has to be at the controls.
const playListRequest = (round: RoundState): PlaybackRequestBuilder => {
  const uris = playOnIds(round).map((id) => `spotify:track:${id}`)
  return (deviceId, token) => ({
    url: `https://api.spotify.com/v1/me/player/play?device_id=${encodeURIComponent(deviceId)}`,
    init: {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ uris, position_ms: 0 }),
    },
  })
}

// The round's songs in a new order, with the one just heard at the end.
function playOnIds(round: RoundState): string[] {
  const last = round.playlist[round.currentSongIndex]?.id
  const others = round.playlist.map((t) => t.id).filter((id) => id !== last)
  return [...shuffle(others), ...(last ? [last] : [])]
}

// Spotify — not Bangerbingo — is the authority on where the host is listening.
// When the host moves playback in the Spotify app (or wakes a speaker that was
// asleep when the picker last ran), nothing tells the server: /host/resume only
// runs on socket connect and reconnect. Without this check the next track change
// re-targets the stored device and yanks audio back, which is exactly the
// "switched to the Sonos, next song jumped back to the laptop" failure.
//
// Deliberately forgiving: any transport error, non-2xx, 204 (nothing playing) or
// unparseable body leaves the stored device alone. Adopting on a bad read would
// be worse than doing nothing.
export async function adoptDeviceDrift(roomCode: string, roomState: RoomState): Promise<void> {
  const host = getHostById(roomState.hostUserId)
  if (!host?.access_token) return

  let res: Response
  try {
    res = await spotifyFetch('https://api.spotify.com/v1/me/player', {
      headers: { Authorization: `Bearer ${host.access_token}` },
    }, 3_000) // play waits on this read
  } catch (err) {
    console.warn(`[spotify:drift] code=${roomCode} read failed —`, err)
    return
  }
  if (res.status === 204 || !res.ok) {
    // Logged rather than swallowed: a silent ignore path here is indistinguishable
    // from "the check never ran", which is exactly what made a live Sonos failure
    // impossible to diagnose from the logs.
    console.log(`[spotify:drift] code=${roomCode} status=${res.status} reported=none active=${roomState.activeDeviceId ?? 'none'} action=keep`)
    return
  }

  const body = await res.json().catch(() => null) as {
    device?: { id?: string | null; name?: string; type?: string } | null
  } | null
  const device = body?.device
  const reported = typeof device?.id === 'string' && device.id !== '' ? device.id : null
  if (reported && reported === roomState.activeDeviceId && device?.type) roomState.activeDeviceType = device.type
  if (!reported || reported === roomState.activeDeviceId) {
    console.log(`[spotify:drift] code=${roomCode} status=${res.status} reported=${reported ?? 'none'}${device?.name ? ` (${device.name})` : ''} active=${roomState.activeDeviceId ?? 'none'} action=keep`)
    return
  }

  const previous = roomState.activeDeviceId ?? 'none'
  roomState.activeDeviceId = reported
  roomState.activeDeviceType = device?.type
  // A move the host made in the Spotify app is as deliberate as one made in our
  // picker, so pin it — unless they moved back to the browser player, which the
  // SDK is entitled to re-register on its own.
  roomState.deviceExplicit = reported !== roomState.browserSdkDeviceId
  persistRoomState(roomCode)
  broadcast(roomCode, {
    type: 'host:device-changed',
    device: {
      id: reported,
      name: typeof device?.name === 'string' ? device.name : 'Spotify device',
      type: typeof device?.type === 'string' ? device.type : 'Unknown',
    },
  })
  console.log(`[spotify:drift] code=${roomCode} status=${res.status} reported=${reported}${device?.name ? ` (${device.name})` : ''} active=${previous} action=adopt`)
}

// Casual Mode (Story 8-5) — per-player auto-mark sweep. Scans each target player's
// card for tiles whose trackId appears in songHistory (excluding the current song),
// and emits `square:auto-marked` with only the newly-matched indices. Idempotent via
// `round.autoMarkedTileIndices`. When `options.playerName` is omitted, iterates every
// guest with casual mode on (track-change trigger). When provided, sweeps only that
// player (used by enable-toggle and reconnect catch-up paths).
export function runCasualModeSweep(
  roomCode: string,
  roomState: RoomState,
  options: { playerName?: string; isCatchUp?: boolean; includeCurrent?: boolean; suppressEmit?: boolean } = {},
): void {
  void roomCode
  const round = roomState.currentRound
  if (!round || !round.active || round.ended) return

  // `includeCurrent` is used on playlist exhaustion so the final song's tile
  // (which is still round.currentSongIndex) also gets auto-marked.
  const currentTrackId = options.includeCurrent
    ? null
    : round.currentSongIndex >= 0
      ? round.playlist[round.currentSongIndex]?.id ?? null
      : null
  const playedIds = new Set(
    round.songHistory
      .map(e => e.trackId)
      .filter(id => currentTrackId === null || id !== currentTrackId),
  )
  if (playedIds.size === 0) return

  const targetNames = options.playerName
    ? [options.playerName]
    : Array.from(roomState.playerCasualModes.entries())
        .filter(([, v]) => v)
        .map(([k]) => k)

  const hostName = getRoomByCode(roomCode)?.host_name ?? null

  for (const name of targetNames) {
    if (roomState.playerCasualModes.get(name) !== true) continue

    // Host plays with a card keyed by hostUserId on a dedicated socket.
    const isHost = hostName !== null && name === hostName
    const ws = isHost ? roomState.host : roomState.guests.get(name)
    if (!ws || ws.readyState !== WebSocket.OPEN) continue

    const cardKey = isHost ? roomState.hostUserId : name
    const card = round.cards.get(cardKey)
    if (!card) continue

    let alreadySwept = round.autoMarkedTileIndices.get(name)
    if (!alreadySwept) {
      alreadySwept = new Set<number>()
      round.autoMarkedTileIndices.set(name, alreadySwept)
    }

    const newIndices: number[] = []
    for (let i = 0; i < card.length; i++) {
      if (i === 12) continue // FREE space — defensive, trackId is '' so would never match anyway
      if (alreadySwept.has(i)) continue
      if (playedIds.has(card[i].trackId)) {
        alreadySwept.add(i)
        newIndices.push(i)
      }
    }

    if (newIndices.length === 0) continue
    if (options.suppressEmit === true) continue
    try {
      ws.send(JSON.stringify({
        type: 'square:auto-marked',
        tileIndices: newIndices,
        catchUp: options.isCatchUp === true,
      }))
    } catch { /* ignore broken socket */ }
  }
}

// Story 12-3: unicast replay of previously-swept auto-mark indices to a
// reconnecting socket. runCasualModeSweep's idempotency guard prevents
// re-emitting existing indices to the room, but a reconnected client has
// lost those marks from memory — this helper fills that gap by sending
// the current set once to the returning socket only. Pure read: does not
// mutate autoMarkedTileIndices.
export function replayAutoMarksToSocket(
  roomState: RoomState,
  socket: WebSocket,
  playerName: string,
): void {
  const round = roomState.currentRound
  if (!round || !round.active) return
  const indices = round.autoMarkedTileIndices.get(playerName)
  if (!indices || indices.size === 0) return
  if (socket.readyState !== WebSocket.OPEN) return
  try {
    socket.send(JSON.stringify({
      type: 'square:auto-marked',
      tileIndices: Array.from(indices),
      catchUp: true,
    }))
  } catch { /* ignore broken socket */ }
}

function startSong(roomCode: string, roomState: RoomState, songIndex: number): void {
  const round = roomState.currentRound!

  // P3: guard against out-of-bounds index (e.g. empty playlist)
  if (songIndex < 0 || songIndex >= round.playlist.length) return

  const track = round.playlist[songIndex]

  yieldOtherRooms(roomState)
  clearRoundTimers(round)

  // P1: only append to history when starting a new song, not when resuming the same one
  let isTrackChange = false
  if (round.currentSongIndex !== songIndex) {
    isTrackChange = true
    const entry: SongHistoryEntry = {
      trackId: track.id,
      title: track.title,
      artist: track.artist,
      albumArtUrl: track.albumArtUrl,
      songIndex,
    }
    round.songHistory.push(entry)
    // Story 13-8: played_songs is now the single source of exclusion truth —
    // record on actual play (not round-start) so dealt-but-not-played tracks
    // stay eligible for future rounds.
    recordPlayedSongs(roomCode, [track.id])
  }
  // Story 12-4 Track B: on first song of a fresh round, defensively pause the
  // active device before the play call so Spotify's prior context (e.g. a track
  // the user manually paused to activate the app) can't bleed through the
  // round's first-track transition. Pausing an already-paused device is a 403/404
  // which callSpotifyOnDevice's handlers swallow. Must be evaluated here because
  // round.currentSongIndex is about to be mutated.
  const needsDefensivePause = isTrackChange && round.currentSongIndex === -1
  round.currentSongIndex = songIndex
  if (isTrackChange) {
    round.currentSongRevealed = round.config.titleRevealDelay === 0
    round.currentClip = clipWindow(round.config, track)
    freshStartMs(roomState, round)
  }
  round.paused = false
  const clip = currentClip(round)
  // Resuming plays out the rest of the clip rather than a whole new one, which
  // could run past the end of the track.
  const elapsedMs = isTrackChange ? 0 : round.clipElapsedMs ?? 0
  round.clipElapsedMs = undefined

  broadcast(roomCode, {
    type: 'song:start',
    trackId: track.id,
    title: track.title,
    artist: track.artist,
    albumArtUrl: track.albumArtUrl,
    seekPositionMs: clip.startMs,
    clipDuration: round.config.clipDuration,
    titleRevealDelay: round.config.titleRevealDelay,
    songIndex,
    roundNumber: round.roundNumber,
    currentSongRevealed: round.currentSongRevealed,
    effectiveDurationMs: clip.durationMs,
  })

  // Decoration only, so it follows whenever it arrives and is skipped if the song has moved on.
  void lookupTempo(track).then((bpm) => {
    if (bpm === null || roomState.currentRound !== round || round.currentSongIndex !== songIndex) return
    broadcast(roomCode, { type: 'song:tempo', trackId: track.id, bpm })
  })

  if (round.active) persistRoomState(roomCode)

  // Casual Mode (Story 8-5) — sweep all casual-enabled players on real track changes.
  // Not on resume-from-pause. First song (prev -1 → 0) is a track change, but the
  // sweep excludes the new current song so no event is emitted. Correct.
  if (isTrackChange) runCasualModeSweep(roomCode, roomState)

  // Fire-and-forget Spotify play via Web API (AC 5)
  // Resume-from-pause omits `uris` so Spotify resumes at the current position rather than restarting.
  // The retryBuildRequest fallback (used after 404 device-reactivation) always includes uris+position_ms
  // because a dormant device loses its playback context and needs a full restart to produce audio.
  let startRequest = playTrackRequest(track.id, clip.startMs + elapsedMs)
  const signal = beginPlaybackCommand(roomState)

  console.log('[spotify:play]', {
    code: roomCode,
    songIndex,
    isTrackChange,
    trackId: track.id,
    activeDeviceId: roomState.activeDeviceId,
  })

  // Sequenced so the drift read always precedes the writes it informs — the
  // pause and play must target whatever device Spotify says is current, not the
  // one we held a moment ago. Still fire-and-forget as a whole: the song:start
  // broadcast above has already gone out and must not wait on Spotify.
  void (async () => {
    if (isTrackChange) {
      await adoptDeviceDrift(roomCode, roomState)
      if (signal.aborted || roomState.currentRound !== round) return
      startRequest = playTrackRequest(track.id, freshStartMs(roomState, round)) // the device may have changed
    }

    if (needsDefensivePause) {
      await callSpotifyOnDevice(roomCode, roomState, 'pause', { signal, buildRequest: pauseRequest, bestEffort: true })
    }

    await callSpotifyOnDevice(roomCode, roomState, 'play', {
      signal,
      buildRequest: isTrackChange ? startRequest : resumeRequest,
      retryBuildRequest: startRequest,
    })
  })().catch((err) => console.error('[spotify:play]', err))

  if (!round.currentSongRevealed && round.config.titleRevealDelay && round.config.titleRevealDelay > 0) {
    round.timers.reveal = setTimeout(() => {
      if (roomState.currentRound !== round) return
      round.currentSongRevealed = true
      broadcast(roomCode, { type: 'song:reveal', trackId: track.id, songIndex })
    }, round.config.titleRevealDelay * 1000)
  }

  round.clipStartedAt = Date.now() - elapsedMs
  if (round.ended) {
    playOnAfterSong(roomCode, roomState, round)
    return
  }
  round.timers.autoAdvance = setTimeout(() => {
    if (roomState.currentRound !== round) return
    advanceToNext(roomCode, roomState)
  }, clip.durationMs - elapsedMs)
}

// The round is won: let the current song play out, then keep the music going.
function playOnAfterSong(roomCode: string, roomState: RoomState, round: RoundState): void {
  if (round.clipStartedAt === undefined) return
  const endMs = playableMs(round.playlist[round.currentSongIndex]) - currentClip(round).startMs
  clearTimeout(round.timers.autoAdvance)
  round.timers.autoAdvance = setTimeout(() => {
    finishWonSong(roomCode, roomState, round).catch((err) => console.error('[spotify:play-on]', err))
  }, Math.max(0, endMs - (Date.now() - round.clipStartedAt)))
}

const SONG_NEARLY_OVER_MS = 5_000

// Nobody is waiting on the next song any more, so the host may well have paused or put
// on something else in the Spotify app. Look first, and only take over from our own song.
async function finishWonSong(roomCode: string, roomState: RoomState, round: RoundState): Promise<void> {
  const track = round.playlist[round.currentSongIndex]
  const player = await readPlayer(roomState)
  if (roomSockets.get(roomCode) !== roomState || roomState.currentRound !== round || round.paused || round.playingOn) return

  if (player?.item) {
    // Spotify may swap in another release of the same song, under another id.
    const isOurs = player.item.id === track.id || player.item.name === track.title
    const progressMs = player.progress_ms ?? 0
    const isMidSong = playableMs(track) - progressMs > SONG_NEARLY_OVER_MS
    if (isOurs && isMidSong && player.is_playing) {
      round.clipStartedAt = Date.now() - (progressMs - currentClip(round).startMs)
      playOnAfterSong(roomCode, roomState, round)
      return
    }
    // A song that has finished reads as stopped at 0:00, so this is the host's doing.
    // Showing it as paused leaves Play and Next to bring our music back.
    if (player.is_playing ? !isOurs : isMidSong && progressMs > 0) {
      console.log(`[spotify:play-on] code=${roomCode} left alone, the host changed or paused the music`)
      pauseRound(roomCode, round)
      return
    }
  }
  playOn(roomCode, roomState, round)
}

interface SpotifyPlayer {
  item?: { id?: string; name?: string } | null
  progress_ms?: number | null
  is_playing?: boolean
}

// null when nothing is loaded or Spotify can't say.
async function readPlayer(roomState: RoomState): Promise<SpotifyPlayer | null> {
  const host = getHostById(roomState.hostUserId)
  const freshHost = host && await withFreshToken(host)
  if (!freshHost) return null
  try {
    const res = await spotifyFetch('https://api.spotify.com/v1/me/player', {
      headers: { Authorization: `Bearer ${freshHost.access_token}` },
    }, 3_000)
    return res.ok && res.status !== 204 ? await res.json() as SpotifyPlayer : null
  } catch {
    return null
  }
}

// Rather than fall silent, play the round's songs again in full until someone
// starts the next game. Called again, it moves on to another song.
function playOn(roomCode: string, roomState: RoomState, round: RoundState, { resume = false } = {}): void {
  yieldOtherRooms(roomState)
  clearRoundTimers(round)
  round.playingOn = true
  round.paused = false
  round.clipStartedAt = undefined
  round.clipElapsedMs = undefined
  broadcast(roomCode, { type: 'songs:exhausted', playingOn: true })
  if (round.active) persistRoomState(roomCode)

  const signal = beginPlaybackCommand(roomState)
  const listRequest = playListRequest(round)
  void (async () => {
    if (!resume) await adoptDeviceDrift(roomCode, roomState)
    if (roomState.currentRound !== round) return
    await callSpotifyOnDevice(roomCode, roomState, 'play', {
      signal,
      buildRequest: resume ? resumeRequest : listRequest,
      retryBuildRequest: listRequest,
    })
  })().catch((err) => console.error('[spotify:play]', err))
}

// Cards of the host and connected guests, so people who left don't steer the songs.
function presentCards(roomState: RoomState, round: RoundState): Tile[][] {
  const names = [...roomState.guests].filter(([, ws]) => ws.readyState === WebSocket.OPEN).map(([name]) => name)
  return [roomState.hostUserId, ...names].flatMap(key => {
    const card = round.cards.get(key)
    return card ? [card] : []
  })
}

// P2: returns true when playlist is exhausted so callers can reflect that in HTTP response
function advanceToNext(roomCode: string, roomState: RoomState): boolean {
  const round = roomState.currentRound
  if (!hasMusic(round)) return false
  clearRoundTimers(round)
  const nextIndex = round.currentSongIndex + 1
  if (round.ended || nextIndex >= round.playlist.length) {
    // Final song transitions from "playing" to "done" at this point — sweep it
    // into casual-mode players' cards so they don't miss their last tile.
    runCasualModeSweep(roomCode, roomState, { includeCurrent: true })
    playOn(roomCode, roomState, round)
    return true
  }
  const { playlist } = round
  const chosen = chooseNextSong(playlist, nextIndex, presentCards(roomState, round))
  if (chosen !== nextIndex) [playlist[nextIndex], playlist[chosen]] = [playlist[chosen], playlist[nextIndex]]
  startSong(roomCode, roomState, nextIndex)
  return false
}

// ── Room code generation ───────────────────────────────────────────────────

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ' // 24 chars: A-Z minus O and I

const RESERVED_CODES = new Set(['AUTH', 'HELP', 'PLAY', 'GAME', 'CHAT', 'TEST'])

export function generateRoomCode(): string {
  for (;;) {
    let code = ''
    for (let i = 0; i < 4; i++) {
      code += ALPHABET[crypto.randomInt(0, ALPHABET.length)]
    }
    if (!RESERVED_CODES.has(code)) return code
  }
}

export function createRoomWithRetry(
  hostUserId: string,
  codeGen: () => string = generateRoomCode
): Room {
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = codeGen()
    try {
      return createRoom(code, hostUserId)
    } catch (err: unknown) {
      // UNIQUE constraint violation — retry
      if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
        continue
      }
      throw err
    }
  }
  throw new Error('Failed to generate unique room code after 10 attempts')
}

// ── Rooms router ───────────────────────────────────────────────────────────

export const roomsRouter = new Hono<AuthEnv>()

roomsRouter.post('/account/spotify/disconnect', requireAuth, (ctx) => {
  const host = ctx.var.host
  clearHostTokens(host.user_id)
  return ctx.json({})
})

roomsRouter.post('/rooms', requireAuth, (ctx) => {
  const host = ctx.var.host
  try {
    const room = createRoomWithRetry(host.user_id)
    return ctx.json({ code: room.code, url: `/${room.code}`, created_at: room.created_at, host_name: room.host_name })
  } catch (err) {
    return ctx.json({ error: 'Failed to generate unique room code' }, 500)
  }
})

roomsRouter.get('/rooms', requireAuth, (ctx) => {
  const host = ctx.var.host
  const rooms = getRoomsByHost(host.user_id)
  return ctx.json(rooms)
})

roomsRouter.delete('/rooms/:code', requireAuth, (ctx) => {
  const host = ctx.var.host
  const code = ctx.req.param('code')

  const room = getRoomByCode(code)
  if (!room) return ctx.json({ message: 'Room not found' }, 404)
  if (room.host_user_id !== host.user_id) return ctx.json({ message: 'Forbidden' }, 403)

  // Left alone, the list would go on for hours after the session is gone.
  const roomState = roomSockets.get(code)
  if (roomState?.currentRound?.playingOn && !roomState.currentRound.paused) {
    void callSpotifyOnDevice(code, roomState, 'pause', { signal: beginPlaybackCommand(roomState), buildRequest: pauseRequest, bestEffort: true })
  }

  // Broadcast + close sockets + clear roomSockets BEFORE the DB delete so
  // in-flight reads of the room during teardown still see a valid row.
  destroyRoom(code)
  deleteRoom(code)

  return ctx.body(null, 204)
})

// The preset list for guests choosing a suggestion. They have no login, so the room is the key.
roomsRouter.get('/rooms/:code/presets', (ctx) => {
  if (!getRoomByCode(ctx.req.param('code'))) return ctx.json({ message: 'Room not found' }, 404)
  return ctx.json(PRESETS)
})

// ── Round config ───────────────────────────────────────────────────────────

const VALID_CLIP_DURATIONS: ClipDuration[] = [20, 30, 45, 60, 'full']
const VALID_START_OFFSETS: StartOffset[] = [0, 15, 30, 60]
const VALID_TITLE_REVEAL_DELAYS: TitleRevealDelay[] = [0, 5, 10, 15, null]
const VALID_AUDIO_PRESETS: AudioPreset[] = ['hype', 'deadpan', 'minimal']

function isValidClipDuration(v: unknown): v is ClipDuration {
  return (VALID_CLIP_DURATIONS as unknown[]).includes(v)
}
function isValidStartOffset(v: unknown): v is StartOffset {
  return (VALID_START_OFFSETS as unknown[]).includes(v)
}
function isValidTitleRevealDelay(v: unknown): v is TitleRevealDelay {
  return (VALID_TITLE_REVEAL_DELAYS as unknown[]).includes(v)
}
function isValidAudioPreset(v: unknown): v is AudioPreset {
  return typeof v === 'string' && (VALID_AUDIO_PRESETS as string[]).includes(v)
}

// Rooms with a round being started. A second start would deal over the first.
const startingRooms = new WeakSet<RoomState>()

// Core round creation — fetches playlist, builds pool, deals cards, writes roomState,
// broadcasts round:start, persists. Invoked from both the HTTP handler and continuous
// auto-start (Story 8-3).
async function startRound(
  code: string,
  roomState: RoomState,
  host: Host,
  config: RoundConfig,
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  let tracks
  try {
    tracks = await getPlaylistTracks(config.playlistId, host.access_token, config.songMix)
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'InsufficientTracksError') {
      return { ok: false, status: 422, message: err.message }
    }
    if (err instanceof SpotifyApiError) {
      return { ok: false, status: 502, message: 'Failed to fetch playlist from Spotify' }
    }
    throw err
  }
  if (roomSockets.get(code) !== roomState) return { ok: false, status: 503, message: 'Room session not active' }

  const playedIds = getPlayedSongs(code)
  // Story 13-10: first-round-of-session signal.
  const isFirstRound = playedIds.length === 0
  const { songs: pool, repeats } = pickRoundSongs(tracks, playedIds, config.songMix ?? suggestSongMix(tracks))

  const hostKey = host.user_id
  const guestKeys = Array.from(roomState.guests.keys())
  const playerIds = [hostKey, ...guestKeys]
  const cards = generateCards(pool, playerIds)

  // Story 9-2: playerCasualModes persists across rounds — it only changes on
  // explicit player toggle or host revoke/restore. (Was previously reset per
  // round under Story 8-4; superseded.)

  const roundStartPayload = {
    type: 'round:start',
    roundNumber: config.roundNumber,
    playlistId: config.playlistId,
    playlistName: config.playlistName,
    playlist: pool,
    clipDuration: config.clipDuration,
    startOffset: config.startOffset,
    titleRevealDelay: config.titleRevealDelay,
    audioPreset: config.audioPreset,
    allowCasualMode: config.allowCasualMode,
    paused: isFirstRound,
  }

  if (roomState.currentRound) clearRoundTimers(roomState.currentRound)
  roomState.currentRound = {
    roundNumber: config.roundNumber,
    config,
    playlist: pool,
    cards,
    roundStartPayload,
    active: true,
    currentSongIndex: -1,
    currentSongRevealed: false,
    songHistory: [],
    paused: isFirstRound,
    timers: {},
    autoMarkedTileIndices: new Map(),
  }
  roomState.pendingRound = config
  clearPlayedSuggestions(code, roomState, config.playlistId)

  if (roomState.host?.readyState === WebSocket.OPEN) {
    const hostCard = cards.get(hostKey) ?? []
    roomState.host.send(JSON.stringify({ ...roundStartPayload, card: hostCard }))
  }
  for (const [guestName, ws] of roomState.guests) {
    if (ws.readyState === WebSocket.OPEN) {
      const guestCard = cards.get(guestName) ?? []
      ws.send(JSON.stringify({ ...roundStartPayload, card: guestCard }))
    }
  }

  persistRoomState(code)

  if (repeats > 0) sendHostInfo(roomState, 'Running low on new songs, so some from earlier are back.')

  return { ok: true }
}

// Build next-round config from pendingRound and delegate to startRound. A playlistId
// swaps the music and keeps every other setting.
// Sole caller: /round/next-round ("Let It Ride", or a player's suggestion). Failures surface via the
// HTTP response — the host stays on the Game Over screen with a transient error.
async function startContinuousRound(
  code: string,
  roomState: RoomState,
  playlistId?: string,
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const host = getHostById(roomState.hostUserId)
  if (!host) return { ok: false, status: 500, message: 'Host account not found' }

  const freshHost = await withFreshToken(host)
  if (!freshHost) return { ok: false, status: 503, message: 'Spotify auth degraded' }

  const room = getRoomByCode(code)
  if (!room) return { ok: false, status: 404, message: 'Room not found' }

  const base = roomState.pendingRound
  if (!base) return { ok: false, status: 409, message: 'No pending round config' }

  const nextRoundNumber = (roomState.currentRound?.roundNumber ?? base.roundNumber) + 1
  const music = playlistId === undefined || playlistId === base.playlistId
    ? { playlistId: base.playlistId, playlistName: base.playlistName, songMix: base.songMix }
    : { playlistId, playlistName: knownPlaylistName(roomState, playlistId) }
  const config: RoundConfig = {
    ...music,
    clipDuration: base.clipDuration,
    startOffset: base.startOffset,
    titleRevealDelay: base.titleRevealDelay,
    audioPreset: base.audioPreset,
    allowCasualMode: base.allowCasualMode,
    roundNumber: nextRoundNumber,
  }

  return await startRound(code, roomState, freshHost, config)
}

roomsRouter.post('/rooms/:code/round', requireAuth, async (ctx) => {
  const host = ctx.var.host
  const code = ctx.req.param('code')

  const room = getRoomByCode(code)
  if (!room) return ctx.json({ message: 'Room not found' }, 404)
  if (room.host_user_id !== host.user_id) return ctx.json({ message: 'Forbidden' }, 403)

  const body = await ctx.req.json().catch(() => null)
  if (!body) return ctx.json({ message: 'Invalid request body' }, 400)

  const { playlistId, clipDuration, titleRevealDelay, hostName } = body
  const songMix: SongMix | undefined = body.songMix
  const startOffset: StartOffset = body.startOffset ?? DEFAULT_START_OFFSET
  const audioPreset: AudioPreset = body.audioPreset ?? 'minimal'
  const allowCasualMode: boolean = typeof body.allowCasualMode === 'boolean' ? body.allowCasualMode : false

  if (!playlistId || typeof playlistId !== 'string' || !playlistId.trim())
    return ctx.json({ message: 'playlistId is required' }, 400)
  if (!/^[A-Za-z0-9]{20,30}$/.test(playlistId))
    return ctx.json({ message: 'Invalid playlist ID' }, 400)
  if (songMix !== undefined && songMix !== 'top' && songMix !== 'whole')
    return ctx.json({ message: 'Invalid songMix' }, 400)
  if (!isValidClipDuration(clipDuration))
    return ctx.json({ message: 'Invalid clipDuration' }, 400)
  if (!isValidStartOffset(startOffset))
    return ctx.json({ message: 'Invalid startOffset' }, 400)
  if (!isValidTitleRevealDelay(titleRevealDelay))
    return ctx.json({ message: 'Invalid titleRevealDelay' }, 400)
  if (!isValidAudioPreset(audioPreset))
    return ctx.json({ message: 'Invalid audioPreset' }, 400)

  // hostName: capture-once per room, optional.
  // If room.host_name is already set, ignore the field entirely (no validation, no overwrite).
  // On first round (room.host_name IS NULL), hostName is persisted if provided and valid.
  if (room.host_name === null) {
    let resolvedName = 'Host'
    if (hostName !== undefined) {
      if (typeof hostName !== 'string') return ctx.json({ message: 'hostName must be a string' }, 400)
      const trimmed = hostName.trim()
      if (trimmed.length > 30)
        return ctx.json({ message: 'hostName must be 30 characters or fewer' }, 400)
      if (trimmed.length > 0) resolvedName = trimmed
    }
    if (roomSockets.get(code)?.guests.get(resolvedName)?.readyState === WebSocket.OPEN)
      return ctx.json({ code: 'name_taken', message: 'A guest is already using that name' }, 409)
    setRoomHostName(code, resolvedName)
    broadcast(code, { type: 'host:named', hostName: resolvedName })
  }

  const roomState = roomSockets.get(code)
  if (!roomState) return ctx.json({ message: 'Room session not active' }, 503)

  const roundNumber = roomState.currentRound
    ? roomState.currentRound.roundNumber + 1
    : roomState.pendingRound
      ? roomState.pendingRound.roundNumber + 1
      : 1

  const playlistName = knownPlaylistName(roomState, playlistId)
    ?? (typeof body.playlistName === 'string' ? body.playlistName.trim().slice(0, 200) || undefined : undefined)

  const roundConfig: RoundConfig = { playlistId, playlistName, songMix, clipDuration, startOffset, titleRevealDelay, roundNumber, audioPreset, allowCasualMode }

  if (startingRooms.has(roomState)) return ctx.json({ message: 'A round is already starting' }, 409)
  startingRooms.add(roomState)
  try {
    const freshHost = await withFreshToken(host)
    if (!freshHost) return ctx.json({ message: 'Spotify authentication degraded — please re-authenticate' }, 503)

    const result = await startRound(code, roomState, freshHost, roundConfig)
    if (!result.ok) return ctx.json({ message: result.message }, result.status as 422 | 502 | 503)

    return ctx.json(roundConfig)
  } finally {
    startingRooms.delete(roomState)
  }
})

roomsRouter.post('/rooms/:code/round/play', requireAuth, (ctx) => {
  const host = ctx.var.host
  const code = ctx.req.param('code')

  const room = getRoomByCode(code)
  if (!room) return ctx.json({ message: 'Room not found' }, 404)
  if (room.host_user_id !== host.user_id) return ctx.json({ message: 'Forbidden' }, 403)

  const roomState = roomSockets.get(code)
  const round = roomState?.currentRound
  if (!hasMusic(round)) return ctx.json({ message: 'No active round' }, 404)

  if (round.playingOn && round.paused) {
    playOn(code, roomState!, round, { resume: true })
  } else if (round.currentSongIndex === -1) {
    startSong(code, roomState!, 0)
  } else if (round.paused) {
    startSong(code, roomState!, round.currentSongIndex)
  } else {
    return ctx.json({ message: 'Round is already playing' }, 400)
  }

  return ctx.json({ songIndex: round.currentSongIndex })
})

roomsRouter.post('/rooms/:code/round/next', requireAuth, (ctx) => {
  const host = ctx.var.host
  const code = ctx.req.param('code')

  const room = getRoomByCode(code)
  if (!room) return ctx.json({ message: 'Room not found' }, 404)
  if (room.host_user_id !== host.user_id) return ctx.json({ message: 'Forbidden' }, 403)

  const roomState = roomSockets.get(code)
  const round = roomState?.currentRound
  if (!hasMusic(round)) return ctx.json({ message: 'No active round' }, 404)

  const exhausted = advanceToNext(code, roomState!)

  return ctx.json({ songIndex: round.currentSongIndex, exhausted })
})

roomsRouter.post('/rooms/:code/round/pause', requireAuth, (ctx) => {
  const host = ctx.var.host
  const code = ctx.req.param('code')

  const room = getRoomByCode(code)
  if (!room) return ctx.json({ message: 'Room not found' }, 404)
  if (room.host_user_id !== host.user_id) return ctx.json({ message: 'Forbidden' }, 403)

  const roomState = roomSockets.get(code)
  const round = roomState?.currentRound
  if (!hasMusic(round)) return ctx.json({ message: 'No active round' }, 404)

  // P6: cannot pause before the first song has started
  if (round.currentSongIndex === -1) return ctx.json({ message: 'Round not started' }, 400)

  pauseRound(code, round)

  // Fire-and-forget Spotify pause via Web API (AC 6)
  void callSpotifyOnDevice(code, roomState!, 'pause', { signal: beginPlaybackCommand(roomState!), buildRequest: pauseRequest })

  return ctx.json({})
})

// Makes Spotify match the game again after host:playback-failed. Sends whatever
// the round's state now calls for, not the command that originally failed.
roomsRouter.post('/rooms/:code/round/sync', requireAuth, (ctx) => {
  const host = ctx.var.host
  const code = ctx.req.param('code')

  const room = getRoomByCode(code)
  if (!room) return ctx.json({ message: 'Room not found' }, 404)
  if (room.host_user_id !== host.user_id) return ctx.json({ message: 'Forbidden' }, 403)

  const roomState = roomSockets.get(code)
  const round = roomState?.currentRound
  if (!hasMusic(round)) return ctx.json({ message: 'No active round' }, 404)
  if (round.currentSongIndex === -1) return ctx.json({ message: 'Round not started' }, 400)

  const signal = beginPlaybackCommand(roomState!)
  if (round.paused) {
    void callSpotifyOnDevice(code, roomState!, 'pause', { signal, buildRequest: pauseRequest })
  } else if (round.playingOn) {
    void callSpotifyOnDevice(code, roomState!, 'play', { signal, buildRequest: playListRequest(round) })
  } else {
    // Name the track: Spotify may still be on the previous song.
    const elapsedMs = round.clipStartedAt === undefined ? 0 : Date.now() - round.clipStartedAt
    void callSpotifyOnDevice(code, roomState!, 'play', {
      signal,
      buildRequest: playTrackRequest(round.playlist[round.currentSongIndex].id, currentClip(round).startMs + elapsedMs),
    })
  }

  return ctx.json({})
})

// Decides whether an SDK `ready` registration may take over playback routing.
//
// The browser SDK re-announces itself on every connect, reinit, and tab refresh,
// each time with a device id that Spotify may have rotated. Left unguarded that
// announcement overwrites activeDeviceId, so a host who picked a Connect speaker
// gets yanked back into a (frequently silent) browser player on the next track.
//
// Adopt when: nothing is routed yet, the host never picked deliberately, or the
// deliberate pick *was* the browser — the last case covers id rotation, where the
// host still means "play here" but the id has changed underneath them.
export function shouldAdoptSdkDevice(state: {
  activeDeviceId?: string
  browserSdkDeviceId?: string
  deviceExplicit?: boolean
}, newSdkDeviceId: string): boolean {
  if (!state.activeDeviceId) return true
  if (state.deviceExplicit !== true) return true
  return state.activeDeviceId === state.browserSdkDeviceId || state.activeDeviceId === newSdkDeviceId
}

// Unified handler: POST /rooms/:code/player/device (canonical, `source: 'host'`)
// + POST /rooms/:code/sdk/device (SDK `ready` callback, `source: 'sdk'`).
// When round is active-playing and the id changes, transfer Spotify
// playback to the new device; otherwise just store the selection.
const handleSetPlayerDevice = (source: 'host' | 'sdk') => async (ctx: Context<AuthEnv>) => {
  const host = ctx.var.host
  const code = ctx.req.param('code')
  if (!code) return ctx.json({ message: 'Room not found' }, 404)

  const room = getRoomByCode(code)
  if (!room) return ctx.json({ message: 'Room not found' }, 404)
  if (room.host_user_id !== host.user_id) return ctx.json({ message: 'Forbidden' }, 403)

  const body = await ctx.req.json().catch(() => null)
  if (!body || typeof body.deviceId !== 'string' || body.deviceId.length === 0) return ctx.json({ message: 'Invalid request body' }, 400)

  const roomState = roomSockets.get(code)
  if (!roomState) return ctx.json({ message: 'Room session not active' }, 503)

  const newId: string = body.deviceId
  const newType: string | undefined = source === 'sdk' ? 'Computer' : typeof body.deviceType === 'string' ? body.deviceType : undefined
  const round = roomState.currentRound
  const isActivePlaying = hasMusic(round) && !round.paused

  if (source === 'sdk') {
    // Register the browser player regardless — Spotify needs it known, and a
    // later explicit "play in this browser" pick has to be able to match it.
    if (!shouldAdoptSdkDevice(roomState, newId)) {
      console.log(`[spotify:device] code=${code} sdk registration ignored — host pinned ${roomState.activeDeviceId}`)
      roomState.browserSdkDeviceId = newId
      persistRoomState(code)
      return ctx.json({ adopted: false, activeDeviceId: roomState.activeDeviceId })
    }
    roomState.browserSdkDeviceId = newId
  }

  // Same-device no-op during active playback (AC #17)
  if (isActivePlaying && roomState.activeDeviceId === newId) {
    if (newType) roomState.activeDeviceType = newType
    if (source === 'host' && roomState.deviceExplicit !== true) {
      roomState.deviceExplicit = true
      persistRoomState(code)
    }
    return ctx.json({ adopted: true, activeDeviceId: newId })
  }

  if (isActivePlaying && roomState.activeDeviceId !== newId) {
    const freshHost = await withFreshToken(host)
    if (!freshHost) return ctx.json({ message: 'Spotify auth degraded' }, 503)

    const expectedTrack = round!.currentSongIndex >= 0 ? round!.playlist[round!.currentSongIndex] : null
    if (expectedTrack) {
      // Temporarily adopt the new device so reissueExpectedTrack targets it, then
      // re-issue the current BB track. A plain PUT /me/player { play: true } would
      // resume whatever was last playing on the new device instead of the BB song
      // (the "test song" activation problem on mobile).
      const prevDeviceId = roomState.activeDeviceId
      const prevDeviceType = roomState.activeDeviceType
      const prevClip = round!.currentClip
      roomState.activeDeviceId = newId
      roomState.activeDeviceType = newType
      const ok = await reissueExpectedTrack(code, roomState, round!.playingOn ? playOnIds(round!) : [expectedTrack.id], round!.playingOn ? 0 : freshStartMs(roomState, round!), freshHost.access_token)
      if (!ok) {
        console.error('[spotify:transfer] reissue failed', { code, source, deviceId: newId })
        // An explicit pick that can't be transferred to is a real dead end — tell
        // the host so they can choose another device.
        if (source === 'host') {
          roomState.activeDeviceId = prevDeviceId
          roomState.activeDeviceType = prevDeviceType
          round!.currentClip = prevClip
          return ctx.json({ message: 'Device unavailable — pick another' }, 502)
        }
        // An SDK registration is not a request to move audio, so its failure must
        // not be destructive. Spotify routinely rejects a just-announced device id
        // for a moment; reverting here restored a prevDeviceId that a prior 404
        // had already cleared, leaving the room with no device at all and playing
        // the next songs into silence. Keep the browser as the routing target and
        // let the next track change use it.
        console.warn(`[spotify:transfer] code=${code} keeping sdk device ${newId} despite failed reissue`)
      }
    }
    // index = -1: no song yet — skip; the upcoming startSong call will target the new activeDeviceId.
  }

  roomState.activeDeviceId = newId
  roomState.activeDeviceType = newType
  if (source === 'host') roomState.deviceExplicit = true
  persistRoomState(code)
  return ctx.json({ adopted: true, activeDeviceId: newId })
}

roomsRouter.post('/rooms/:code/player/device', requireAuth, handleSetPlayerDevice('host'))
roomsRouter.post('/rooms/:code/sdk/device', requireAuth, handleSetPlayerDevice('sdk'))

// Lists Spotify Connect devices available to the host. Client (Story 10-2)
// renders the picker from this response; fields match Spotify's own shape.
roomsRouter.get('/rooms/:code/player/devices', requireAuth, async (ctx) => {
  const host = ctx.var.host
  const code = ctx.req.param('code')

  const room = getRoomByCode(code)
  if (!room) return ctx.json({ message: 'Room not found' }, 404)
  if (room.host_user_id !== host.user_id) return ctx.json({ message: 'Forbidden' }, 403)

  const freshHost = await withFreshToken(host)
  if (!freshHost) return ctx.json({ message: 'Spotify auth degraded' }, 503)

  let res: Response
  try {
    res = await spotifyFetch('https://api.spotify.com/v1/me/player/devices', {
      headers: { Authorization: `Bearer ${freshHost.access_token}` },
    })
  } catch (err) {
    console.error('[spotify:devices]', err)
    return ctx.json({ message: 'Spotify devices fetch failed' }, 502)
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    console.error(`[spotify:devices] ${res.status}`, text)
    return ctx.json({ message: 'Spotify devices fetch failed' }, 502)
  }

  const json = await res.json().catch(() => null) as { devices?: Array<Record<string, unknown>> } | null
  const raw = Array.isArray(json?.devices) ? json!.devices! : []
  const devices = raw.map(d => ({
    id: d.id,
    name: d.name,
    type: d.type,
    is_active: d.is_active,
    is_restricted: d.is_restricted,
    volume_percent: d.volume_percent,
  }))

  return ctx.json({ devices })
})

// Story 12-2: reconcile room state with Spotify's /me/player truth. Called by
// the host client on initial session:connect and on every wsClient.onResume.
// Handles device drift (adopt new active device), track drift (re-issue play),
// position drift (realign next-song timer), and paused state. See AC #5/#6.
const POSITION_DRIFT_TOLERANCE_MS = 2_000

roomsRouter.post('/rooms/:code/host/resume', requireAuth, async (ctx) => {
  const host = ctx.var.host
  const code = ctx.req.param('code')

  const room = getRoomByCode(code)
  if (!room) return ctx.json({ message: 'Room not found' }, 404)
  if (room.host_user_id !== host.user_id) return ctx.json({ message: 'Forbidden' }, 403)

  const roomState = roomSockets.get(code)
  if (!roomState) return ctx.json({ message: 'Room session not active' }, 503)

  const freshHost = await withFreshToken(host)
  if (!freshHost) return ctx.json({ message: 'Spotify auth degraded' }, 503)

  let res: Response
  try {
    res = await spotifyFetch('https://api.spotify.com/v1/me/player', {
      headers: { Authorization: `Bearer ${freshHost.access_token}` },
    })
  } catch (err) {
    console.error('[host:resume] fetch failed', err)
    return ctx.json({ state: 'no-device' })
  }

  // 204 = no active player/device
  if (res.status === 204 || res.status === 404) {
    console.log(`[host:resume] code=${code} state=no-device device=${roomState.activeDeviceId ?? 'none'}`)
    return ctx.json({ state: 'no-device' })
  }
  if (res.status === 401) {
    refreshWithRetry(host.user_id).catch(() => {})
    return ctx.json({ message: 'Spotify auth degraded' }, 503)
  }
  if (!res.ok) {
    console.error(`[host:resume] spotify ${res.status}`)
    return ctx.json({ state: 'no-device' })
  }

  const body = await res.json().catch(() => null) as {
    device?: { id: string | null; name: string; type: string; is_active?: boolean } | null
    item?: { uri?: string; id?: string } | null
    progress_ms?: number | null
    is_playing?: boolean
  } | null

  const device = body?.device
  if (!device || !device.id) {
    console.log(`[host:resume] code=${code} state=no-device device=none`)
    return ctx.json({ state: 'no-device' })
  }

  // Spotify is the source of truth for device shape but strings may rarely be
  // absent on partial responses — guard downstream clients from `undefined`.
  const spotifyDevice = {
    id: device.id,
    name: typeof device.name === 'string' ? device.name : 'Spotify device',
    type: typeof device.type === 'string' ? device.type : 'Unknown',
  }
  const spotifyTrackUri: string | null = body?.item?.uri ?? null
  const spotifyPositionMs: number = typeof body?.progress_ms === 'number' ? body.progress_ms : 0
  const spotifyIsPlaying: boolean = body?.is_playing === true

  const round = roomState.currentRound
  const roundActive = !!round && round.active

  // Adopt a new active device whenever the server's view differs. This covers
  // the case where the user transferred playback from Spotify directly.
  roomState.activeDeviceType = spotifyDevice.type
  if (roomState.activeDeviceId !== device.id) {
    roomState.activeDeviceId = device.id
    // A device the host moved to inside the Spotify app is as deliberate as one
    // picked in our own UI — pin it so SDK re-registration can't undo it.
    roomState.deviceExplicit = device.id !== roomState.browserSdkDeviceId
    persistRoomState(code)
    broadcast(code, { type: 'host:device-changed', device: spotifyDevice })
  }

  // Round not active: just adopt and return ok.
  if (!roundActive) {
    console.log(`[host:resume] code=${code} state=ok device=${device.id}`)
    return ctx.json({
      state: 'ok',
      device: spotifyDevice,
      track: spotifyTrackUri,
      position: spotifyPositionMs,
      isPlaying: spotifyIsPlaying,
    })
  }

  // Round is active. Consult expected track.
  const expectedTrack = round.currentSongIndex >= 0 ? round.playlist[round.currentSongIndex] : null
  if (!expectedTrack) {
    // Round active but no current song yet (index -1). Nothing to reconcile.
    console.log(`[host:resume] code=${code} state=ok device=${device.id}`)
    return ctx.json({ state: 'ok', device: spotifyDevice, track: spotifyTrackUri, position: spotifyPositionMs, isPlaying: spotifyIsPlaying })
  }
  const expectedUri = `spotify:track:${expectedTrack.id}`

  // Paused: surface "Tap to resume" to the client — do not auto-resume.
  if (!spotifyIsPlaying) {
    console.log(`[host:resume] code=${code} state=spotify-paused device=${device.id}`)
    return ctx.json({
      state: 'spotify-paused',
      device: spotifyDevice,
      track: spotifyTrackUri,
      position: spotifyPositionMs,
    })
  }

  // Playing a different track than expected → drift-correct via re-issue play.
  // Never in a paused game, where that would start music, or once Spotify is
  // playing on by itself, where any song is right.
  if (spotifyTrackUri !== expectedUri && !round.paused && !round.playingOn) {
    // Re-check the round hasn't ended/advanced while awaiting Spotify — without
    // this guard we could PUT play for a stale track over a game-over screen.
    const roundStillMatches = roomState.currentRound === round && round.active
    if (!roundStillMatches) {
      console.log(`[host:resume] code=${code} state=ok device=${device.id} (round advanced mid-resume)`)
      return ctx.json({ state: 'ok', device: spotifyDevice, track: spotifyTrackUri, position: spotifyPositionMs, isPlaying: spotifyIsPlaying })
    }
    const reissueStartOffsetMs = freshStartMs(roomState, round)
    const reissueOk = await reissueExpectedTrack(code, roomState, [expectedTrack.id], reissueStartOffsetMs, freshHost.access_token)
    if (!reissueOk) {
      console.log(`[host:resume] code=${code} state=drift-unresolvable device=${device.id}`)
      return ctx.json({ state: 'drift-unresolvable' })
    }
    console.log(`[host:resume] code=${code} state=drift-corrected device=${device.id}`)
    return ctx.json({
      state: 'drift-corrected',
      device: spotifyDevice,
      track: expectedUri,
      position: reissueStartOffsetMs,
    })
  }

  // Same track, playing. Check position drift against server's expected elapsed.
  // Skip when round.paused — the server is in a pause window where clipStartedAt
  // is stale relative to the playback clock; falsely "correcting" would re-arm
  // the autoAdvance timer against a phantom elapsed time.
  const { startMs, durationMs: clipMs } = currentClip(round)
  if (round.clipStartedAt !== undefined && !round.paused) {
    const spotifyElapsedMs = Math.max(0, spotifyPositionMs - startMs)

    if (spotifyElapsedMs >= clipMs) {
      if (roomState.currentRound === round && round.active) {
        void advanceToNext(code, roomState)
      }
      return ctx.json({ state: 'advanced' })
    }

    const expectedElapsedMs = Date.now() - round.clipStartedAt
    const driftMs = Math.abs(spotifyElapsedMs - expectedElapsedMs)
    if (driftMs > POSITION_DRIFT_TOLERANCE_MS) {
      const newRemaining = Math.max(0, clipMs - spotifyElapsedMs)
      clearTimeout(round.timers.autoAdvance)
      round.clipStartedAt = Date.now() - spotifyElapsedMs
      round.timers.autoAdvance = setTimeout(() => {
        if (roomState.currentRound !== round) return
        advanceToNext(code, roomState)
      }, newRemaining)
      console.log(`[host:resume] code=${code} state=drift-corrected device=${device.id} (timer realigned drift=${driftMs}ms remaining=${newRemaining}ms)`)
      return ctx.json({
        state: 'drift-corrected',
        device: spotifyDevice,
        track: spotifyTrackUri,
        position: spotifyPositionMs,
      })
    }
  }

  console.log(`[host:resume] code=${code} state=ok device=${device.id}`)
  return ctx.json({
    state: 'ok',
    device: spotifyDevice,
    track: spotifyTrackUri,
    position: spotifyPositionMs,
    isPlaying: spotifyIsPlaying,
  })
})

// Helper: re-issue `PUT /me/player/play` for the expected track on the current device.
// 404 → device went away → drift-unresolvable. Returns true on success.
async function reissueExpectedTrack(
  code: string,
  roomState: RoomState,
  trackIds: string[],
  positionMs: number,
  accessToken: string,
): Promise<boolean> {
  const deviceId = roomState.activeDeviceId
  if (!deviceId) return false
  try {
    const res = await spotifyFetch(`https://api.spotify.com/v1/me/player/play?device_id=${encodeURIComponent(deviceId)}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ uris: trackIds.map((id) => `spotify:track:${id}`), position_ms: positionMs }),
    })
    if (res.status === 404) {
      // Device vanished between /me/player and our play re-issue.
      return false
    }
    if (!res.ok) {
      console.error(`[host:resume] reissue ${res.status} code=${code}`)
      return false
    }
    return true
  } catch (err) {
    console.error('[host:resume] reissue fetch failed', err)
    return false
  }
}

roomsRouter.post('/rooms/:code/round/end', requireAuth, (ctx) => {
  const host = ctx.var.host
  const code = ctx.req.param('code')

  const room = getRoomByCode(code)
  if (!room) return ctx.json({ message: 'Room not found' }, 404)
  if (room.host_user_id !== host.user_id) return ctx.json({ message: 'Forbidden' }, 403)

  const roomState = roomSockets.get(code)
  const round = roomState?.currentRound
  if (!round?.active) return ctx.json({ message: 'No active round' }, 404)

  clearRoundTimers(round)
  roomState!.currentRound = undefined

  roomState!.sessionStats.lastRoundWinner = null

  broadcast(code, { type: 'round:end' })
  broadcast(code, {
    type: 'stats:updated',
    winsByName: { ...roomState!.sessionStats.winsByName },
    lastRoundWinner: roomState!.sessionStats.lastRoundWinner,
  })

  deleteActiveRoom(code)

  return ctx.json({})
})

roomsRouter.post('/rooms/:code/round/claim', async (ctx) => {
  const code = ctx.req.param('code')

  const room = getRoomByCode(code)
  if (!room) return ctx.json({ message: 'Room not found' }, 404)

  const roomState = roomSockets.get(code)
  const round = roomState?.currentRound
  if (!roomState || !round) return ctx.json({ message: 'No active round' }, 404)

  if (!round.active || round.ended) return ctx.json({ message: 'Round already ended' }, 409)

  // Renames are refused while this is non-empty, so a claimer's card can't move
  // under them while the body is still arriving.
  const claim = crypto.randomUUID()
  roomState.pendingClaims.add(claim)
  try {
    const body = await ctx.req.json().catch(() => null)
    const playerName = typeof body?.playerName === 'string' ? body.playerName.trim() : ''
    if (!playerName || !Array.isArray(body.claimedTileIds) ||
        !body.claimedTileIds.every((id: unknown) => typeof id === 'string')) {
      return ctx.json({ message: 'Invalid request body' }, 400)
    }
    const { claimedTileIds } = body as { claimedTileIds: string[] }

    // Someone else may have won, or the round changed, while the body arrived.
    // No awaits from here to the win being recorded.
    if (roomState.currentRound !== round || !round.active || round.ended)
      return ctx.json({ message: 'Round already ended' }, 409)

    const cardKey = playerName === room.host_name ? room.host_user_id : playerName
    const card = round.cards.get(cardKey)
    if (!card) return ctx.json({ message: 'Player card not found' }, 422)

    const effectiveId = (tile: { free?: boolean; trackId: string }) => tile.free ? 'FREE' : tile.trackId

    // All claimed IDs must be present on the player's card
    const allOnCard = claimedTileIds.every(id => card.some(t => effectiveId(t) === id))
    if (!allOnCard) return ctx.json({ message: 'Claimed tile not on player card' }, 422)

    // Non-FREE claimed IDs must all be in song history (i.e. have been played)
    const nonFree = claimedTileIds.filter(id => id !== 'FREE')
    const allPlayed = nonFree.every(id => round.songHistory.some(e => e.trackId === id))
    if (!allPlayed) return ctx.json({ message: 'Claimed tile has not been played' }, 422)

    // At least one complete WIN_LINE must exist in claimed set
    const claimedSet = new Set(claimedTileIds)
    let winningTileIds: string[] | null = null
    for (const line of WIN_LINES) {
      const lineIds = line.map(i => effectiveId(card[i]))
      if (lineIds.every(id => claimedSet.has(id))) {
        winningTileIds = lineIds
        break
      }
    }
    if (!winningTileIds) return ctx.json({ message: 'No complete winning line in claimed tiles' }, 422)

    clearRoundTimers(round)
    round.active = false
    round.ended = true

    // Story 13-1: persist win details so reconnecting clients can receive a round:win replay.
    // Snapshot songHistory and winnerCard (not live refs) so post-win mutations can't leak into the replay payload.
    round.winData = {
      winnerName: playerName,
      winningTileIds,
      songHistory: round.songHistory.slice(),
      winnerCard: card.map(t => ({ ...t })),
    }

    roomState.sessionStats.winsByName[playerName] = (roomState.sessionStats.winsByName[playerName] ?? 0) + 1
    roomState.sessionStats.lastRoundWinner = playerName

    broadcast(code, {
      type: 'round:win',
      winnerName: playerName,
      winningTileIds,
      songHistory: round.songHistory,
      winnerCard: card,
    })

    broadcast(code, {
      type: 'stats:updated',
      winsByName: { ...roomState.sessionStats.winsByName },
      lastRoundWinner: roomState.sessionStats.lastRoundWinner,
    })

    persistRoomState(code)
    deleteActiveRoom(code)

    if (!round.paused && !round.playingOn) playOnAfterSong(code, roomState, round)

    return ctx.json({})
  } finally {
    roomState.pendingClaims.delete(claim)
  }
})

const canConfigure = (round: RoundState | undefined): round is RoundState =>
  round?.active === true || round?.ended === true

// PATCH /round-config — host edits the live round's config mid-round (Story 9-2).
// Mutates both currentRound.config (so startSong picks up new values on the next draw)
// and pendingRound (so Let It Ride inherits the newest values). Ephemeral: not persisted.
// On a won round only the next one is left to change.
roomsRouter.patch('/rooms/:code/round-config', requireAuth, async (ctx) => {
  const host = ctx.var.host
  const code = ctx.req.param('code')

  const room = getRoomByCode(code)
  if (!room) return ctx.json({ message: 'Room not found' }, 404)
  if (room.host_user_id !== host.user_id) return ctx.json({ message: 'Forbidden' }, 403)

  const roomState = roomSockets.get(code)
  if (!roomState) return ctx.json({ message: 'Room session not active' }, 503)

  if (!canConfigure(roomState.currentRound)) {
    return ctx.json({ message: 'No active round' }, 409)
  }

  const body = await ctx.req.json().catch(() => null)
  if (!body || typeof body !== 'object') return ctx.json({ message: 'Invalid request body' }, 400)

  // Re-check round state after the await — a concurrent end-round could have
  // nulled currentRound while we were parsing the JSON body.
  if (!canConfigure(roomState.currentRound)) {
    return ctx.json({ message: 'No active round' }, 409)
  }

  const b = body as Record<string, unknown>
  const hasClip = Object.prototype.hasOwnProperty.call(b, 'clipDuration')
  const hasStart = Object.prototype.hasOwnProperty.call(b, 'startOffset')
  const hasReveal = Object.prototype.hasOwnProperty.call(b, 'titleRevealDelay')
  const hasPreset = Object.prototype.hasOwnProperty.call(b, 'audioPreset')
  const hasCasual = Object.prototype.hasOwnProperty.call(b, 'allowCasualMode')

  if (!hasClip && !hasStart && !hasReveal && !hasPreset && !hasCasual) {
    return ctx.json({ message: 'No valid fields' }, 400)
  }

  if (hasClip && !isValidClipDuration(b.clipDuration))
    return ctx.json({ message: 'Invalid clipDuration' }, 400)
  if (hasStart && !isValidStartOffset(b.startOffset))
    return ctx.json({ message: 'Invalid startOffset' }, 400)
  if (hasReveal && !isValidTitleRevealDelay(b.titleRevealDelay))
    return ctx.json({ message: 'Invalid titleRevealDelay' }, 400)
  if (hasPreset && !isValidAudioPreset(b.audioPreset))
    return ctx.json({ message: 'Invalid audioPreset' }, 400)
  if (hasCasual && typeof b.allowCasualMode !== 'boolean')
    return ctx.json({ message: 'Invalid allowCasualMode' }, 400)

  const current = roomState.currentRound.config
  const merged: RoundConfig = {
    ...current,
    ...(hasClip ? { clipDuration: b.clipDuration as ClipDuration } : {}),
    ...(hasStart ? { startOffset: b.startOffset as StartOffset } : {}),
    ...(hasReveal ? { titleRevealDelay: b.titleRevealDelay as TitleRevealDelay } : {}),
    ...(hasPreset ? { audioPreset: b.audioPreset as AudioPreset } : {}),
    ...(hasCasual ? { allowCasualMode: b.allowCasualMode as boolean } : {}),
  }

  roomState.currentRound.config = merged
  roomState.currentRound.roundStartPayload = {
    ...roomState.currentRound.roundStartPayload,
    clipDuration: merged.clipDuration,
    startOffset: merged.startOffset,
    titleRevealDelay: merged.titleRevealDelay,
    audioPreset: merged.audioPreset,
    allowCasualMode: merged.allowCasualMode,
  }
  if (roomState.pendingRound) {
    roomState.pendingRound = {
      ...roomState.pendingRound,
      ...(hasClip ? { clipDuration: b.clipDuration as ClipDuration } : {}),
      ...(hasStart ? { startOffset: b.startOffset as StartOffset } : {}),
      ...(hasReveal ? { titleRevealDelay: b.titleRevealDelay as TitleRevealDelay } : {}),
      ...(hasPreset ? { audioPreset: b.audioPreset as AudioPreset } : {}),
      ...(hasCasual ? { allowCasualMode: b.allowCasualMode as boolean } : {}),
    }
  }

  // Story 9-2: when the host flips allowCasualMode, snapshot + revoke every
  // active player casual mode (true→false) or restore from the snapshot and
  // run catch-up sweeps (false→true). The snapshot persists across round
  // boundaries so toggling back on in a later round still restores.
  if (hasCasual) {
    const wasAllowed = current.allowCasualMode
    const nowAllowed = b.allowCasualMode as boolean
    if (wasAllowed && !nowAllowed) {
      roomState.priorCasualModes = new Set()
      for (const [name, on] of roomState.playerCasualModes.entries()) {
        if (on !== true) continue
        roomState.priorCasualModes.add(name)
        roomState.playerCasualModes.set(name, false)
        roomState.currentRound.autoMarkedTileIndices.delete(name)
        broadcast(code, { type: 'player:casual-mode-changed', name, enabled: false })
      }
    } else if (!wasAllowed && nowAllowed && roomState.priorCasualModes) {
      for (const name of roomState.priorCasualModes) {
        roomState.playerCasualModes.set(name, true)
        broadcast(code, { type: 'player:casual-mode-changed', name, enabled: true })
        runCasualModeSweep(code, roomState, { playerName: name, isCatchUp: true })
      }
      roomState.priorCasualModes = undefined
    }
  }

  // Narrow broadcast to only the fields that were actually patched, so a
  // client with an in-flight optimistic edit on a different row doesn't get
  // clobbered by an echo of the stale value for that row.
  const changedConfig: Partial<RoundConfig> = {
    ...(hasClip ? { clipDuration: merged.clipDuration } : {}),
    ...(hasStart ? { startOffset: merged.startOffset } : {}),
    ...(hasReveal ? { titleRevealDelay: merged.titleRevealDelay } : {}),
    ...(hasPreset ? { audioPreset: merged.audioPreset } : {}),
    ...(hasCasual ? { allowCasualMode: merged.allowCasualMode } : {}),
  }
  // The next round:start brings these. Sent now, they would restyle the win screen.
  if (roomState.currentRound.active) broadcast(code, { type: 'round-config:changed', config: changedConfig })
  return ctx.json(merged)
})

// POST /round/next-round — host starts the next round with the same config ("Let It Ride").
roomsRouter.post('/rooms/:code/round/next-round', requireAuth, async (ctx) => {
  const host = ctx.var.host
  const code = ctx.req.param('code')

  const room = getRoomByCode(code)
  if (!room) return ctx.json({ message: 'Room not found' }, 404)
  if (room.host_user_id !== host.user_id) return ctx.json({ message: 'Forbidden' }, 403)

  const roomState = roomSockets.get(code)
  if (!roomState) return ctx.json({ message: 'Room session not active' }, 503)

  if (!roomState.currentRound || roomState.currentRound.ended !== true) {
    return ctx.json({ message: 'No completed round' }, 409)
  }
  if (!roomState.pendingRound) {
    return ctx.json({ message: 'No pending round config' }, 409)
  }

  const body = await ctx.req.json().catch(() => null) as { playlistId?: unknown } | null
  const playlistId = body?.playlistId
  if (playlistId !== undefined && (typeof playlistId !== 'string' || !/^[A-Za-z0-9]{20,30}$/.test(playlistId)))
    return ctx.json({ message: 'Invalid playlist ID' }, 400)

  if (startingRooms.has(roomState)) return ctx.json({ message: 'A round is already starting' }, 409)
  startingRooms.add(roomState)
  const result = await startContinuousRound(code, roomState, playlistId).finally(() => startingRooms.delete(roomState))
  if (!result.ok) {
    switch (result.status) {
      case 404: return ctx.json({ message: result.message }, 404)
      case 409: return ctx.json({ message: result.message }, 409)
      case 422: return ctx.json({ message: result.message }, 422)
      case 502: return ctx.json({ message: result.message }, 502)
      case 503: return ctx.json({ message: result.message }, 503)
      default:  return ctx.json({ message: result.message }, 500)
    }
  }

  return ctx.json({})
})
