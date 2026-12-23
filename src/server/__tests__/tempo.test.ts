import { describe, it, expect, vi, afterEach } from 'vitest'
import { bareTitle, lookupTempo } from '../music/tempo.ts'

afterEach(() => vi.unstubAllGlobals())

function stubDeezer(search: unknown, tracks: Record<string, unknown> = {}) {
  const spy = vi.fn(async (url: string) => {
    const id = url.match(/\/track\/(\d+)/)?.[1]
    return new Response(JSON.stringify(id ? tracks[id] : search))
  })
  vi.stubGlobal('fetch', spy)
  return spy
}

describe('bareTitle', () => {
  it('drops remaster and guest notes but never the whole title', () => {
    expect(bareTitle('Dreams - 2004 Remaster')).toBe('Dreams')
    expect(bareTitle('Uptown Funk (feat. Bruno Mars)')).toBe('Uptown Funk')
    expect(bareTitle('(Untitled)')).toBe('(Untitled)')
  })
})

describe('lookupTempo', () => {
  it('skips covers, live takes and entries without a tempo, then remembers the answer', async () => {
    const spy = stubDeezer(
      { data: [
        { id: 1, title: 'Jolene', artist: { name: 'Karaoke Kings' } },
        { id: 2, title: 'Jolene (Live)', artist: { name: 'Dolly Parton' } },
        { id: 3, title: 'Jolene', artist: { name: 'Dolly Parton' } },
        { id: 4, title: 'Jolene (2016 Remaster)', artist: { name: 'Dolly Parton' } },
      ] },
      { 3: { bpm: 0 }, 4: { bpm: 110 } },
    )
    const track = { id: 'jolene', title: 'Jolene', artist: 'Dolly Parton' }
    expect(await lookupTempo(track)).toBe(110)
    expect(spy).toHaveBeenCalledTimes(3)
    expect(await lookupTempo(track)).toBe(110)
    expect(spy).toHaveBeenCalledTimes(3)
  })

  it('answers null on a failure and tries again next time', async () => {
    const track = { id: 'flaky', title: 'Kiss', artist: 'Prince' }
    stubDeezer({ error: { message: 'Quota limit exceeded' } })
    expect(await lookupTempo(track)).toBeNull()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    expect(await lookupTempo(track)).toBeNull()
    stubDeezer({ data: [{ id: 5, title: 'Kiss', artist: { name: 'Prince' } }] }, { 5: { bpm: 111.7 } })
    expect(await lookupTempo(track)).toBe(111.7)
  })
})
