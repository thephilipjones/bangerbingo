<!-- A guest's playlist picker. One pick each; tapping it again takes it back. -->
<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import { fade } from 'svelte/transition'
  import { X } from 'phosphor-svelte'
  import PlaylistSections from './PlaylistSections.svelte'
  import { groupPresets, type Preset } from '../lib/playlists.ts'
  import type { Suggestion } from '../lib/suggestions.ts'
  import { extractPlaylistId } from '../lib/playlistUrl.ts'
  import { isChristmasSeason } from '../lib/holidays.ts'
  import { useOverlay } from '../lib/useOverlay.svelte.ts'

  let { code, selfName, suggestions, linkError = null, onSuggest, onClear, onClose }: {
    code: string
    selfName: string
    suggestions: Suggestion[]
    /** Why the last pasted link was refused. A new object for every refusal. */
    linkError?: { message: string } | null
    onSuggest: (playlistId: string) => void
    onClear: () => void
    onClose: () => void
  } = $props()

  let presets = $state<Preset[]>([])
  let status = $state<'loading' | 'ready' | 'failed'>('loading')
  let query = $state('')
  let checkingId = $state<string | null>(null)
  let timedOut = $state(false)

  const myPick = $derived(suggestions.find((s) => s.playerName === selfName) ?? null)
  const text = $derived(query.trim())
  const isLink = $derived(/spotify[.:]/i.test(text))
  const pastedId = $derived(isLink ? extractPlaylistId(text) : null)

  // Own circle first, so it is never the one hidden behind "+3".
  const circles = $derived([...suggestions].sort((a, b) => Number(b.playerName === selfName) - Number(a.playerName === selfName)))

  const sections = $derived.by(() => {
    const words = isLink ? '' : text.toLowerCase()
    const matches = presets.filter((p) => `${p.name} ${p.description}`.toLowerCase().includes(words))
    const grouped = groupPresets(matches, isChristmasSeason())
    const fromLink = status === 'ready' && myPick && !presets.some((p) => p.playlistId === myPick.playlistId)
    return fromLink && !words ? [{ title: 'Your link', playlists: [myPick] }, ...grouped] : grouped
  })

  async function loadPresets() {
    status = 'loading'
    try {
      const res = await fetch(`/api/rooms/${code}/presets`)
      if (!res.ok) throw new Error('Failed to load playlists')
      presets = await res.json()
      status = 'ready'
    } catch {
      status = 'failed'
    }
  }
  onMount(loadPresets)

  // A complete link is sent once, as soon as it lands in the box.
  $effect(() => {
    const id = pastedId
    checkingId = id
    timedOut = false
    if (!id) return
    untrack(() => onSuggest(id))
    // The connection may drop while we wait, and then no answer is coming.
    const timer = setTimeout(() => { checkingId = null; timedOut = true }, 15_000)
    return () => clearTimeout(timer)
  })

  $effect(() => {
    if (checkingId && myPick?.playlistId === checkingId) query = ''
  })
  $effect(() => {
    if (linkError) checkingId = null
  })

  const linkMessage = $derived.by(() => {
    if (!isLink) return null
    if (!pastedId) return "That isn't a playlist link. In Spotify, open a playlist and choose Share, then Copy link."
    if (checkingId) return null
    if (timedOut) return "Couldn't check that link. Try pasting it again."
    return linkError?.message ?? null
  })

  function handleSelect(playlistId: string) {
    if (myPick?.playlistId === playlistId) onClear()
    else onSuggest(playlistId)
  }

  let panelEl = $state<HTMLElement | null>(null)
  useOverlay({ onClose: () => onClose(), root: () => panelEl })
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="backdrop" onclick={onClose} transition:fade={{ duration: 120 }}>
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div
    class="panel"
    role="dialog"
    aria-modal="true"
    aria-label="Suggest a playlist"
    onclick={(e) => e.stopPropagation()}
    bind:this={panelEl}
  >
    <header class="panel-header">
      <h2>Suggest a playlist</h2>
      <button class="close-btn" onclick={onClose} aria-label="Close"><X size={16} weight="bold" aria-hidden="true" /></button>
    </header>

    <div class="search">
      <input
        type="text"
        role="searchbox"
        aria-label="Search this list or paste a Spotify link"
        placeholder="Search or paste a Spotify link"
        autocomplete="off"
        enterkeyhint="search"
        bind:value={query}
      />
      {#if query !== ''}
        <button class="close-btn clear" onclick={() => { query = '' }} aria-label="Clear search"><X size={16} weight="bold" aria-hidden="true" /></button>
      {/if}
    </div>

    {#if checkingId}
      <p class="note" role="status">Checking that playlist…</p>
    {:else if linkMessage}
      <p class="note error" role="alert">{linkMessage}</p>
    {/if}

    <div class="list">
      {#if status === 'loading'}
        <p class="note">Loading playlists…</p>
      {:else if status === 'failed'}
        <p class="note error" role="alert">Couldn't load the playlists.</p>
        <button class="retry" onclick={loadPresets}>Try again</button>
      {:else if sections.length === 0}
        <p class="note">Nothing here matches "{text}". You can paste a Spotify playlist link instead.</p>
      {:else}
        <PlaylistSections
          {sections}
          selectedId={myPick?.playlistId ?? null}
          suggestions={circles}
          onSelect={(p) => handleSelect(p.playlistId)}
        />
      {/if}
    </div>

    <footer>
      <p class="pick" aria-live="polite">{myPick ? `Your pick: ${myPick.name}` : 'Tap one to suggest it to the host'}</p>
      <button class="done" onclick={onClose}>Done</button>
    </footer>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 100;
    display: flex;
    justify-content: center;
    padding: 1rem;
    background: var(--backdrop-bg);
  }

  .panel {
    display: flex;
    flex-direction: column;
    width: 100%;
    max-width: 480px;
    min-height: 0;
    background: var(--bg);
    color: var(--fg);
    border: var(--rule-thick) solid var(--rule);
  }

  .panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.5rem 0.5rem 0.5rem 1rem;
    border-bottom: var(--rule-thin) solid var(--rule);
  }
  h2 {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1.05rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: var(--track-display);
  }

  .close-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    padding: 0;
    background: none;
    border: none;
    color: var(--fg-muted);
    cursor: pointer;
  }
  .close-btn:hover { color: var(--fg); }

  .search {
    position: relative;
    margin: 1rem 1rem 0.5rem;
  }
  .search input {
    width: 100%;
    min-height: 44px;
    padding: 0.6rem 2.75rem 0.6rem 0.75rem;
    background: var(--bg);
    border: var(--rule-thin) solid var(--rule);
    color: var(--fg);
    font-family: inherit;
    font-size: 1rem;
  }
  .search input::placeholder { color: var(--fg-muted); }
  .clear {
    position: absolute;
    top: 0;
    right: 0;
  }

  .note {
    margin: 0.25rem 1rem 0.5rem;
    font-size: 0.9rem;
    color: var(--fg-muted);
  }
  .note.error { color: var(--danger); }

  .list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 0.25rem 1rem 1.25rem;
    scroll-padding-top: 3rem; /* keeps a focused card clear of the pinned heading */
  }
  .list .note { margin-inline: 0; }

  footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0.75rem 1rem;
    border-top: var(--rule-thin) solid var(--rule);
  }
  .pick {
    margin: 0;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 0.9rem;
  }

  .done, .retry {
    flex: none;
    min-height: 44px;
    padding: 0 1.25rem;
    background: var(--fg);
    border: none;
    color: var(--bg);
    font-family: var(--font-display);
    font-weight: 700;
    cursor: pointer;
  }

  button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
