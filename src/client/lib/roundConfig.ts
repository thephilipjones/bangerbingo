// Pure helpers extracted from RoundConfigOverlay so the validation + payload-building
// logic can be unit-tested without a DOM. The overlay component imports and uses these.

import type { StartRoundPayload, AudioPreset, SongMix, StartOffset } from './api.ts'

export interface HostNameValidation {
  trimmed: string | null
  error: string | null
}

/** Validates the host name input. Returns `trimmed: null` when the field is not required or left blank. */
export function validateHostName(input: string, required: boolean): HostNameValidation {
  if (!required) return { trimmed: null, error: null }
  const trimmed = input.trim()
  if (trimmed.length === 0) return { trimmed: null, error: null }
  if (trimmed.length > 30) {
    return { trimmed: null, error: 'Name must be 30 characters or fewer' }
  }
  return { trimmed, error: null }
}

export function buildStartRoundPayload(
  playlistId: string,
  clipDuration: number | 'full',
  titleRevealDelay: number | null,
  hostName: string | null,
  audioPreset: AudioPreset,
  allowCasualMode: boolean,
  startOffset: StartOffset,
  songMix: SongMix | null = null,
  playlistName: string | null = null,
): StartRoundPayload {
  return {
    playlistId,
    ...(playlistName ? { playlistName } : {}),
    clipDuration,
    startOffset,
    titleRevealDelay,
    audioPreset,
    allowCasualMode,
    ...(hostName ? { hostName } : {}),
    ...(songMix ? { songMix } : {}),
  }
}

const FULL_SONG_SECONDS = 210
const TYPICAL_PLAYERS = 4

/** Median songs until the first bingo. A fit to the simulation in songMix.test.ts. */
export function expectedSongs(players: number): number {
  return Math.max(10, 25 - 2.5 * Math.log2(players))
}

/** Rough game length. A host still alone is assumed to be waiting for a small group. */
export function estimateGameMinutes(clipDuration: number | 'full', playerCount: number): number {
  const songs = expectedSongs(playerCount > 1 ? playerCount : TYPICAL_PLAYERS)
  const minutes = songs * (clipDuration === 'full' ? FULL_SONG_SECONDS : clipDuration) / 60
  return minutes < 30 ? Math.round(minutes) : Math.round(minutes / 5) * 5
}
