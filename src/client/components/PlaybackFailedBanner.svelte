<script lang="ts">
  import { Warning } from 'phosphor-svelte'

  let { action, onRetry }: { action: 'play' | 'pause'; onRetry: () => void } = $props()
</script>

<div class="playback-failed-banner" role="alert">
  <Warning size={16} weight="fill" aria-hidden="true" />
  <span class="msg">Couldn't reach Spotify — {action === 'pause' ? 'the music may still be playing' : 'this song may not be playing'}</span>
  <button type="button" class="retry-btn" onclick={onRetry}>Retry</button>
</div>

<style>
  .playback-failed-banner {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    background: var(--danger);
    color: var(--accent-fg);
    padding: 8px 16px;
    text-align: center;
    z-index: 195;
    font-size: 14px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .msg {
    font-weight: 500;
  }

  .retry-btn {
    background: var(--accent);
    color: var(--accent-fg);
    border: none;
    min-height: 44px;
    padding: 6px 12px;
    font-weight: 600;
    font-size: 14px;
    cursor: pointer;
  }
  .retry-btn:focus-visible { outline: 2px solid var(--accent-fg); outline-offset: 2px; }
</style>
