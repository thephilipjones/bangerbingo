<script lang="ts">
  import type { ClientTile } from '../lib/bingo.ts'
  import { untrack } from 'svelte'
  import CornerGhosts from './CornerGhosts.svelte'
  import FreeTileEmblem from './FreeTileEmblem.svelte'

  export type BingoCardMode = 'active' | 'gameover-winner' | 'gameover-loser-their' | 'gameover-loser-your'

  let {
    tiles,
    onTileClick,
    nopeIndex = null,
    mode = 'active',
    playedTrackIds,
    playing = false,
  }: {
    tiles: ClientTile[]
    onTileClick?: (index: number) => void
    nopeIndex?: number | null
    mode?: BingoCardMode
    playedTrackIds?: Set<string>
    /** A song is playing right now: lets the corner ghosts out. */
    playing?: boolean
  } = $props()

  const isGameOver = $derived(mode !== 'active')
  const activeNopeIndex = $derived(mode === 'active' ? nopeIndex : null)

  // Stable seed derived from the card's tile list — same card → same emblem;
  // a new round's card rolls a different one.
  const emblemSeed = $derived.by(() => {
    let h = 2166136261
    for (const t of tiles) {
      const s = `${t.title}|${t.artist}`
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i)
        h = Math.imul(h, 16777619)
      }
    }
    return h >>> 0
  })

  // Squares marked since the last update ripple outward. A fresh card (new round,
  // reload with saved marks) has different or no predecessors, so it stays quiet.
  let ripple = $state<{ id: number; from: number[] } | null>(null)
  let prevTiles: ClientTile[] = []
  $effect(() => {
    const from = tiles.flatMap((t, i) =>
      t.state === 'marked' && prevTiles[i]?.trackId === t.trackId && prevTiles[i].state === 'unmarked' ? [i] : [],
    )
    prevTiles = tiles
    if (from.length > 0) ripple = { id: untrack(() => ripple?.id ?? 0) + 1, from }
  })

  function isDim(tile: ClientTile): boolean {
    if (tile.free) return false
    if (mode === 'gameover-winner') return !tile.winPath
    if (mode === 'gameover-loser-their') return !tile.winPath
    return false
  }

  function isMissed(tile: ClientTile): boolean {
    if (mode !== 'gameover-loser-your') return false
    if (tile.free) return false
    if (tile.state !== 'unmarked') return false
    return playedTrackIds?.has(tile.trackId) ?? false
  }

  function showWinPath(tile: ClientTile): boolean {
    if (mode === 'gameover-loser-your') return false
    return tile.winPath === true
  }
</script>

