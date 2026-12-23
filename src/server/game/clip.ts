import type { Track } from '../music/spotify.ts'
import type { RoundConfig, StartOffset } from '../ws.ts'

export const DEFAULT_START_OFFSET: StartOffset = 30 // seconds
export const LEGACY_START_OFFSET: StartOffset = 60 // the fixed value before it was a setting
const TRACK_TAIL_MS = 1_000 // end this far before the track does, to pre-empt Spotify autoplay
const DEFAULT_TRACK_DURATION_MS = 180_000 // rehydrated pre-13-9 playlists predate Track.durationMs

export interface ClipWindow {
  startMs: number // position in the track
  durationMs: number
}

// Where to stop a track that is playing out in full.
export function playableMs(track: Track): number {
  const trackMs = typeof track.durationMs === 'number' ? track.durationMs : DEFAULT_TRACK_DURATION_MS
  return Math.max(1_000, trackMs - TRACK_TAIL_MS)
}

// The stretch of a track to play. Full mode ignores the start offset. A clip that
// would run past the end of the track starts earlier instead, and is only cut
// short when the whole track is shorter than the clip.
export function clipWindow(config: Pick<RoundConfig, 'clipDuration' | 'startOffset'>, track: Track): ClipWindow {
  const wholeMs = playableMs(track)
  if (config.clipDuration === 'full') return { startMs: 0, durationMs: wholeMs }

  const durationMs = Math.min(config.clipDuration * 1000, wholeMs)
  return { startMs: Math.min(config.startOffset * 1000, wholeMs - durationMs), durationMs }
}
