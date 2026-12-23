<script lang="ts">
  let { myPick, onclick }: { myPick: string | null; onclick: () => void } = $props()
</script>

<div class="suggest">
  {#if myPick}<p>Your pick: <strong>{myPick}</strong></p>{/if}
  <button type="button" class:picked={myPick !== null} {onclick}>{myPick ? 'Change My Pick' : 'Suggest a Playlist'}</button>
</div>

<style>
  .suggest {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
    width: 100%;
    max-width: 24rem;
  }
  p {
    margin: 0;
    font-size: 0.95rem;
    text-align: center;
  }
  button {
    width: 100%;
    min-height: 48px;
    padding: 0.75rem 1rem;
    background: var(--accent);
    border: var(--rule-thick) solid var(--accent);
    color: var(--accent-fg);
    font-family: var(--font-display);
    font-size: 1rem;
    font-weight: 700;
    letter-spacing: var(--track-display);
    text-transform: uppercase;
    cursor: pointer;
  }
  button.picked {
    background: var(--bg);
    border-color: var(--rule);
    color: var(--fg);
  }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
