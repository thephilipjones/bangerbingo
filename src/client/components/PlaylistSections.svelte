<script lang="ts">
  import { TreeEvergreen } from 'phosphor-svelte'
  import PlaylistCard from './PlaylistCard.svelte'
  import type { PlaylistSection, StoredPlaylist } from '../lib/playlists.ts'
  import { playersFor, type Suggestion } from '../lib/suggestions.ts'

  let { sections, selectedId, suggestions = [], onSelect }: {
    sections: PlaylistSection[]
    selectedId: string | null
    suggestions?: Suggestion[]
    onSelect: (playlist: StoredPlaylist) => void
  } = $props()
</script>

{#each sections as section, i (section.title)}
  <section class="preset-section" class:holiday={section.holiday} aria-labelledby="preset-section-{i}">
    <h3 id="preset-section-{i}" class="section-heading">
      {#if section.holiday}<TreeEvergreen size={20} weight="fill" aria-hidden="true" />{/if}
      {section.title}
    </h3>
    <div class="preset-grid">
      {#each section.playlists as playlist (playlist.playlistId)}
        <PlaylistCard
          name={playlist.name}
          description={playlist.description}
          selected={selectedId === playlist.playlistId}
          players={playersFor(suggestions, playlist.playlistId)}
          onclick={() => onSelect(playlist)}
        />
      {/each}
    </div>
  </section>
{/each}

<style>
  .preset-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 1.1rem 0.75rem; /* rows leave room for the circles hanging off a card */
  }

  .preset-section + .preset-section { margin-top: 1.5rem; }

  /* Pinned while its section scrolls by, so people can tell where they are */
  .section-heading {
    position: sticky;
    top: -0.25rem; /* cancels the region's padding, so no card shows above it */
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin: 0 0 0.75rem;
    padding: 0.5rem 0 0.4rem;
    background: var(--bg);
    border-bottom: var(--rule-thick) solid var(--rule);
    font-family: var(--font-display);
    font-size: 1.15rem;
    font-weight: 700;
    line-height: 1.2;
    letter-spacing: var(--track-display);
  }

  /* Christmas: red and green, only shown in season */
  .holiday .section-heading {
    border-bottom-color: var(--palette-signal);
    box-shadow: 0 var(--rule-thick) 0 var(--ok);
  }
  .holiday .section-heading :global(svg) { color: var(--ok); }
  .holiday :global(.preset-card) { border-left: var(--rule-heavy) solid var(--ok); }
  .holiday :global(.preset-card:nth-child(even)) { border-left-color: var(--palette-signal); }
  .holiday :global(.preset-card:first-child) { grid-column: 1 / -1; }
</style>
