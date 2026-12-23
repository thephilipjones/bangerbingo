// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent, waitFor } from '@testing-library/svelte'

vi.mock('../lib/api.ts', () => ({
  patchRoundConfig: vi.fn(),
}))

vi.mock('../lib/hostPrefs.ts', () => ({
  writeHostPrefs: vi.fn(),
}))

beforeEach(() => {
  // Provide a noop localStorage so nothing weird happens under jsdom.
  const store: Record<string, string> = {}
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = v },
    removeItem: (k: string) => { delete store[k] },
    clear: () => { for (const k of Object.keys(store)) delete store[k] },
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('AdvancedSettings — live mode', () => {
  it('pre-round mode: pill click calls onChange without hitting patchRoundConfig', async () => {
    const { default: AdvancedSettings } = await import('../components/AdvancedSettings.svelte')
    const api = await import('../lib/api.ts')
    const onClip = vi.fn()

    const { getByRole } = render(AdvancedSettings, {
      mode: 'pre-round',
      clipDuration: 30,
      startOffset: 60,
      titleRevealDelay: 5,
      audioPreset: 'minimal',
      allowCasualMode: false,
      onClipDurationChange: onClip,
    })

    await fireEvent.click(getByRole('button', { name: '45s' }))
    expect(onClip).toHaveBeenCalledWith(45)
    expect(api.patchRoundConfig).not.toHaveBeenCalled()
  })

  it('live mode: pill click applies optimistically, PATCHes, shows Saved on success, persists prefs', async () => {
    const { default: AdvancedSettings } = await import('../components/AdvancedSettings.svelte')
    const api = await import('../lib/api.ts')
    const hostPrefs = await import('../lib/hostPrefs.ts')

    const patchMock = vi.mocked(api.patchRoundConfig)
    patchMock.mockResolvedValue({ ok: true } as Response)

    const onClip = vi.fn()
    const { getByRole, findByText } = render(AdvancedSettings, {
      mode: 'live',
      code: 'ABCD',
      clipDuration: 30,
      startOffset: 60,
      titleRevealDelay: 5,
      audioPreset: 'minimal',
      allowCasualMode: false,
      onClipDurationChange: onClip,
    })

    await fireEvent.click(getByRole('button', { name: '45s' }))

    // Optimistic callback fires before network settles
    expect(onClip).toHaveBeenCalledWith(45)
    expect(patchMock).toHaveBeenCalledWith('ABCD', { clipDuration: 45 })

    // Saved pill appears
    await findByText(/Saved/)
    expect(hostPrefs.writeHostPrefs).toHaveBeenCalledWith({ clipDuration: 45 })
  })

  it('live mode: failure reverts optimistic update and shows error pill', async () => {
    const { default: AdvancedSettings } = await import('../components/AdvancedSettings.svelte')
    const api = await import('../lib/api.ts')
    const hostPrefs = await import('../lib/hostPrefs.ts')

    const patchMock = vi.mocked(api.patchRoundConfig)
    patchMock.mockResolvedValue({ ok: false, status: 500 } as Response)

    const onPreset = vi.fn()
    const { getByRole, findByRole } = render(AdvancedSettings, {
      mode: 'live',
      code: 'ABCD',
      clipDuration: 30,
      startOffset: 60,
      titleRevealDelay: 5,
      audioPreset: 'minimal',
      allowCasualMode: false,
      onAudioPresetChange: onPreset,
    })

    await fireEvent.click(getByRole('button', { name: 'Hype' }))

    // Optimistic apply, then revert on failure
    await waitFor(() => {
      expect(onPreset).toHaveBeenCalledTimes(2)
    })
    expect(onPreset.mock.calls[0][0]).toBe('hype')
    expect(onPreset.mock.calls[1][0]).toBe('minimal')

    await findByRole('alert')
    expect(hostPrefs.writeHostPrefs).not.toHaveBeenCalled()
  })

  it('live mode: casual-mode toggle sends allowCasualMode partial', async () => {
    const { default: AdvancedSettings } = await import('../components/AdvancedSettings.svelte')
    const api = await import('../lib/api.ts')
    const patchMock = vi.mocked(api.patchRoundConfig)
    patchMock.mockResolvedValue({ ok: true } as Response)

    const onCasual = vi.fn()
    const { getByRole } = render(AdvancedSettings, {
      mode: 'live',
      code: 'ABCD',
      clipDuration: 30,
      startOffset: 60,
      titleRevealDelay: 5,
      audioPreset: 'minimal',
      allowCasualMode: false,
      onAllowCasualModeChange: onCasual,
    })

    await fireEvent.click(getByRole('button', { name: 'Allow' }))
    expect(onCasual).toHaveBeenCalledWith(true)
    expect(patchMock).toHaveBeenCalledWith('ABCD', { allowCasualMode: true })
  })

  it('live mode: no-op click (same value) does not hit network', async () => {
    const { default: AdvancedSettings } = await import('../components/AdvancedSettings.svelte')
    const api = await import('../lib/api.ts')
    const patchMock = vi.mocked(api.patchRoundConfig)

    const { getByRole } = render(AdvancedSettings, {
      mode: 'live',
      code: 'ABCD',
      clipDuration: 30,
      startOffset: 60,
      titleRevealDelay: 5,
      audioPreset: 'minimal',
      allowCasualMode: false,
      onClipDurationChange: vi.fn(),
    })

    await fireEvent.click(getByRole('button', { name: '30s' }))
    expect(patchMock).not.toHaveBeenCalled()
  })

  it('live mode: start point pill PATCHes and says it applies to the next song', async () => {
    const { default: AdvancedSettings } = await import('../components/AdvancedSettings.svelte')
    const api = await import('../lib/api.ts')
    const hostPrefs = await import('../lib/hostPrefs.ts')
    vi.mocked(api.patchRoundConfig).mockResolvedValue({ ok: true } as Response)
    const onStart = vi.fn()
    const { getByRole, findByRole } = render(AdvancedSettings, {
      mode: 'live', code: 'ABCD', clipDuration: 30, startOffset: 60, titleRevealDelay: 5,
      audioPreset: 'minimal', allowCasualMode: false, onStartOffsetChange: onStart,
    })

    expect(getByRole('button', { name: '60s in' }).getAttribute('aria-pressed')).toBe('true')
    await fireEvent.click(getByRole('button', { name: 'Beginning' }))
    expect(onStart).toHaveBeenCalledWith(0)
    expect(api.patchRoundConfig).toHaveBeenCalledWith('ABCD', { startOffset: 0 })
    expect((await findByRole('status')).textContent).toBe('Saved — applies to next song')
    expect(hostPrefs.writeHostPrefs).toHaveBeenCalledWith({ startOffset: 0 })
  })

  it('locks the start point to the beginning for full songs, and restores it for clips', async () => {
    const { default: AdvancedSettings } = await import('../components/AdvancedSettings.svelte')
    const props = { mode: 'pre-round' as const, startOffset: 30 as const, titleRevealDelay: 5 as const, audioPreset: 'minimal' as const, allowCasualMode: false }
    const { getByRole, rerender } = render(AdvancedSettings, { ...props, clipDuration: 'full' })

    const pill = (name: string) => getByRole('button', { name }) as HTMLButtonElement
    expect(['Beginning', '15s in', '30s in', '60s in'].every((n) => pill(n).disabled)).toBe(true)
    expect(pill('Beginning').getAttribute('aria-pressed')).toBe('true')
    expect(pill('30s in').getAttribute('aria-pressed')).toBe('false')

    await rerender({ ...props, clipDuration: 30 })
    expect(pill('30s in').disabled).toBe(false)
    expect(pill('30s in').getAttribute('aria-pressed')).toBe('true')
  })

  it('disables the start point on a mobile player and says why', async () => {
    const { default: AdvancedSettings } = await import('../components/AdvancedSettings.svelte')
    const { getByRole, getByText } = render(AdvancedSettings, {
      mode: 'live', code: 'ABCD', clipDuration: 30, startOffset: 60, mobilePlayer: true,
      titleRevealDelay: 5, audioPreset: 'minimal', allowCasualMode: false,
    })
    expect(getByText('Not available on mobile')).toBeTruthy()
    expect((getByRole('button', { name: '60s in' }) as HTMLButtonElement).disabled).toBe(true)
    expect(getByRole('button', { name: 'Beginning' }).getAttribute('aria-pressed')).toBe('true')
    expect((getByRole('button', { name: '45s' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('shows the expected game length and updates it with the song length', async () => {
    const { default: AdvancedSettings } = await import('../components/AdvancedSettings.svelte')
    const props = { mode: 'pre-round' as const, playerCount: 4, startOffset: 30 as const, titleRevealDelay: 5 as const, audioPreset: 'minimal' as const, allowCasualMode: false }
    const { getByRole, rerender } = render(AdvancedSettings, { ...props, clipDuration: 30 })
    const heading = () => getByRole('heading', { name: /Song Length/ }).textContent
    expect(heading()).toBe('Song Length - about 10-minute games')
    await rerender({ ...props, clipDuration: 45 })
    expect(heading()).toBe('Song Length - about 15-minute games')
  })
})

describe('AdvancedSettings — after a win', () => {
  it('says the change applies to the next round', async () => {
    const { default: AdvancedSettings } = await import('../components/AdvancedSettings.svelte')
    const api = await import('../lib/api.ts')
    vi.mocked(api.patchRoundConfig).mockResolvedValue({ ok: true } as Response)
    const { getByRole, findByText } = render(AdvancedSettings, {
      mode: 'live', code: 'ABCD', roundOver: true, clipDuration: 30, startOffset: 60,
      titleRevealDelay: 5, audioPreset: 'minimal', allowCasualMode: false,
    })
    await fireEvent.click(getByRole('button', { name: '45s' }))
    expect(await findByText('Saved — applies to next round')).toBeTruthy()
  })
})
