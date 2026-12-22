import { describe, it, expect } from 'vitest'
import { clipWindow } from '../game/clip.ts'
import type { ClipDuration, StartOffset } from '../ws.ts'
import type { Track } from '../music/spotify.ts'

const track = (seconds?: number) => ({ id: 't', title: '', artist: '', albumArtUrl: '', durationMs: seconds === undefined ? undefined : seconds * 1000 }) as Track
const CLIPS: ClipDuration[] = [20, 30, 45, 60, 'full']
const STARTS: StartOffset[] = [0, 15, 30, 60]
const LENGTHS = [15, 25, 45, 61, 75, 90, 105, 119, 120, 121, 180, 600]

const combos = CLIPS.flatMap((clip) => STARTS.flatMap((start) => LENGTHS.map((len) => ({ clip, start, len }))))

describe('clipWindow', () => {
  it.each(combos)('clip $clip, start $start, $len s song: fits inside the song', ({ clip, start, len }) => {
    const { startMs, durationMs } = clipWindow({ clipDuration: clip, startOffset: start }, track(len))
    const playable = (len - 1) * 1000
    expect(startMs).toBeGreaterThanOrEqual(0)
    expect(startMs + durationMs).toBeLessThanOrEqual(playable)
    if (clip === 'full') {
      expect({ startMs, durationMs }).toEqual({ startMs: 0, durationMs: playable })
      return
    }
    // The clip keeps its full length whenever the song is long enough, and only
    // moves off the chosen start when it has to.
    expect(durationMs).toBe(Math.min(clip * 1000, playable))
    if ((start + clip) * 1000 <= playable) expect(startMs).toBe(start * 1000)
    else expect(startMs + durationMs).toBe(playable)
  })

  it.each([
    // clip, start, song → start, duration (ms)
    [60, 60, 121, 60_000, 60_000], // just fits
    [60, 60, 120, 59_000, 60_000], // overruns by the tail
    [60, 60, 90, 29_000, 60_000],
    [60, 60, 45, 0, 44_000], // song shorter than the clip
    [60, 0, 90, 0, 60_000],
    [20, 60, 75, 54_000, 20_000],
  ] as const)('clip %d, start %d, %d s song → starts at %d for %d', (clip, start, len, startMs, durationMs) => {
    expect(clipWindow({ clipDuration: clip, startOffset: start }, track(len))).toEqual({ startMs, durationMs })
  })

  it('assumes three minutes when the track length is unknown', () => {
    expect(clipWindow({ clipDuration: 'full', startOffset: 60 }, track())).toEqual({ startMs: 0, durationMs: 179_000 })
  })
})
