<script lang="ts">
  import { onMount, onDestroy } from 'svelte'
  import { ArrowLeft } from 'phosphor-svelte'
  import { TRIVIA_FACTS, shuffle } from '../lib/trivia.ts'
  import VinylWithTonearm from './VinylWithTonearm.svelte'
  import RoomCode from './RoomCode.svelte'
  import PlayerList from './PlayerList.svelte'
  import SuggestButton from './SuggestButton.svelte'
  import InfoTooltip from './InfoTooltip.svelte'

  let { code, selfName, hostName, players, winsByName = {}, lastRoundWinner = null, showStats = false, onLeave, allowCasualMode = false, casualModeOn = false, onCasualToggle, casualModeNames = new Set(), onRename, isClaiming = false, myPick = null, onSuggest }: { code: string; selfName: string; hostName: string | null; players: string[]; winsByName?: Record<string, number>; lastRoundWinner?: string | null; showStats?: boolean; onLeave?: () => void; allowCasualMode?: boolean; casualModeOn?: boolean; onCasualToggle?: () => void; casualModeNames?: Set<string>; onRename?: (newName: string) => void; isClaiming?: boolean; myPick?: string | null; onSuggest?: () => void } = $props()

  // Host row is always rendered (with name or generic "Host"), so always count host as +1
  const playerCount = $derived(players.length + 1)

  // ── Trivia cycling ─────────────────────────────────────────────────────────
  let facts = $state(shuffle([...TRIVIA_FACTS]))
  let factIndex = $state(0)
  let visible = $state(true)
  let triviaInterval: ReturnType<typeof setInterval>
  let triviaTimeout: ReturnType<typeof setTimeout>

  function advanceFact() {
    visible = false
    triviaTimeout = setTimeout(() => {
      factIndex = (factIndex + 1) % facts.length
      if (factIndex === 0) facts = shuffle([...TRIVIA_FACTS])
      visible = true
    }, 400)
  }

  onMount(() => {
    triviaInterval = setInterval(advanceFact, 12000)
  })

  onDestroy(() => {
    clearInterval(triviaInterval)
    clearTimeout(triviaTimeout)
  })
</script>

<div class="waiting-room">
  <!-- Header -->
  <header class="header">
    {#if onLeave}
      <button class="back-btn" onclick={onLeave} aria-label="Leave session"><ArrowLeft size={18} aria-hidden="true" /> Leave</button>
    {:else}
      <div class="header-spacer"></div>
    {/if}
    <RoomCode {code} role="guest" large {onLeave} />
    <div class="header-spacer"></div>
  </header>

  <!-- Vinyl + needle -->
  <VinylWithTonearm />

  <!-- Headline -->
  <h1 class="headline">You're in!</h1>

  <!-- Waiting -->
  <p class="waiting">Waiting for host to start the round…</p>

  {#if onSuggest}<SuggestButton {myPick} onclick={onSuggest} />{/if}

  <!-- Player list -->
  <div class="players-section">
    <h2 class="players-label">Players here ({playerCount})</h2>
    <PlayerList {players} {hostName} {selfName} {winsByName} {lastRoundWinner} {showStats} {casualModeNames} {onRename} {isClaiming} />
  </div>

  <!-- Casual Mode toggle (waiting room) -->
  {#if allowCasualMode}
    <div class="casual-toggle-row">
      <InfoTooltip label="Casual Mode" text="Automatically mark your squares at the end of each song" />
      <span class="casual-label">Casual Mode</span>
      <button
        class="casual-btn"
        class:active={casualModeOn}
        onclick={onCasualToggle}
        aria-pressed={casualModeOn}
      >{casualModeOn ? 'On' : 'Off'}</button>
    </div>
  {/if}

  <!-- Trivia -->
  <p class="fact" class:visible>{facts[factIndex]}</p>
</div>

<style>
  .waiting-room {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-height: 100dvh;
    background: var(--bg);
    color: var(--fg);
    padding: 6rem 1.5rem 3rem;
    box-sizing: border-box;
    gap: 1.5rem;
  }

  .header {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    padding: 8px 12px;
    background: var(--bg);
    border-bottom: var(--rule-thick) solid var(--rule);
    z-index: 10;
  }

  .back-btn {
    background: none;
    border: none;
    color: var(--fg-muted);
    font-size: 0.875rem;
    cursor: pointer;
    padding: 0.25rem 0;
    min-height: 44px;
    text-align: left;
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
  }

  .back-btn:hover { color: var(--fg); }
  .back-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .headline {
    font-family: var(--font-display);
    font-size: 1.75rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: var(--track-display);
    text-align: center;
    margin: 0;
  }

  .waiting {
    font-size: 0.95rem;
    color: var(--fg-muted);
    text-align: center;
    margin: 0;
  }

  .players-section {
    width: 100%;
    max-width: 24rem;
  }

  .players-label {
    font-size: 1rem;
    font-weight: 600;
    color: var(--fg);
    margin: 0 0 12px 0;
    text-align: left;
  }

  .casual-toggle-row {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }

  .casual-label {
    font-size: 14px;
    color: var(--fg-muted);
  }

  .casual-btn {
    padding: 0.35rem 0.9rem;
    min-height: 36px;
    background: var(--bg-2);
    border: var(--rule-thin) solid var(--rule);
    color: var(--fg);
    cursor: pointer;
    font-size: 0.85rem;
  }

  .casual-btn.active {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-fg);
  }
  .casual-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .fact {
    max-width: 24rem;
    min-height: 4.5rem;
    text-align: center;
    font-size: 0.95rem;
    color: var(--fg-muted);
    line-height: 1.5;
    transition: opacity 0.4s;
    opacity: 0;
  }

  @media (prefers-reduced-motion: reduce) {
    .fact { transition: none; }
  }

  .fact.visible { opacity: 1; }
</style>
