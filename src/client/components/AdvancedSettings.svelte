<script lang="ts">
  import { onDestroy } from 'svelte'
  import type { AudioPreset, StartOffset } from '../lib/api.ts'
  import { patchRoundConfig } from '../lib/api.ts'
  import { writeHostPrefs } from '../lib/hostPrefs.ts'
  import { estimateGameMinutes } from '../lib/roundConfig.ts'
  import InfoTooltip from './InfoTooltip.svelte'
  import type { TitleRevealDelay } from '../lib/bingo.ts'

  type ClipDuration = number | 'full'

  type Mode = 'pre-round' | 'live'
  type RowKey = 'clipDuration' | 'startOffset' | 'titleRevealDelay' | 'audioPreset' | 'allowCasualMode'

  let {
    mode,
    code,
    playerCount = 1,
    clipDuration,
    startOffset,
    mobilePlayer = false,
    titleRevealDelay,
    audioPreset,
    allowCasualMode,
    onClipDurationChange,
    onStartOffsetChange,
    onTitleRevealDelayChange,
    onAudioPresetChange,
    onAllowCasualModeChange,
    activeDeviceName = null,
    onOpenDevicePicker = undefined,
    deviceSwitchResult = null,
  }: {
    mode: Mode
    code?: string
    playerCount?: number
    clipDuration: ClipDuration
    startOffset: StartOffset
    mobilePlayer?: boolean
    titleRevealDelay: TitleRevealDelay
    audioPreset: AudioPreset
    allowCasualMode: boolean
    onClipDurationChange?: (v: ClipDuration) => void
    onStartOffsetChange?: (v: StartOffset) => void
    onTitleRevealDelayChange?: (v: TitleRevealDelay) => void
    onAudioPresetChange?: (v: AudioPreset) => void
    onAllowCasualModeChange?: (v: boolean) => void
    activeDeviceName?: string | null
    onOpenDevicePicker?: () => void
    deviceSwitchResult?: 'saved' | 'error' | null
  } = $props()

  const deviceSaved = $derived(deviceSwitchResult === 'saved')
  const deviceError = $derived(deviceSwitchResult === 'error')

  const CLIP_OPTIONS: { value: ClipDuration; label: string }[] = [
    { value: 20, label: '20s' },
    { value: 30, label: '30s' },
    { value: 45, label: '45s' },
    { value: 60, label: '60s' },
    { value: 'full', label: 'Full' },
  ]

  const START_OPTIONS: { value: StartOffset; label: string }[] = [
    { value: 0, label: 'Beginning' },
    { value: 15, label: '15s in' },
    { value: 30, label: '30s in' },
    { value: 60, label: '60s in' },
  ]
  // Full songs, and Spotify's phone app, always play from the beginning. The saved
  // choice comes back with a timed clip on another device.
  const startLocked = $derived(clipDuration === 'full' || mobilePlayer)
  const shownStart = $derived(startLocked ? 0 : startOffset)

  const REVEAL_OPTIONS: { value: TitleRevealDelay; label: string }[] = [
    { value: 0, label: 'Now' },
    { value: 5, label: '5s' },
    { value: 10, label: '10s' },
    { value: 15, label: '15s' },
    { value: null, label: 'Never' },
  ]

  const PRESET_OPTIONS: { value: AudioPreset; label: string }[] = [
    { value: 'hype', label: 'Hype' },
    { value: 'deadpan', label: 'Deadpan' },
    { value: 'minimal', label: 'Minimal' },
  ]

  const TOOLTIPS: Record<RowKey, string> = {
    clipDuration: 'How long each song plays before moving on. The game time is an estimate for the number of players here.',
    startOffset: 'How far into the song each clip starts. Short songs start earlier so the whole clip fits. Full songs always play from the beginning.',
    titleRevealDelay: 'How long until the song title and artist are revealed.',
    audioPreset: 'Celebration style when someone wins — Hype (loud), Deadpan (dry), Minimal (subtle).',
    allowCasualMode: 'Allow players to opt into autopilot where squares are marked for them at the end of a song.',
  }

  const SAVED_COPY: Record<RowKey, string> = {
    clipDuration: 'Saved — applies to next song',
    startOffset: 'Saved — applies to next song',
    titleRevealDelay: 'Saved — applies to next song',
    audioPreset: 'Saved — applies to next song',
    allowCasualMode: 'Saved',
  }

  // Per-row save + error pill state (live mode only).
  let savedFlags = $state<Record<RowKey, boolean>>({
    clipDuration: false,
    startOffset: false,
    titleRevealDelay: false,
    audioPreset: false,
    allowCasualMode: false,
  })
  let errorMsgs = $state<Record<RowKey, string | null>>({
    clipDuration: null,
    startOffset: null,
    titleRevealDelay: null,
    audioPreset: null,
    allowCasualMode: null,
  })
  // Per-row sequence counter — latest click wins; earlier responses ignored.
  const seqByRow: Record<RowKey, number> = {
    clipDuration: 0,
    startOffset: 0,
    titleRevealDelay: 0,
    audioPreset: 0,
    allowCasualMode: 0,
  }
  const savedTimers: Record<RowKey, ReturnType<typeof setTimeout> | undefined> = {
    clipDuration: undefined,
    startOffset: undefined,
    titleRevealDelay: undefined,
    audioPreset: undefined,
    allowCasualMode: undefined,
  }
  const errorTimers: Record<RowKey, ReturnType<typeof setTimeout> | undefined> = {
    clipDuration: undefined,
    startOffset: undefined,
    titleRevealDelay: undefined,
    audioPreset: undefined,
    allowCasualMode: undefined,
  }

  onDestroy(() => {
    for (const row of Object.keys(savedTimers) as RowKey[]) {
      clearTimeout(savedTimers[row])
      clearTimeout(errorTimers[row])
    }
  })

  function markSaved(row: RowKey) {
    savedFlags = { ...savedFlags, [row]: true }
    errorMsgs = { ...errorMsgs, [row]: null }
    clearTimeout(savedTimers[row])
    savedTimers[row] = setTimeout(() => {
      savedFlags = { ...savedFlags, [row]: false }
    }, 1500)
  }

  function markError(row: RowKey) {
    errorMsgs = { ...errorMsgs, [row]: "Couldn't save — try again." }
    clearTimeout(errorTimers[row])
    errorTimers[row] = setTimeout(() => {
      errorMsgs = { ...errorMsgs, [row]: null }
    }, 3000)
  }

  async function applyLive<K extends RowKey>(
    row: K,
    newValue: ClipDuration | StartOffset | TitleRevealDelay | AudioPreset | boolean,
    previousValue: ClipDuration | StartOffset | TitleRevealDelay | AudioPreset | boolean,
    applyOptimistic: () => void,
    revert: () => void,
  ) {
    if (!code) return
    // Guard against no-op clicks.
    if (newValue === previousValue) return

    applyOptimistic()
    const mySeq = ++seqByRow[row]

    const partial: Record<string, unknown> = { [row]: newValue }

    try {
      const res = await patchRoundConfig(code, partial)
      if (mySeq !== seqByRow[row]) return // stale response — newer click superseded this one
      if (res.ok) {
        markSaved(row)
        writeHostPrefs({ [row]: newValue } as never)
      } else {
        revert()
        markError(row)
      }
    } catch {
      if (mySeq !== seqByRow[row]) return
      revert()
      markError(row)
    }
  }

  function selectClipDuration(v: ClipDuration) {
    const prev = clipDuration
    if (mode === 'pre-round') {
      onClipDurationChange?.(v)
      return
    }
    applyLive(
      'clipDuration', v, prev,
      () => onClipDurationChange?.(v),
      () => onClipDurationChange?.(prev),
    )
  }

  function selectStartOffset(v: StartOffset) {
    const prev = startOffset
    if (mode === 'pre-round') {
      onStartOffsetChange?.(v)
      return
    }
    applyLive(
      'startOffset', v, prev,
      () => onStartOffsetChange?.(v),
      () => onStartOffsetChange?.(prev),
    )
  }

  function selectTitleRevealDelay(v: TitleRevealDelay) {
    const prev = titleRevealDelay
    if (mode === 'pre-round') {
      onTitleRevealDelayChange?.(v)
      return
    }
    applyLive(
      'titleRevealDelay', v, prev,
      () => onTitleRevealDelayChange?.(v),
      () => onTitleRevealDelayChange?.(prev),
    )
  }

  function selectAudioPreset(v: AudioPreset) {
    const prev = audioPreset
    if (mode === 'pre-round') {
      onAudioPresetChange?.(v)
      return
    }
    applyLive(
      'audioPreset', v, prev,
      () => onAudioPresetChange?.(v),
      () => onAudioPresetChange?.(prev),
    )
  }

  function selectAllowCasualMode(v: boolean) {
    const prev = allowCasualMode
    if (mode === 'pre-round') {
      onAllowCasualModeChange?.(v)
      return
    }
    applyLive(
      'allowCasualMode', v, prev,
      () => onAllowCasualModeChange?.(v),
      () => onAllowCasualModeChange?.(prev),
    )
  }