<div class="bingo-card">
  <div class="bingo-grid" role="grid" aria-label="Bingo card">
    {#each tiles as tile, i}
      {#if tile.free}
        <div
          class="tile free"
          class:win-path={showWinPath(tile)}
          aria-label="Free space"
          aria-disabled="true"
        >
          <div class="tile-content free-content">
            <FreeTileEmblem seed={emblemSeed} />
          </div>
        </div>
      {:else if isGameOver}
        <div
          class="tile"
          class:unmarked={tile.state === 'unmarked'}
          class:marked={tile.state === 'marked'}
          class:win-path={showWinPath(tile)}
          class:gameover-dim={isDim(tile)}
          class:gameover-dim-their={mode === 'gameover-loser-their' && !tile.winPath}
          class:missed={isMissed(tile)}
          role="gridcell"
          aria-label={`${tile.title} by ${tile.artist}${tile.state === 'marked' ? ' (marked)' : ''}`}
        >
          <div class="tile-content">
            <span class="tile-title">{tile.title}</span>
            <span class="tile-artist">{tile.artist}</span>
          </div>
        </div>
      {:else}
        <button
          class="tile"
          class:unmarked={tile.state === 'unmarked'}
          class:marked={tile.state === 'marked'}
          class:auto-marked={tile.autoMarked}
          class:win-path={tile.winPath}
          class:nope={i === activeNopeIndex}
          title={tile.title}
          aria-label={`${tile.title} by ${tile.artist}${tile.state === 'marked' ? ' (marked)' : ''}`}
          aria-pressed={tile.state === 'marked'}
          onclick={() => onTileClick?.(i)}
        >
          <div class="tile-content">
            <span class="tile-title">{tile.title}</span>
            <span class="tile-artist">{tile.artist}</span>
          </div>
        </button>
      {/if}
    {/each}
  </div>
  {#if !isGameOver}
    <CornerGhosts {playing} {ripple} />
  {/if}
</div>

<style>
  .bingo-card {
    --gap: 4px;
    position: relative;
    width: 100%;
    max-width: 640px;
    margin: 0 auto;
  }

  .bingo-grid {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: var(--gap);
  }

  .tile {
    aspect-ratio: 1;
    min-width: 44px;
    min-height: 44px;
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 4px;
    cursor: pointer;
    overflow: hidden;
    padding: 4px;
    box-sizing: border-box;
  }

  /* See-through, so the boom box sheet ripples behind the whole card. */
  .tile.unmarked {
    background: transparent;
    color: var(--fg);
    border: var(--rule-thin) solid var(--rule);
  }

  .tile.marked {
    background: var(--fg);
    color: var(--bg);
    border: var(--rule-thin) solid var(--fg);
  }

  .tile.free {
    background: var(--accent);
    color: var(--accent-fg);
    cursor: default;
    pointer-events: none;
    border: var(--rule-thin) solid var(--accent);
  }

  /* Win path: thick accent outline + stamp + rotation — distinct from `.free`
     without relying on color alone (survives colorblind viewing). */
  .tile.win-path {
    outline: var(--rule-thick) solid var(--accent);
    outline-offset: -3px;
    transform: rotate(-1.5deg);
    position: relative;
  }
  .tile.win-path::after {
    content: 'BB';
    position: absolute;
    top: 2px;
    right: 3px;
    font-family: var(--font-display);
    font-size: 9px;
    font-weight: 700;
    letter-spacing: -0.05em;
    color: var(--accent);
    background: var(--bg);
    padding: 0 2px;
    pointer-events: none;
  }
  .tile.marked.win-path::after {
    color: var(--accent);
    background: var(--bg);
  }
  @media (prefers-reduced-motion: reduce) {
    .tile.win-path { transform: none; }
  }

  .tile:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .tile-content {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    width: 100%;
    text-align: center;
  }

  .tile-title {
    font-size: 12px;
    font-weight: 600;
    line-height: 1.2;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }

  .tile-artist {
    font-size: 11px;
    opacity: 0.7;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }

  .free-content {
    padding: 2px;
    width: 100%;
    height: 100%;
  }

  @keyframes nope-wobble {
    0%   { transform: translateX(0) rotate(0); }
    20%  { transform: translateX(-3px) rotate(-2deg); }
    40%  { transform: translateX(3px)  rotate(2deg);  }
    60%  { transform: translateX(-2px) rotate(-1deg); }
    80%  { transform: translateX(2px)  rotate(1deg);  }
    100% { transform: translateX(0) rotate(0); }
  }

  .tile.nope {
    animation: nope-wobble 420ms ease-out;
    outline: 2px solid var(--accent);
    outline-offset: -2px;
    text-decoration: line-through;
  }

  @media (prefers-reduced-motion: reduce) {
    .tile.nope { animation: none; }
  }

  @keyframes auto-mark-sweep {
    0%   { transform: scale(1);    opacity: 1; }
    30%  { transform: scale(0.94); opacity: 0.7; }
    100% { transform: scale(1);    opacity: 1; }
  }

  .tile.auto-marked {
    animation: auto-mark-sweep 520ms ease-out 120ms both;
  }

  @media (prefers-reduced-motion: reduce) {
    .tile.auto-marked { animation: none; }
  }

  /* Game-over dimming: winner sees ~40%; their-card view sees ~60%. */
  .tile.gameover-dim { opacity: 0.4; cursor: default; }
  .tile.gameover-dim.gameover-dim-their { opacity: 0.6; }

  /* Honest-card shading: song played, player never marked. */
  .tile.missed {
    background: var(--bg-2);
    color: var(--fg-muted);
    border: var(--rule-thin) dashed var(--rule);
    cursor: default;
  }

  @media (min-width: 768px) {
    .bingo-card { --gap: 6px; }
    .tile { padding: 6px; }
    .tile-title {
      font-size: 13px;
      -webkit-line-clamp: 3;
      line-clamp: 3;
    }
    .tile-artist { font-size: 11px; }
  }
</style>
