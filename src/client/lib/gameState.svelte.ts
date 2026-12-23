import type { AudioPreset, StartOffset } from './api.ts'

export type ClipDuration = number | 'full'
import { computePlayerCount } from './waitingRoom.ts'
import {
  initTiles,
  applyMask,
  applyAutoMarks,
  startReveal,
  finishReveal,
  toggleMark,
  applyWinPath,
  restoreMarks,
  isWinningLine,
} from './bingo.ts'
import type { ClientTile, Tile, TitleRevealDelay } from './bingo.ts'
import { applyPlayerEvent } from './ws.ts'
import type { Suggestion } from './suggestions.ts'
import { DEFAULT_CLIP_DURATION, DEFAULT_START_OFFSET, isValidClipDuration, isValidStartOffset, isValidTitleRevealDelay, isValidAudioPreset } from './hostPrefs.ts'

export const WIN_LINES: number[][] = [
  [0,1,2,3,4], [5,6,7,8,9], [10,11,12,13,14], [15,16,17,18,19], [20,21,22,23,24],
  [0,5,10,15,20], [1,6,11,16,21], [2,7,12,17,22], [3,8,13,18,23], [4,9,14,19,24],
  [0,6,12,18,24], [4,8,12,16,20],
]

const CLAIM_RETRY_MS = 3000
// On a dead connection the request can hang for minutes.
const CLAIM_TIMEOUT_MS = 10_000

export type HistoryEntry = {
  trackId: string
  title: string
  artist: string
  albumArtUrl: string
  songIndex: number
}

export type WinData = {
  winnerName: string
  winningTileIds: string[]
  songHistory: HistoryEntry[]
  winnerCard: Tile[]
}

/**
 * Shared reactive game state for both the guest and host room pages.
 * Call this once during component initialisation; it uses Svelte 5 runes internally.
 *
 * Both pages call processWsMessage() for every incoming WS message and then handle
 * any page-specific state changes themselves (isPlaying, etc.).
 */
