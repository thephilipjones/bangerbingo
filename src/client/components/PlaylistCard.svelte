<script lang="ts">
  import PlayerCircles from './PlayerCircles.svelte'

  let { name, description, selected, players = [], disabled = false, onclick }: {
    name: string
    description: string
    /** Omit when tapping acts right away instead of selecting. */
    selected?: boolean
    /** Who suggested it */
    players?: string[]
    disabled?: boolean
    onclick: () => void
  } = $props()
</script>

<button type="button" class="preset-card" class:selected aria-pressed={selected} {disabled} {onclick}>
  <span class="preset-name">{name}</span>
  <span class="preset-desc">{description}</span>
  {#if players.length > 0}
    <span class="suggested-by"><PlayerCircles {players} /></span>
  {/if}
</button>

<style>
  .preset-card {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    width: 100%;
    padding: 0.5rem 0.75rem;
    min-height: 56px;
    background: var(--bg-2);
    border: var(--rule-thin) solid var(--rule);
    color: var(--fg);
    cursor: pointer;
    text-align: left;
  }

  .preset-card.selected {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-fg);
  }
  .preset-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .preset-card:disabled { opacity: 0.6; cursor: default; }

  .preset-name {
    font-weight: 600;
    font-size: 0.95rem;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    text-overflow: ellipsis;
    word-break: break-word;
  }

  .preset-desc {
    font-size: 0.8rem;
    opacity: 0.8;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Hangs off the bottom edge: names start at the top left and can wrap. */
  .suggested-by {
    position: absolute;
    right: 6px;
    bottom: -13px;
    line-height: 0;
  }
</style>
