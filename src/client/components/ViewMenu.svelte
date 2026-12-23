<script lang="ts">
  import { CaretDown } from 'phosphor-svelte'
  import { toggleViewPref, viewPrefs, type ViewPrefs } from '../lib/viewPrefs.svelte.ts'

  const ITEMS: { key: keyof ViewPrefs; label: string; hint: string }[] = [
    { key: 'ghosts', label: 'Corner ghosts', hint: "You're imagining things" },
    { key: 'boomBox', label: 'Boom box', hint: "Who's back there?" },
  ]

  let open = $state(false)
  let reducedMotion = $state(false)
  let wrap = $state<HTMLDivElement | null>(null)
  let trigger = $state<HTMLButtonElement | null>(null)

  function toggleOpen() {
    open = !open
    if (open) reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  }

  $effect(() => {
    if (!open) return
    const onPointer = (e: PointerEvent) => {
      if (e.target instanceof Node && !wrap?.contains(e.target)) open = false
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      open = false
      trigger?.focus()
    }
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey)
    }
  })
</script>

<div class="view-menu" bind:this={wrap}>
  <button
    bind:this={trigger}
    class="trigger"
    class:open
    type="button"
    aria-label="View options"
    aria-expanded={open}
    aria-controls="view-menu-panel"
    onclick={toggleOpen}
  ><CaretDown size={12} weight="bold" aria-hidden="true" /></button>

  {#if open}
    <div class="panel" id="view-menu-panel" role="group" aria-label="View">
      <p class="heading">View</p>
      {#each ITEMS as { key, label, hint }}
        <button
          class="item"
          type="button"
          role="switch"
          aria-label={label}
          aria-checked={viewPrefs[key]}
          onclick={() => toggleViewPref(key)}
        >
          <span class="text">
            <span class="label">{label}</span>
            <span class="hint">{hint}</span>
          </span>
          <span class="state" class:on={viewPrefs[key]} aria-hidden="true">{viewPrefs[key] ? 'On' : 'Off'}</span>
        </button>
      {/each}
      {#if reducedMotion}
        <p class="note">Reduce Motion is on for this device, so these stay still.</p>
      {/if}
    </div>
  {/if}
</div>

<style>
  /* Unpositioned, so the panel hangs from the header and stays on narrow screens. */
  .view-menu {
    display: inline-flex;
  }

  .trigger {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 44px;
    color: var(--fg-muted);
  }
  .trigger:hover,
  .trigger.open { color: var(--fg); }
  .trigger :global(svg) { transition: transform var(--dur-fast) var(--ease-snap); }
  .trigger.open :global(svg) { transform: rotate(180deg); }
  .trigger:focus-visible,
  .item:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

  .panel {
    position: absolute;
    top: calc(100% + 4px);
    right: 8px;
    width: 236px;
    background: var(--bg);
    border: var(--rule-thin) solid var(--rule);
  }

  .heading {
    padding: 10px 12px 4px;
    font-size: 11px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--fg-muted);
  }

  .item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    width: 100%;
    min-height: 52px;
    padding: 8px 12px;
    text-align: left;
  }
  .item:hover { background: var(--bg-2); }

  .text { display: flex; flex-direction: column; }
  .label { font-size: 14px; font-weight: 600; line-height: 1.3; }
  .hint, .note { font-size: 12px; line-height: 1.35; color: var(--fg-muted); }
  .note { padding: 4px 12px 12px; }

  /* Same width for On and Off, so switching never reflows the text. */
  .state { flex: none; width: 24px; text-align: right; font-size: 13px; color: var(--fg-muted); }
  .state.on { color: var(--accent); font-weight: 700; }
</style>
