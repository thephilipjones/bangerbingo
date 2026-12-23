<script lang="ts">
  import BingoCard from './BingoCard.svelte'
  import GameHeader from './GameHeader.svelte'
  import PlaylistCard from './PlaylistCard.svelte'
  import SuggestButton from './SuggestButton.svelte'
  import { rankSuggestions, type Suggestion } from '../lib/suggestions.ts'
  import type { AudioPreset } from '../lib/api.ts'
  import type { ClientTile, Tile } from '../lib/bingo.ts'
  import { initTiles, applyWinPath } from '../lib/bingo.ts'
  import type { WinData } from '../lib/gameState.svelte.ts'

  let {
    role,
    selfName,
    winData,
    audioPreset,
    ownTiles,
    playedTrackIds,
    playerCount,
    code,
    songIndex,
    historyOpen,
    playersOpen,
    onPlayersClick,
    onHistoryClick,
    onLetItRide,
    onChangeItUp,
    nextRoundError = null,
    playlist = null,
    suggestions = [],
    starting = false,
    onPlaySuggestion,
    onSuggest,
    onLeave,
  }: {
    role: 'host' | 'guest'
    selfName: string | null
    winData: WinData
    audioPreset: AudioPreset
    ownTiles: ClientTile[]
    playedTrackIds: Set<string>
    playerCount: number
    code: string
    songIndex: number | null
    historyOpen: boolean
    playersOpen: boolean
    onPlayersClick: () => void
    onHistoryClick: () => void
    onLetItRide?: () => void
    onChangeItUp?: () => void
    nextRoundError?: string | null
    /** What the finished round was drawn from */
    playlist?: { id: string; name: string | null } | null
    suggestions?: Suggestion[]
    /** The next round is on its way */
    starting?: boolean
    onPlaySuggestion?: (playlistId: string) => void
    onSuggest?: () => void
    onLeave?: () => void
  } = $props()

  const isWinner = $derived(role === 'guest' && selfName !== null && selfName === winData.winnerName)

  const effectivePreset = $derived<AudioPreset>(
    audioPreset === 'hype' || audioPreset === 'deadpan' ? audioPreset : 'minimal'
  )

  // Let It Ride covers the current playlist. More than three would push it off a phone screen.
  const MAX_SUGGESTIONS = 3
  const upNext = $derived(
    role === 'host' ? rankSuggestions(suggestions).filter((s) => s.playlistId !== playlist?.id).slice(0, MAX_SUGGESTIONS) : [],
  )
  const myPick = $derived(suggestions.find((s) => s.playerName === selfName)?.name ?? null)

  // One tap here starts a round, and a new pick can move these buttons under the
  // host's thumb. Ignore taps that land just after they move.
  const SETTLE_MS = 600
  const layout = $derived(upNext.map((s) => s.playlistId).join())
  let movedAt = -Infinity
  let lastLayout: string | null = null
  $effect.pre(() => {
    if (lastLayout !== null && layout !== lastLayout) movedAt = performance.now()
    lastLayout = layout
  })
  function whenSettled(action: () => void) {
    if (!starting && performance.now() - movedAt >= SETTLE_MS) action()
  }

  let loserView = $state<'their' | 'your'>('their')

  const winnerTiles = $derived(applyWinPath(initTiles(winData.winnerCard), winData.winningTileIds))
  const winningSongs = $derived(
    winData.winningTileIds
      .map((id) => winData.songHistory.find((e) => e.trackId === id))
      .filter((e): e is NonNullable<typeof e> => Boolean(e))
  )
</script>

