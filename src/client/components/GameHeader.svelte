<script lang="ts">
  import { formatSongOrdinal } from '../lib/gameHeader.ts'
  import ThemeToggle from '../lib/components/ThemeToggle.svelte'
  import ViewMenu from './ViewMenu.svelte'
  import RoomCode from './RoomCode.svelte'
  import PlaybackBar from './PlaybackBar.svelte'

  let {
    playerCount,
    code,
    role,
    onLeave,
    songIndex,
    historyOpen = false,
    playersOpen = false,
    onPlayersClick,
    onHistoryClick,
    playbackStartedAt = 0,
    effectiveDurationMs = 0,
    playbackPausedAt = 0,
  }: {
    playerCount: number
    code: string
    role: 'host' | 'guest'
    onLeave?: () => void
    songIndex: number | null
    historyOpen?: boolean
    playersOpen?: boolean
    onPlayersClick: () => void
    onHistoryClick: () => void
    playbackStartedAt?: number
    effectiveDurationMs?: number
    playbackPausedAt?: number
  } = $props()
</script>

<div class="game-header">
  <button class="header-btn" class:active={historyOpen} onclick={onHistoryClick}>
    {songIndex !== null ? formatSongOrdinal(songIndex) : 'History'}
  </button>

  <RoomCode {code} {role} {onLeave} />

  <div class="right-cluster">
    <div class="view-cluster">
      <ThemeToggle />
      <ViewMenu />
    </div>
    <button class="header-btn" class:active={playersOpen} onclick={onPlayersClick}>
      {playerCount} {playerCount === 1 ? 'Player' : 'Players'}
    </button>
  </div>

  <PlaybackBar startedAt={playbackStartedAt} durationMs={effectiveDurationMs} pausedAt={playbackPausedAt} />
</div>

<style>
  .game-header {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    z-index: 20;
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: var(--bg);
    padding: 10px 8px;
    box-sizing: border-box;
  }

  .right-cluster {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .view-cluster {
    display: flex;
    align-items: center;
  }
  .view-cluster > :global(.view-menu) { margin-left: -6px; }

  .header-btn {
    background: none;
    border: var(--rule-thin) solid var(--rule);
    color: var(--fg);
    padding: 6px 16px;
    font-size: 13px;
    font-family: var(--font-body);
    cursor: pointer;
    min-height: 44px;
    min-width: 44px;
    white-space: nowrap;
  }

  @media (max-width: 380px) {
    .header-btn { padding: 6px 8px; }
  }

  .header-btn:hover {
    background: var(--fg);
    color: var(--bg);
  }

  .header-btn.active {
    background: var(--accent);
    color: var(--accent-fg);
    border-color: transparent;
  }

  .header-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
