// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/svelte'
import { validateHostName, buildStartRoundPayload } from '../lib/roundConfig.ts'

// ── Helper tests ────────────────────────────────────────────────────────────

describe('validateHostName', () => {
  it('returns trimmed: null with no error when field not required (initialHostName set)', () => {
    const result = validateHostName('Anything', false)
    expect(result).toEqual({ trimmed: null, error: null })
  })

  it('returns no error when required and input is empty (empty = use server default)', () => {
    const result = validateHostName('', true)
    expect(result.trimmed).toBeNull()
    expect(result.error).toBeNull()
  })

  it('returns no error when required and input is whitespace only (treated as empty)', () => {
    const result = validateHostName('   ', true)
    expect(result.trimmed).toBeNull()
    expect(result.error).toBeNull()
  })

  it('errors when required and input trimmed length > 30', () => {
    const result = validateHostName('X'.repeat(31), true)
    expect(result.error).toBeTruthy()
  })

  it('accepts 1-char name', () => {
    const result = validateHostName('A', true)
    expect(result).toEqual({ trimmed: 'A', error: null })
  })

  it('accepts 30-char name', () => {
    const name = 'X'.repeat(30)
    const result = validateHostName(name, true)
    expect(result).toEqual({ trimmed: name, error: null })
  })

  it('trims surrounding whitespace', () => {
    const result = validateHostName('  Sarah  ', true)
    expect(result).toEqual({ trimmed: 'Sarah', error: null })
  })
})

describe('buildStartRoundPayload', () => {
  it('includes hostName when present (name field was visible on first round)', () => {
    const payload = buildStartRoundPayload('pl_abc', 30, 5, 'Sarah', 'minimal', false, 15)
    expect(payload).toEqual({
      playlistId: 'pl_abc',
      clipDuration: 30,
      startOffset: 15,
      titleRevealDelay: 5,
      hostName: 'Sarah',
      audioPreset: 'minimal',
      allowCasualMode: false,
    })
  })

  it('omits hostName key entirely when null (name field was hidden)', () => {
    const payload = buildStartRoundPayload('pl_abc', 'full', null, null, 'deadpan', true, 60)
    expect(payload).toEqual({
      playlistId: 'pl_abc',
      clipDuration: 'full',
      startOffset: 60,
      titleRevealDelay: null,
      audioPreset: 'deadpan',
      allowCasualMode: true,
    })
    expect('hostName' in payload).toBe(false)
  })
})

// ── DOM-render tests (AC #14c) ──────────────────────────────────────────────

// Mock the api module before importing the component under test.
vi.mock('../lib/api.ts', () => ({
  startRound: vi.fn().mockResolvedValue({ roundNumber: 1, playlistId: 'p', clipDuration: 30, titleRevealDelay: 5, audioPreset: 'minimal' }),
}))