<div class="game-over">
  <GameHeader
    {playerCount}
    {code}
    {role}
    {onLeave}
    {songIndex}
    {historyOpen}
    {playersOpen}
    {onPlayersClick}
    {onHistoryClick}
  />

  <div class="content">
    {#if isWinner}
      {#if effectivePreset === 'hype'}
        <p class="bingo-label">BINGO!</p>
        <p class="winner-name">{winData.winnerName}</p>
      {:else if effectivePreset === 'deadpan'}
        <p class="bingo-label bingo-label--deadpan">...bingo.</p>
        <p class="winner-name">...{winData.winnerName} wins.</p>
      {:else}
        <p class="winner-name winner-name--minimal">{winData.winnerName}</p>
        <p class="minimal-subtitle">Won this round</p>
      {/if}

      <BingoCard tiles={winnerTiles} mode="gameover-winner" />

      {#if winningSongs.length > 0}
        <ul class="winning-songs">
          {#each winningSongs as song}
            <li>{song.title} — {song.artist}</li>
          {/each}
        </ul>
      {/if}
    {:else}
      <p class="loser-headline">{winData.winnerName} got BINGO</p>

      <div class="pill-group" role="tablist" aria-label="Card view">
        <button
          class="pill"
          class:active={loserView === 'their'}
          role="tab"
          aria-selected={loserView === 'their'}
          onclick={() => (loserView = 'their')}
        >Their card</button>
        <button
          class="pill"
          class:active={loserView === 'your'}
          role="tab"
          aria-selected={loserView === 'your'}
          onclick={() => (loserView = 'your')}
        >Your card</button>
      </div>

      {#if loserView === 'their'}
        <BingoCard tiles={winnerTiles} mode="gameover-loser-their" />
      {:else}
        <BingoCard tiles={ownTiles} mode="gameover-loser-your" {playedTrackIds} />
      {/if}

      {#if winningSongs.length > 0}
        <ul class="winning-songs">
          {#each winningSongs as song}
            <li>{song.title} — {song.artist}</li>
          {/each}
        </ul>
      {/if}
    {/if}

    <div class="cta-area">
      {#if role === 'host'}
        {#if upNext.length > 0}
          <section class="up-next" aria-labelledby="up-next-heading">
            <h2 id="up-next-heading">Up next?</h2>
            {#each upNext as s (s.playlistId)}
              <PlaylistCard
                name={s.name}
                description={s.description}
                players={s.players}
                disabled={starting}
                onclick={() => whenSettled(() => onPlaySuggestion?.(s.playlistId))}
              />
            {/each}
          </section>
        {/if}
        <button class="btn-primary" disabled={starting} onclick={() => whenSettled(() => onLetItRide?.())}>
          Let It Ride
          {#if playlist?.name}<span class="btn-detail">More {playlist.name}</span>{/if}
        </button>
        <button class="btn-secondary" disabled={starting} onclick={() => whenSettled(() => onChangeItUp?.())}>
          Change It Up
          <span class="btn-detail">See all playlists</span>
        </button>
      {:else}
        {#if onSuggest}<SuggestButton {myPick} onclick={onSuggest} />{/if}
        <p class="status-line">Waiting for the host to start the next round.</p>
      {/if}

      {#if nextRoundError}
        <p class="error-line" role="alert">{nextRoundError}</p>
      {/if}
    </div>
  </div>
</div>

<style>
  .game-over {
    display: flex;
    flex-direction: column;
    width: 100%;
  }

  .content {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 16px;
    padding: 16px;
    box-sizing: border-box;
  }

  .bingo-label {
    font-family: var(--font-display);
    font-size: 48px;
    font-weight: 900;
    color: var(--accent);
    letter-spacing: 4px;
    text-transform: uppercase;
    margin: 0;
    text-align: center;
  }

  .bingo-label--deadpan {
    font-size: 32px;
    font-weight: 400;
    color: var(--fg-muted);
    letter-spacing: 0;
    text-transform: none;
  }

  .winner-name {
    font-size: 24px;
    font-weight: 700;
    margin: 0;
    text-align: center;
    color: var(--fg);
  }

  .winner-name--minimal {
    font-size: 20px;
    font-weight: 700;
    color: var(--fg);
    margin: 0;
    text-align: center;
  }

  .minimal-subtitle {
    font-size: 14px;
    color: var(--fg-muted);
    margin: 0;
    text-align: center;
  }

  .loser-headline {
    font-size: 18px;
    font-weight: 500;
    color: var(--fg);
    margin: 0;
    text-align: center;
  }

  .pill-group {
    display: inline-flex;
    border: var(--rule-thin) solid var(--rule);
    border-radius: 4px;
    overflow: hidden;
  }

  .pill {
    padding: 10px 16px;
    min-height: 44px;
    min-width: 44px;
    background: var(--bg);
    color: var(--fg);
    border: none;
    cursor: pointer;
    font-size: 14px;
  }

  .pill + .pill {
    border-left: var(--rule-thin) solid var(--rule);
  }

  .pill.active {
    background: var(--fg);
    color: var(--bg);
  }

  .pill:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

  .winning-songs {
    list-style: none;
    margin: 0;
    padding: 0;
    font-size: 14px;
    color: var(--fg-muted);
    text-align: center;
  }

  .winning-songs li {
    padding: 4px 0;
  }

  .cta-area {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    width: 100%;
  }

  .up-next {
    display: flex;
    flex-direction: column;
    gap: 1.1rem;
    width: 100%;
    max-width: 24rem;
    margin-bottom: 1.5rem;
  }
  .up-next h2 {
    margin: 0;
    padding-bottom: 0.3rem;
    border-bottom: var(--rule-thick) solid var(--rule);
    font-family: var(--font-display);
    font-size: 1.15rem;
    font-weight: 700;
    letter-spacing: var(--track-display);
  }

  .btn-primary, .btn-secondary { width: 100%; max-width: 24rem; }
  .btn-primary:disabled, .btn-secondary:disabled { opacity: 0.6; cursor: default; }
  .btn-detail {
    display: block;
    font-size: 13px;
    font-weight: 500;
    letter-spacing: 0;
    text-transform: none;
  }

  .btn-primary {
    background: var(--accent);
    color: var(--accent-fg);
    border: var(--rule-thick) solid var(--accent);
    padding: 14px 36px;
    font-size: 16px;
    font-weight: 700;
    font-family: var(--font-display);
    text-transform: uppercase;
    letter-spacing: var(--track-display);
    cursor: pointer;
    min-height: 44px;
  }
  .btn-primary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .btn-secondary {
    background: var(--bg);
    color: var(--fg);
    border: var(--rule-thick) solid var(--rule);
    padding: 14px 36px;
    font-size: 16px;
    font-weight: 700;
    font-family: var(--font-display);
    text-transform: uppercase;
    letter-spacing: var(--track-display);
    cursor: pointer;
    min-height: 44px;
  }
  .btn-secondary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .status-line {
    font-size: 14px;
    color: var(--fg-muted);
    margin: 0;
    text-align: center;
  }

  .error-line {
    font-size: 13px;
    color: var(--danger, var(--accent));
    margin: 0;
    text-align: center;
  }

  @media (min-width: 768px) {
    .content {
      max-width: 720px;
      margin: 0 auto;
      padding: var(--space-5);
      gap: var(--space-4);
    }
  }
</style>
