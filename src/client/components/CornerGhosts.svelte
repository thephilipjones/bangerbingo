<script lang="ts">
  import { viewPrefs } from '../lib/viewPrefs.svelte.ts'

  /**
   * The grey dots you swear you saw where the squares meet (Hermann grid), except
   * these ones are really there. They come and go while a song plays, and a freshly
   * marked square sends a ripple through them (that part stays when the ghosts are
   * switched off in the View menu). Placement is fixed: never a song hint.
   */
  let {
    playing = false,
    ripple = null,
  }: {
    playing?: boolean
    /** Squares just marked. `id` changes for every new ripple. */
    ripple?: { id: number; from: number[] } | null
  } = $props()

  const CYCLE_S = 13

  // 16 inner corners. Stepping by 7 (coprime with 16) keeps neighbours from blinking in order.
  const corners = Array.from({ length: 16 }, (_, i) => ({
    col: (i % 4) + 1,
    row: Math.floor(i / 4) + 1,
    phase: -((((i * 7) % 16) / 16) * CYCLE_S),
  }))

  /** Distance in squares from a corner to the nearest square that was just marked. */
  function distance(col: number, row: number, from: number[]): number {
    return Math.min(...from.map(i => Math.hypot(col - (i % 5) - 0.5, row - Math.floor(i / 5) - 0.5)))
  }
</script>

<div class="ghosts" class:playing={playing && viewPrefs.ghosts} aria-hidden="true">
  {#each corners as { col, row, phase }}
    <span class="corner" style:--col={col} style:--row={row}>
      <span class="ghost" style:animation-duration="{CYCLE_S}s" style:animation-delay="{phase}s"></span>
      {#if ripple}
        {#key ripple.id}
          <span
            class="ripple"
            style:--d={distance(col, row, ripple.from).toFixed(2)}
          ></span>
        {/key}
      {/if}
    </span>
  {/each}
</div>

<style>
  .ghosts {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  .corner {
    position: absolute;
    left: calc(var(--col) * (100% + var(--gap)) / 5 - var(--gap) / 2);
    top: calc(var(--row) * (100% + var(--gap)) / 5 - var(--gap) / 2);
  }

  .ghost,
  .ripple {
    position: absolute;
    width: 9px;
    height: 9px;
    margin: -4.5px 0 0 -4.5px;
    border-radius: 50%;
    background: var(--fg-muted);
    opacity: 0;
  }

  /* Slow to arrive, quick to deny it. */
  @keyframes ghost {
    0%, 88%, 100% { opacity: 0; }
    95%           { opacity: 0.85; }
    97%           { opacity: 0.85; }
    98.5%         { opacity: 0; }
  }

  .playing .ghost {
    animation: ghost linear infinite;
  }

  @keyframes ripple {
    0%   { opacity: 0; transform: scale(0.3); }
    35%  { opacity: max(0.15, 1 - var(--d) * 0.2); transform: scale(1.15); }
    100% { opacity: 0; transform: scale(0.6); }
  }

  .ripple {
    animation: ripple 460ms ease-out calc((var(--d) - 0.7) * 85ms) both;
  }

  @media (prefers-reduced-motion: reduce) {
    .ghosts { display: none; }
  }
</style>