export function createGameState({
  code,
  getPlayerName,
  initialPlayers = [],
  initialWinsByName = {},
  initialLastRoundWinner = null,
  initialCasualModeNames = [],
  getMarksForCard,
  onTileMark,
}: {
  code: string
  /** Returns the player name to use when submitting a bingo claim. */
  getPlayerName: () => string | null
  initialPlayers?: string[]
  initialWinsByName?: Record<string, number>
  initialLastRoundWinner?: string | null
  initialCasualModeNames?: string[]
  /**
   * Called on round:start with the raw card array.
   * Use this to update a localStorage key and return any saved marks.
   * Omit for hosts — no mark persistence needed.
   */
  getMarksForCard?: (card: Tile[]) => Set<string>
  /** Called after a tile is marked or unmarked — e.g. to persist to localStorage. */
  onTileMark?: (tiles: ClientTile[]) => void
}) {
  let tiles = $state<ClientTile[]>([])
  let roundConfig = $state<{ titleRevealDelay: TitleRevealDelay } | null>(null)
  let clipDuration = $state<ClipDuration>(DEFAULT_CLIP_DURATION)
  let startOffset = $state<StartOffset>(DEFAULT_START_OFFSET)
  let audioPreset = $state<AudioPreset>('minimal')
  let playlist = $state<{ id: string; name: string | null } | null>(null)
  let suggestions = $state<Suggestion[]>([])
  let winData = $state<WinData | null>(null)
  let isClaiming = $state(false)
  let hasAutoClaimedThisRound = false
  // Plain variables: the pages call handleBingoClick from an $effect
  let claimRequest: AbortController | undefined
  let claimRetryTimer: ReturnType<typeof setTimeout> | undefined
  let songHistory = $state<HistoryEntry[]>([])
  const playedTrackIds = $derived(new Set(songHistory.map(e => e.trackId)))
  const hasBingo = $derived(
    tiles.length > 0 &&
    winData === null &&
    WIN_LINES.some(line => isWinningLine(tiles, line, playedTrackIds))
  )
  let revealTimer: ReturnType<typeof setTimeout> | undefined
  let nopeIndex = $state<number | null>(null)
  let nopeTimer: ReturnType<typeof setTimeout> | undefined
  let showHistory = $state(false)
  let showPlayers = $state(false)
  let currentRevealed = $state(false)
  let songIndex = $state<number | null>(null)
  let players = $state<string[]>(initialPlayers)
  const playerCount = $derived(computePlayerCount(players))
  let winsByName = $state<Record<string, number>>({ ...initialWinsByName })
  let lastRoundWinner = $state<string | null>(initialLastRoundWinner)
  let highestRoundNumber = $state(0)
  let hasStats = $state(Object.keys(initialWinsByName).length > 0 || initialLastRoundWinner !== null)
  const showStats = $derived(hasStats && highestRoundNumber >= 2)
  let allowCasualMode = $state(false)
  let casualModePlayers = $state<Set<string>>(new Set(initialCasualModeNames))
  let catchUpToastCount = $state<number | null>(null)
  let catchUpToastId = $state<number | null>(null)
  let playbackStartedAt = $state(0)
  let effectiveDurationMs = $state(0)
  let pausedAt = $state(0)
  let songTempo = $state<{ trackId: string; bpm: number } | null>(null)

  function handleTileClick(index: number) {
    const tile = tiles[index]
    if (!tile || tile.free) return
    if (tile.state !== 'marked' && !playedTrackIds.has(tile.trackId)) {
      clearTimeout(nopeTimer)
      nopeIndex = null
      queueMicrotask(() => { nopeIndex = index })
      nopeTimer = setTimeout(() => { nopeIndex = null }, 450)
      return
    }
    clearTimeout(nopeTimer)
    nopeIndex = null
    tiles = toggleMark(tiles, index)
    onTileMark?.(tiles)
  }

  /** Drops any pending retry and ignores the answer to a claim still in flight. */
  function abandonClaim() {
    clearTimeout(claimRetryTimer)
    claimRequest?.abort()
    claimRequest = undefined
  }

  async function handleBingoClick() {
    // Read before the guard so the pages' $effect re-runs whenever the tiles change
    const claimedTileIds = tiles
      .filter(t => t.state === 'marked' || t.state === 'free')
      .map(t => t.free ? 'FREE' : t.trackId)
    if (hasAutoClaimedThisRound) return
    const playerName = getPlayerName()
    if (!playerName) return
    hasAutoClaimedThisRound = true
    isClaiming = true
    const request = new AbortController()
    claimRequest = request
    const timeout = setTimeout(() => request.abort(), CLAIM_TIMEOUT_MS)
    let status: number | null = null
    try {
      const res = await fetch(`/api/rooms/${code}/round/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ playerName, claimedTileIds }),
        signal: request.signal,
      })
      status = res.status
    } catch { /* no answer: retried below */ }
    clearTimeout(timeout)
    if (claimRequest !== request) return
    claimRequest = undefined
    if (status === 200) return
    isClaiming = false
    if ((status === null || status >= 500) && hasBingo) {
      // The guard stays set during the wait, so tile changes can't claim early
      claimRetryTimer = setTimeout(() => {
        hasAutoClaimedThisRound = false
        if (hasBingo) handleBingoClick()
      }, CLAIM_RETRY_MS)
    } else {
      hasAutoClaimedThisRound = false
    }
  }

  /**
   * Process a parsed WS message for all shared game state.
   * Call this first in every WS message handler, then handle page-specific
   * state (isPlaying, etc.) for messages you also care about.
   */
  function processWsMessage(data: Record<string, unknown>): void {
    if (data.type === 'round:start') {
      clearTimeout(revealTimer)
      clearTimeout(nopeTimer)
      nopeIndex = null
      const card = data.card as Tile[]
      roundConfig = { titleRevealDelay: data.titleRevealDelay as TitleRevealDelay }
      clipDuration = (data.clipDuration as ClipDuration | undefined) ?? DEFAULT_CLIP_DURATION
      startOffset = (data.startOffset as StartOffset | undefined) ?? DEFAULT_START_OFFSET
      audioPreset = (data.audioPreset as AudioPreset | undefined) ?? 'minimal'
      playlist = typeof data.playlistId === 'string'
        ? { id: data.playlistId, name: (data.playlistName as string | undefined) ?? null }
        : null
      allowCasualMode = (data.allowCasualMode as boolean | undefined) ?? false
      catchUpToastCount = null
      catchUpToastId = null
      winData = null
      // Also on a reconnect resending this round: a claim sent before the drop may
      // never be answered, and the server refuses a duplicate harmlessly.
      abandonClaim()
      isClaiming = false
      hasAutoClaimedThisRound = false
      const rawHistory = (data.songHistory as HistoryEntry[] | undefined) ?? []
      songHistory = rawHistory.slice().reverse()
      const playedIds = new Set(rawHistory.map(e => e.trackId))
      tiles = restoreMarks(initTiles(card), getMarksForCard?.(card) ?? new Set<string>(), playedIds)
      songIndex = rawHistory.length > 0 ? rawHistory[rawHistory.length - 1].songIndex : null
      currentRevealed = (data.currentSongRevealed as boolean | undefined) ?? false
      highestRoundNumber = Math.max(highestRoundNumber, (data.roundNumber as number | undefined) ?? 0)
      playbackStartedAt = 0
      effectiveDurationMs = 0
      pausedAt = 0
    } else if (data.type === 'session:connect') {
      suggestions = [] // the server follows up if there are any
    } else if (data.type === 'suggestions:updated') {
      suggestions = (data.suggestions as Suggestion[] | undefined) ?? []
    } else if (data.type === 'round-config:changed') {
      const cfg = (data.config as Record<string, unknown> | undefined) ?? {}
      if ('clipDuration' in cfg && isValidClipDuration(cfg.clipDuration)) {
        clipDuration = cfg.clipDuration
      }
      if ('startOffset' in cfg && isValidStartOffset(cfg.startOffset)) {
        startOffset = cfg.startOffset
      }
      if ('titleRevealDelay' in cfg && isValidTitleRevealDelay(cfg.titleRevealDelay)) {
        roundConfig = { titleRevealDelay: cfg.titleRevealDelay }
      }
      if ('audioPreset' in cfg && isValidAudioPreset(cfg.audioPreset)) {
        audioPreset = cfg.audioPreset
      }
      if ('allowCasualMode' in cfg && typeof cfg.allowCasualMode === 'boolean') {
        allowCasualMode = cfg.allowCasualMode
      }
    } else if (data.type === 'player:casual-mode-changed') {
      const s = new Set(casualModePlayers)
      if (data.enabled) s.add(data.name as string)
      else s.delete(data.name as string)
      casualModePlayers = s
    } else if (data.type === 'square:auto-marked') {
      const indices = (data.tileIndices as number[] | undefined) ?? []
      if (indices.length === 0) return
      tiles = applyAutoMarks(tiles, indices)
      onTileMark?.(tiles)
      if (data.catchUp === true) {
        catchUpToastCount = indices.length
        catchUpToastId = (catchUpToastId ?? 0) + 1
      }
    } else if (data.type === 'stats:updated') {
      winsByName = { ...((data.winsByName as Record<string, number> | undefined) ?? {}) }
      lastRoundWinner = (data.lastRoundWinner as string | null | undefined) ?? null
      hasStats = true
    } else if (data.type === 'song:start') {
      const isResume = pausedAt > 0 && data.songIndex === songIndex
      currentRevealed = (data.currentSongRevealed as boolean | undefined) ?? false
      if (roundConfig && !currentRevealed) {
        tiles = applyMask(tiles, data.trackId as string, roundConfig.titleRevealDelay, data.songIndex as number)
      }
      songIndex = data.songIndex as number
      songHistory = [
        {
          trackId: data.trackId as string,
          title: data.title as string,
          artist: data.artist as string,
          albumArtUrl: data.albumArtUrl as string,
          songIndex: data.songIndex as number,
        },
        ...songHistory.filter(e => e.songIndex !== data.songIndex),
      ]
      playbackStartedAt = isResume ? Date.now() - (pausedAt - playbackStartedAt) : Date.now()
      pausedAt = 0
      effectiveDurationMs = (data.effectiveDurationMs as number | undefined) ?? 0
    } else if (data.type === 'song:tempo') {
      songTempo = { trackId: data.trackId as string, bpm: data.bpm as number }
    } else if (data.type === 'song:pause') {
      pausedAt = Date.now()
    } else if (data.type === 'songs:exhausted') {
      pausedAt = 0
      playbackStartedAt = 0
    } else if (data.type === 'song:reveal') {
      currentRevealed = true
      tiles = startReveal(tiles, data.trackId as string)
      clearTimeout(revealTimer)
      revealTimer = setTimeout(() => {
        tiles = finishReveal(tiles, data.trackId as string)
      }, 300)
    } else if (data.type === 'round:win') {
      abandonClaim()
      tiles = applyWinPath(tiles, data.winningTileIds as string[])
      isClaiming = false
      winData = {
        winnerName: data.winnerName as string,
        winningTileIds: data.winningTileIds as string[],
        songHistory: data.songHistory as HistoryEntry[],
        winnerCard: (data.winnerCard as Tile[] | undefined) ?? [],
      }
    } else if (data.type === 'player:joined' || data.type === 'player:left') {
      players = applyPlayerEvent(players, {
        type: data.type as 'player:joined' | 'player:left',
        name: data.name as string,
      })
    } else if (data.type === 'player:renamed') {
      const oldName = data.oldName as string
      const newName = data.newName as string
      players = [...new Set(players.map(p => p === oldName ? newName : p))]
      if (winData?.winnerName === oldName) winData = { ...winData, winnerName: newName }
      if (winsByName[oldName] !== undefined) {
        const wins = winsByName[oldName]
        const next = { ...winsByName }
        delete next[oldName]
        next[newName] = wins
        winsByName = next
      }
      if (lastRoundWinner === oldName) lastRoundWinner = newName
      if (casualModePlayers.has(oldName)) {
        const next = new Set(casualModePlayers)
        next.delete(oldName)
        next.add(newName)
        casualModePlayers = next
      }
    }
    // songs:exhausted playback reset is handled above; its UI transition is handled by the caller.
    // All other page-specific messages are handled by the caller.
  }

  /**
   * Reset game state when a round ends (for guest: tiles cleared → waiting room shown).
   * Does not clear winData — the win overlay stays visible until dismissed or next round:start.
   */
  function resetRound() {
    abandonClaim()
    clearTimeout(nopeTimer)
    nopeIndex = null
    tiles = []
    roundConfig = null
  }

  function cleanup() {
    abandonClaim()
    clearTimeout(revealTimer)
    clearTimeout(nopeTimer)
  }

  return {
    get tiles() { return tiles },
    get clipDuration() { return clipDuration },
    set clipDuration(v: ClipDuration) { clipDuration = v },
    get startOffset() { return startOffset },
    set startOffset(v: StartOffset) { startOffset = v },
    get titleRevealDelay() { return roundConfig?.titleRevealDelay ?? null },
    set titleRevealDelay(v: TitleRevealDelay) { roundConfig = { titleRevealDelay: v } },
    get audioPreset() { return audioPreset },
    set audioPreset(v: AudioPreset) { audioPreset = v },
    /** What this round is drawn from; the name is null when the server never learned it. */
    get playlist() { return playlist },
    get suggestions() { return suggestions },
    get winData() { return winData },
    set winData(v: WinData | null) { winData = v },
    get isClaiming() { return isClaiming },
    get hasBingo() { return hasBingo },
    get songHistory() { return songHistory },
    get currentRevealed() { return currentRevealed },
    get playedTrackIds() { return playedTrackIds },
    get nopeIndex() { return nopeIndex },
    get showHistory() { return showHistory },
    set showHistory(v: boolean) { showHistory = v },
    get showPlayers() { return showPlayers },
    set showPlayers(v: boolean) { showPlayers = v },
    get songIndex() { return songIndex },
    get players() { return players },
    set players(v: string[]) { players = v },
    get playerCount() { return playerCount },
    get winsByName() { return winsByName },
    set winsByName(v: Record<string, number>) {
      winsByName = v
      if (Object.keys(v).length > 0) hasStats = true
    },
    get lastRoundWinner() { return lastRoundWinner },
    set lastRoundWinner(v: string | null) {
      lastRoundWinner = v
      if (v !== null) hasStats = true
    },
    get showStats() { return showStats },
    get allowCasualMode() { return allowCasualMode },
    set allowCasualMode(v: boolean) { allowCasualMode = v },
    get casualModePlayers() { return casualModePlayers },
    set casualModePlayers(v: Set<string>) { casualModePlayers = v },
    get catchUpToastCount() { return catchUpToastCount },
    get catchUpToastId() { return catchUpToastId },
    get playbackStartedAt() { return playbackStartedAt },
    get effectiveDurationMs() { return effectiveDurationMs },
    get pausedAt() { return pausedAt },
    /** The current song's tempo, or null when unknown. */
    get songBpm() { return songTempo && songTempo.trackId === songHistory[0]?.trackId ? songTempo.bpm : null },
    get isSongPlaying() { return playbackStartedAt > 0 && pausedAt === 0 },
    clearCatchUpToast() { catchUpToastCount = null },
    handleTileClick,
    handleBingoClick,
    processWsMessage,
    resetRound,
    cleanup,
  }
}
