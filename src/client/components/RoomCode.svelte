<script lang="ts">
  import { QrCode } from 'phosphor-svelte'
  import Logo from '../lib/components/Logo.svelte'
  import InviteSheet from './InviteSheet.svelte'

  let { code, role, large = false, onLeave }: {
    code: string
    role: 'host' | 'guest'
    /** For the lobby and waiting room, where inviting people is the point. */
    large?: boolean
    onLeave?: () => void
  } = $props()

  let open = $state(false)
</script>

<button
  class="room-code"
  class:large
  type="button"
  aria-label="Room {code}, invite players"
  aria-haspopup="dialog"
  onclick={() => { open = true }}
>
  <Logo size={large ? 24 : 18} variant="mark-only" title="BangerBingo" />
  <span class="slash" aria-hidden="true">/</span>
  <span>{code}</span>
  {#if large}<QrCode size={22} aria-hidden="true" />{/if}
</button>

{#if open}
  <InviteSheet {code} {role} {onLeave} onClose={() => { open = false }} />
{/if}

<style>
  .room-code {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-width: 44px;
    min-height: 44px;
    padding: 6px 12px;
    color: var(--fg);
    font-family: var(--font-mono);
    font-size: 15px;
    font-weight: 700;
    letter-spacing: 0.1em;
    white-space: nowrap;
  }
  .room-code.large { font-size: 22px; padding: 6px; }
  .room-code:hover { color: var(--accent); }
  .room-code:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .slash {
    color: var(--fg-muted);
    font-weight: 400;
    letter-spacing: 0;
  }

  @media (max-width: 380px) {
    .room-code { padding: 6px; }
    .room-code.large { gap: 6px; font-size: 20px; padding: 6px 0; }
  }
</style>
