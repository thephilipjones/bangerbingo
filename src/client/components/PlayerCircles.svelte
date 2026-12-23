<script lang="ts">
  import { avatarColor, initialsFor, visibleCircles } from '../lib/suggestions.ts'

  let { players }: { players: string[] } = $props()

  const circles = $derived(visibleCircles(players))
  const label = $derived(`Suggested by ${players.join(', ')}`)
</script>

<span class="circles" role="img" aria-label={label} title={label}>
  {#each circles.shown as name (name)}
    <span class="circle" style:background={avatarColor(name)}>{initialsFor(name, players)}</span>
  {/each}
  {#if circles.extra > 0}
    <span class="circle extra">+{circles.extra}</span>
  {/if}
</span>

<style>
  .circles { display: inline-flex; }

  .circle {
    display: grid;
    place-items: center;
    box-sizing: border-box;
    width: 26px;
    height: 26px;
    border: 2px solid var(--bg);
    border-radius: 50%;
    color: var(--avatar-fg);
    font-family: var(--font-body);
    font-size: 11px;
    font-weight: 700;
    line-height: 1;
  }
  .circle + .circle { margin-left: -6px; }

  .extra {
    background: var(--fg);
    color: var(--bg);
  }
</style>