</script>

<div class="advanced-settings">
  <section class="option-section">
    <div class="row-header">
      <h3 class="option-label">Song Length <span class="estimate">- about {estimateGameMinutes(clipDuration, playerCount)}-minute games</span></h3>
      <InfoTooltip label="Song Length" text={TOOLTIPS.clipDuration} />
      {#if mode === 'live'}
        {#if savedFlags.clipDuration}
          <p class="saved-pill" role="status">{SAVED_COPY.clipDuration}</p>
        {:else if errorMsgs.clipDuration}
          <p class="error-pill" role="alert">{errorMsgs.clipDuration}</p>
        {/if}
      {/if}
    </div>
    <div class="pill-group" role="group" aria-label="Song length">
      {#each CLIP_OPTIONS as opt (String(opt.value))}
        <button
          type="button"
          class="pill"
          class:selected={clipDuration === opt.value}
          onclick={() => selectClipDuration(opt.value)}
          aria-pressed={clipDuration === opt.value}
        >{opt.label}</button>
      {/each}
    </div>
  </section>

  <section class="option-section">
    <div class="row-header">
      <h3 class="option-label">Start Point</h3>
      <InfoTooltip label="Start Point" text={TOOLTIPS.startOffset} />
      {#if mobilePlayer}
        <p class="saved-pill">Not available on mobile</p>
      {:else if mode === 'live'}
        {#if savedFlags.startOffset}
          <p class="saved-pill" role="status">{SAVED_COPY.startOffset}</p>
        {:else if errorMsgs.startOffset}
          <p class="error-pill" role="alert">{errorMsgs.startOffset}</p>
        {/if}
      {/if}
    </div>
    <div class="pill-group" role="group" aria-label="Start point">
      {#each START_OPTIONS as opt (opt.value)}
        <button
          type="button"
          class="pill"
          class:selected={shownStart === opt.value}
          disabled={startLocked}
          onclick={() => selectStartOffset(opt.value)}
          aria-pressed={shownStart === opt.value}
        >{opt.label}</button>
      {/each}
    </div>
  </section>

  <section class="option-section">
    <div class="row-header">
      <h3 class="option-label">Title Reveal</h3>
      <InfoTooltip label="Title Reveal" text={TOOLTIPS.titleRevealDelay} />
      {#if mode === 'live'}
        {#if savedFlags.titleRevealDelay}
          <p class="saved-pill" role="status">{SAVED_COPY.titleRevealDelay}</p>
        {:else if errorMsgs.titleRevealDelay}
          <p class="error-pill" role="alert">{errorMsgs.titleRevealDelay}</p>
        {/if}
      {/if}
    </div>
    <div class="pill-group" role="group" aria-label="Title reveal timing">
      {#each REVEAL_OPTIONS as opt (String(opt.value))}
        <button
          type="button"
          class="pill"
          class:selected={titleRevealDelay === opt.value}
          onclick={() => selectTitleRevealDelay(opt.value)}
          aria-pressed={titleRevealDelay === opt.value}
        >{opt.label}</button>
      {/each}
    </div>
  </section>

  <section class="option-section">
    <div class="row-header">
      <h3 class="option-label">Win Reaction</h3>
      <InfoTooltip label="Win Reaction" text={TOOLTIPS.audioPreset} />
      {#if mode === 'live'}
        {#if savedFlags.audioPreset}
          <p class="saved-pill" role="status">{SAVED_COPY.audioPreset}</p>
        {:else if errorMsgs.audioPreset}
          <p class="error-pill" role="alert">{errorMsgs.audioPreset}</p>
        {/if}
      {/if}
    </div>
    <div class="pill-group" role="group" aria-label="Win reaction">
      {#each PRESET_OPTIONS as opt (opt.value)}
        <button
          type="button"
          class="pill"
          class:selected={audioPreset === opt.value}
          onclick={() => selectAudioPreset(opt.value)}
          aria-pressed={audioPreset === opt.value}
        >{opt.label}</button>
      {/each}
    </div>
  </section>

  {#if mode === 'live'}
    <section class="option-section">
      <div class="row-header">
        <h3 class="option-label">Playback Device</h3>
        {#if deviceSaved}
          <p class="saved-pill" role="status">Switched to {activeDeviceName}</p>
        {:else if deviceError}
          <p class="error-pill" role="alert">Couldn't switch device</p>
        {/if}
      </div>
      <button
        type="button"
        class="pill device-pill"
        onclick={() => onOpenDevicePicker?.()}
      >{activeDeviceName ?? 'No device selected'}</button>
    </section>
  {/if}

  <section class="option-section">
    <div class="row-header">
      <h3 class="option-label">Casual Mode</h3>
      <InfoTooltip label="Casual Mode" text={TOOLTIPS.allowCasualMode} />
      {#if mode === 'live'}
        {#if savedFlags.allowCasualMode}
          <p class="saved-pill" role="status">{SAVED_COPY.allowCasualMode}</p>
        {:else if errorMsgs.allowCasualMode}
          <p class="error-pill" role="alert">{errorMsgs.allowCasualMode}</p>
        {/if}
      {/if}
    </div>
    <div class="pill-group" role="group" aria-label="Casual mode">
      <button
        type="button"
        class="pill"
        class:selected={!allowCasualMode}
        onclick={() => selectAllowCasualMode(false)}
        aria-pressed={!allowCasualMode}
      >Off</button>
      <button
        type="button"
        class="pill"
        class:selected={allowCasualMode}
        onclick={() => selectAllowCasualMode(true)}
        aria-pressed={allowCasualMode}
      >Allow</button>
    </div>
  </section>
</div>

<style>
  .advanced-settings {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .option-section {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .row-header {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }

  .option-label {
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--fg-muted);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    margin: 0;
  }

  .estimate {
    font-weight: 400;
    text-transform: none;
    letter-spacing: normal;
  }

  .pill-group {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .pill {
    padding: 0.5rem 1rem;
    min-height: 44px;
    min-width: 60px;
    background: var(--bg-2);
    border: var(--rule-thin) solid var(--rule);
    color: var(--fg);
    cursor: pointer;
    font-size: 0.9rem;
  }

  .pill.selected {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-fg);
  }
  .pill:disabled { opacity: 0.5; cursor: not-allowed; }
  .pill:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .saved-pill {
    color: var(--fg-muted);
    font-size: 0.8rem;
    margin: 0 0 0 auto;
    text-align: right;
  }

  .error-pill {
    color: var(--danger);
    font-size: 0.8rem;
    margin: 0 0 0 auto;
    text-align: right;
  }
</style>