// Stub /api/music/presets fetch so onMount doesn't swallow the component's setup.
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    json: async () => [{ name: '80s Pop', description: '', playlistId: 'pl_80s' }],
  }))
  // jsdom stubs for Svelte transitions added in Story 13-10.
  if (typeof Element !== 'undefined' && !Element.prototype.animate) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    Element.prototype.animate = function (): any {
      return { cancel() {}, finish() {}, play() {}, pause() {}, addEventListener() {}, removeEventListener() {}, finished: Promise.resolve() }
    }
  }
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('RoundConfigOverlay (DOM)', () => {
  it('(i) renders the name field when initialHostName is null, hides it when set', async () => {
    const { default: RoundConfigOverlay } = await import('../components/RoundConfigOverlay.svelte')

    const { getByLabelText, queryByLabelText, rerender } = render(RoundConfigOverlay, {
      code: 'ABCD',
      initialHostName: null,
      onClose: vi.fn(),
      onStarted: vi.fn(),
    })
    expect(getByLabelText('Your name')).toBeTruthy()

    cleanup()
    const { queryByLabelText: queryAfter } = render(RoundConfigOverlay, {
      code: 'ABCD',
      initialHostName: 'Sarah',
      onClose: vi.fn(),
      onStarted: vi.fn(),
    })
    expect(queryAfter('Your name')).toBeNull()

    // Silence unused-var lints
    void queryByLabelText
    void rerender
  })

  it('(ii) Start Round proceeds with empty name field (server will default to "Host")', async () => {
    const { default: RoundConfigOverlay } = await import('../components/RoundConfigOverlay.svelte')
    const api = await import('../lib/api.ts')
    const startRoundMock = vi.mocked(api.startRound)
    startRoundMock.mockResolvedValue({ roundNumber: 1, playlistId: 'p', clipDuration: 30, titleRevealDelay: 5, audioPreset: 'minimal' as const })

    const { getByRole, findByText } = render(RoundConfigOverlay, {
      code: 'ABCD',
      initialHostName: null,
      onClose: vi.fn(),
      onStarted: vi.fn(),
    })

    // Select a source so the only variable is the empty name field
    const presetBtn = await findByText('80s Pop')
    await fireEvent.click(presetBtn)
    await fireEvent.click(getByRole('button', { name: /Start Round/i }))

    // No blocking error — startRound called (empty name omitted from payload, server defaults)
    expect(startRoundMock).toHaveBeenCalled()
  })

  it('(iii) submits hostName in payload when visible, omits when hidden', async () => {
    const { default: RoundConfigOverlay } = await import('../components/RoundConfigOverlay.svelte')
    const api = await import('../lib/api.ts')
    const startRoundMock = vi.mocked(api.startRound)

    // Visible name field — should include hostName in payload.
    const onStarted1 = vi.fn()
    const { getByLabelText, findByText, getByRole } = render(RoundConfigOverlay, {
      code: 'ABCD',
      initialHostName: null,
      onClose: vi.fn(),
      onStarted: onStarted1,
    })
    // Wait for presets to load so we can select one.
    const presetBtn = await findByText('80s Pop')
    const nameInput = getByLabelText('Your name') as HTMLInputElement
    await fireEvent.input(nameInput, { target: { value: 'Sarah' } })
    await fireEvent.click(presetBtn)
    await fireEvent.click(getByRole('button', { name: /Start Round/i }))

    expect(startRoundMock).toHaveBeenCalledTimes(1)
    const payload1 = startRoundMock.mock.calls[0][1]
    expect(payload1).toMatchObject({ playlistId: 'pl_80s', hostName: 'Sarah' })

    // Hidden name field — should omit hostName.
    cleanup()
    startRoundMock.mockClear()
    const onStarted2 = vi.fn()
    const r2 = render(RoundConfigOverlay, {
      code: 'ABCD',
      initialHostName: 'Sarah',
      onClose: vi.fn(),
      onStarted: onStarted2,
    })
    const presetBtn2 = await r2.findByText('80s Pop')
    await fireEvent.click(presetBtn2)
    await fireEvent.click(r2.getByRole('button', { name: /Start Round/i }))

    expect(startRoundMock).toHaveBeenCalledTimes(1)
    const payload2 = startRoundMock.mock.calls[0][1]
    expect('hostName' in payload2).toBe(false)
  })

  describe('preset sections', () => {
    const mixed = [
      { name: 'Karaoke', description: '', playlistId: 'pl_kar', section: 'Crowd-Pleasers' },
      { name: '80s Pop', description: '', playlistId: 'pl_80s', section: 'Decades' },
      { name: '70s Pop', description: '', playlistId: 'pl_70s', section: 'Decades' },
      { name: 'Christmas Hits', description: '', playlistId: 'pl_xmas', section: 'Christmas', season: 'christmas' },
    ]
    async function renderOn(date: Date) {
      vi.useFakeTimers({ now: date, toFake: ['Date'] })
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => mixed }))
      const { default: RoundConfigOverlay } = await import('../components/RoundConfigOverlay.svelte')
      const view = render(RoundConfigOverlay, { code: 'ABCD', initialHostName: 'Sarah', onClose: vi.fn(), onStarted: vi.fn() })
      await view.findByText('Christmas Hits')
      return [...view.container.querySelectorAll('.preset-section')].map((el) => [
        el.querySelector('h3')!.textContent!.trim(),
        ...[...el.querySelectorAll('.preset-name')].map((name) => name.textContent),
      ])
    }
    afterEach(() => { vi.useRealTimers() })

    it('leads with the Christmas presets in season, without repeating them below', async () => {
      expect(await renderOn(new Date(2026, 11, 22))).toEqual([
        ['Holiday Picks', 'Christmas Hits'],
        ['Crowd-Pleasers', 'Karaoke'],
        ['Decades', '80s Pop', '70s Pop'],
      ])
    })

    it('returns them to their usual place after December 27', async () => {
      expect(await renderOn(new Date(2026, 11, 28))).toEqual([
        ['Crowd-Pleasers', 'Karaoke'],
        ['Decades', '80s Pop', '70s Pop'],
        ['Christmas', 'Christmas Hits'],
      ])
    })
  })

  it('lists player suggestions first and starts one by name', async () => {
    const { default: RoundConfigOverlay } = await import('../components/RoundConfigOverlay.svelte')
    const api = await import('../lib/api.ts')
    const { container, findByText, getByRole } = render(RoundConfigOverlay, {
      code: 'ABCD', initialHostName: 'Sarah', onClose: vi.fn(), onStarted: vi.fn(),
      suggestions: [{ playerName: 'Jo', playlistId: 'pl_jo', name: 'Road Trip', description: '84 songs' }],
    })
    await findByText('80s Pop')
    expect([...container.querySelectorAll('h3')].map((h) => h.textContent!.trim()).slice(0, 2)).toEqual(['Suggested by players', 'Playlists'])
    await fireEvent.click(getByRole('button', { name: /Road Trip/ }))
    await fireEvent.click(getByRole('button', { name: /Start Round/i }))
    expect(vi.mocked(api.startRound).mock.calls[0][1]).toMatchObject({ playlistId: 'pl_jo', playlistName: 'Road Trip' })
  })

  it('(iv) URL paste auto-selects the playlist and shows synthetic result', async () => {
    const VALID_ID = '37i9dQZF1DXcBWIGoYBM5M'
    // Story 14-2 changed this endpoint to answer with playlist metadata rather
    // than the track array; the synthetic row renders from that.
    const meta = { name: 'Todays Top Hits', owner: 'Spotify', trackCount: 50 }
    vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string) => {
      if (url.includes('/api/music/tracks/')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => meta })
      }
      return Promise.resolve({ ok: true, json: async () => [] })
    }))

    const { default: RoundConfigOverlay } = await import('../components/RoundConfigOverlay.svelte')
    const { getByRole, findByText } = render(RoundConfigOverlay, {
      code: 'ABCD',
      initialHostName: 'Sarah',
      onClose: vi.fn(),
      onStarted: vi.fn(),
    })

    const input = getByRole('searchbox') as HTMLInputElement
    await fireEvent.input(input, { target: { value: `https://open.spotify.com/playlist/${VALID_ID}` } })

    // Wait for synthetic result to appear
    const result = await findByText(meta.name)
    expect(result).toBeTruthy()

    // Start Round should now be enabled (playlist pre-selected)
    const startBtn = getByRole('button', { name: /Start Round/i }) as HTMLButtonElement
    expect(startBtn.disabled).toBe(false)
  })

  it('(v) URL paste 404 shows the "is it public?" error message', async () => {
    const VALID_ID = '37i9dQZF1DXcBWIGoYBM5M'
    vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string) => {
      if (url.includes('/api/music/tracks/')) {
        return Promise.resolve({ ok: false, status: 404, json: async () => ({ message: 'not found' }) })
      }
      return Promise.resolve({ ok: true, json: async () => [] })
    }))

    const { default: RoundConfigOverlay } = await import('../components/RoundConfigOverlay.svelte')
    const { getByRole, findByText } = render(RoundConfigOverlay, {
      code: 'ABCD',
      initialHostName: 'Sarah',
      onClose: vi.fn(),
      onStarted: vi.fn(),
    })

    const input = getByRole('searchbox') as HTMLInputElement
    await fireEvent.input(input, { target: { value: `https://open.spotify.com/playlist/${VALID_ID}` } })

    const err = await findByText(/Is it set to Public in Spotify/)
    expect(err).toBeTruthy()
  })

  it('(vi) close button and Esc both call onClose without calling startRound', async () => {
    const { default: RoundConfigOverlay } = await import('../components/RoundConfigOverlay.svelte')
    const api = await import('../lib/api.ts')

    // Close button
    const onClose1 = vi.fn()
    const { getByLabelText } = render(RoundConfigOverlay, {
      code: 'ABCD',
      initialHostName: 'Sarah',
      onClose: onClose1,
      onStarted: vi.fn(),
    })
    await fireEvent.click(getByLabelText('Close'))
    expect(onClose1).toHaveBeenCalledTimes(1)
    expect(api.startRound).not.toHaveBeenCalled()

    // Esc key
    cleanup()
    const onClose2 = vi.fn()
    render(RoundConfigOverlay, {
      code: 'ABCD',
      initialHostName: 'Sarah',
      onClose: onClose2,
      onStarted: vi.fn(),
    })
    await fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose2).toHaveBeenCalledTimes(1)
    expect(api.startRound).not.toHaveBeenCalled()
  })

  it('sends the chosen start point', async () => {
    const { default: RoundConfigOverlay } = await import('../components/RoundConfigOverlay.svelte')
    const api = await import('../lib/api.ts')
    const { findByText, getByRole, getByText } = render(RoundConfigOverlay, {
      code: 'ABCD', initialHostName: 'Sarah', onClose: vi.fn(), onStarted: vi.fn(),
    })
    await fireEvent.click(await findByText('80s Pop'))
    await fireEvent.click(getByText('Beginning'))
    await fireEvent.click(getByRole('button', { name: /Start Round/i }))
    expect(vi.mocked(api.startRound).mock.calls[0][1]).toMatchObject({ startOffset: 0 })
  })

  describe('song mix', () => {
    async function pick(meta: object) {
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) => ({
        ok: true, status: 200,
        json: async () => url.includes('/api/music/tracks/') ? meta : [{ name: '80s Pop', description: '', playlistId: 'pl_80s' }],
      })))
      const { default: RoundConfigOverlay } = await import('../components/RoundConfigOverlay.svelte')
      const view = render(RoundConfigOverlay, { code: 'ABCD', initialHostName: 'Sarah', onClose: vi.fn(), onStarted: vi.fn() })
      await fireEvent.click(await view.findByText('80s Pop'))
      return view
    }
    async function startedPayload(view: Awaited<ReturnType<typeof pick>>) {
      const { startRound } = await import('../lib/api.ts')
      await fireEvent.click(view.getByRole('button', { name: /Start Round/i }))
      return vi.mocked(startRound).mock.calls.at(-1)![1]
    }

    it('preselects the suggestion for a long playlist and sends only a changed choice', async () => {
      const view = await pick({ name: 'Taylor', owner: 'x', trackCount: 243, suggestedMix: 'whole' })
      const whole = await view.findByRole('button', { name: 'Whole playlist' })
      expect(whole.getAttribute('aria-pressed')).toBe('true')
      expect('songMix' in await startedPayload(view)).toBe(false)

      await fireEvent.click(view.getByRole('button', { name: 'Top 100' }))
      expect(await startedPayload(view)).toMatchObject({ songMix: 'top' })
    })

    it('is not offered at 100 songs or fewer', async () => {
      const view = await pick({ name: 'Short', owner: 'x', trackCount: 100, suggestedMix: 'top' })
      await new Promise(r => setTimeout(r, 0))
      expect(view.queryByRole('group', { name: 'Song mix' })).toBeNull()
    })
  })

  it('shows the server message when a pasted playlist has too few songs', async () => {
    const message = 'This playlist needs at least 24 playable songs'
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) =>
      url.includes('/api/music/tracks/')
        ? Response.json({ message }, { status: 422 })
        : Response.json([]),
    ))
    const { default: RoundConfigOverlay } = await import('../components/RoundConfigOverlay.svelte')
    const { getByRole, findByText } = render(RoundConfigOverlay, {
      code: 'ABCD', initialHostName: 'Sarah', onClose: vi.fn(), onStarted: vi.fn(),
    })

    await fireEvent.input(getByRole('searchbox'), { target: { value: '37i9dQZF1DXcBWIGoYBM5M' } })

    expect(await findByText(message)).toBeTruthy()
  })

  describe('a rejected start', () => {
    async function startWith(status: number, body: object) {
      vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string) =>
        url.includes('/round')
          ? Response.json(body, { status })
          : Response.json([{ name: '80s Pop', description: '', playlistId: 'pl_80s' }]),
      ))
      // The real startRound, so the response's code has to survive the trip.
      const actual = await vi.importActual<typeof import('../lib/api.ts')>('../lib/api.ts')
      const api = await import('../lib/api.ts')
      vi.mocked(api.startRound).mockImplementationOnce(actual.startRound)
      const { default: RoundConfigOverlay } = await import('../components/RoundConfigOverlay.svelte')
      const onHostNameMaybeSaved = vi.fn()
      const view = render(RoundConfigOverlay, {
        code: 'ABCD', initialHostName: null, onClose: vi.fn(), onStarted: vi.fn(), onHostNameMaybeSaved,
      })
      await fireEvent.input(view.getByLabelText('Your name'), { target: { value: 'Sarah' } })
      await fireEvent.click(await view.findByText('80s Pop'))
      await fireEvent.click(view.getByRole('button', { name: /Start Round/i }))
      return { view, onHostNameMaybeSaved }
    }

    it('puts a taken name at the name field and does not treat it as saved', async () => {
      const message = 'A guest is already using that name'
      const { view, onHostNameMaybeSaved } = await startWith(409, { code: 'name_taken', message })

      const error = await view.findByText(message)
      expect(error.closest('section')?.contains(view.getByLabelText('Your name'))).toBe(true)
      expect(view.getAllByText(message)).toHaveLength(1)
      expect(onHostNameMaybeSaved).not.toHaveBeenCalled()
    })

    it('still reports the name as saved for other failures', async () => {
      const { view, onHostNameMaybeSaved } = await startWith(409, { message: 'A round is already starting' })

      await view.findByText('A round is already starting')
      expect(onHostNameMaybeSaved).toHaveBeenCalledWith('Sarah')
    })
  })
})
