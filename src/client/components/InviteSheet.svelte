<script lang="ts">
  import { onMount, onDestroy } from 'svelte'
  import { X, Copy, Check, Link, Export, SignOut } from 'phosphor-svelte'
  import { copyRoomCode } from '../lib/ws.ts'
  import { qrPath, roomUrl } from '../lib/invite.ts'

  let { code, role, onClose, onLeave }: {
    code: string
    role: 'host' | 'guest'
    onClose: () => void
    /** Host: back to the session list. Guest: out of the room. */
    onLeave?: () => void
  } = $props()

  const url = $derived(roomUrl(code))
  const qr = $derived(qrPath(url))

  // Phones get their share sheet; on a computer copying is what people want.
  const canShare = typeof navigator.share === 'function'
    && (window.matchMedia?.('(pointer: coarse)').matches ?? false)

  let dialogEl = $state<HTMLDialogElement | null>(null)
  let copied = $state<'code' | 'link' | null>(null)
  let copyTimer: ReturnType<typeof setTimeout> | undefined

  // A modal <dialog> sits above every overlay and header, whatever their z-index.
  onMount(() => dialogEl?.showModal())
  onDestroy(() => clearTimeout(copyTimer))

  async function copy(what: 'code' | 'link') {
    try {
      if (what === 'code') await copyRoomCode(code)
      else await navigator.clipboard.writeText(url)
      copied = what
      clearTimeout(copyTimer)
      copyTimer = setTimeout(() => { copied = null }, 1500)
    } catch {
      // clipboard unavailable — the code and address are still on screen
    }
  }

  async function handleLink() {
    if (!canShare) return copy('link')
    try {
      await navigator.share({ title: 'BangerBingo', url })
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) await copy('link')
    }
  }

  // The browser closes the dialog itself; keep Escape from also closing an overlay underneath.
  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') e.stopPropagation()
  }
</script>

<svelte:window onkeydowncapture={handleKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog
  bind:this={dialogEl}
  aria-label="Invite players"
  onclose={onClose}
  onclick={(e) => { if (e.target === dialogEl) dialogEl?.close() }}
>
  <div class="content">
    <header>
      <h2>Invite players</h2>
      <button class="close-btn" type="button" onclick={() => dialogEl?.close()} aria-label="Close invite"><X size={16} weight="bold" aria-hidden="true" /></button>
    </header>

    <div class="body">
      <svg class="qr" viewBox="0 0 {qr.size} {qr.size}" shape-rendering="crispEdges" role="img" aria-label="QR code to join room {code}">
        <path d={qr.path} />
      </svg>
      <p class="hint">Scan to join, or go to <strong>{window.location.host}</strong> and enter</p>

      <button class="code" type="button" onclick={() => copy('code')} aria-label="Copy room code {code}">
        <span>{code}</span>
        {#if copied === 'code'}<Check size={24} weight="bold" aria-hidden="true" />{:else}<Copy size={24} aria-hidden="true" />{/if}
      </button>

      <button class="link" type="button" onclick={handleLink}>
        {#if copied === 'link'}
          <Check size={18} weight="bold" aria-hidden="true" /> Link copied
        {:else if canShare}
          <Export size={18} aria-hidden="true" /> Share link
        {:else}
          <Link size={18} aria-hidden="true" /> Copy link
        {/if}
      </button>
      <span class="sr-only" role="status">{copied === 'code' ? 'Room code copied' : copied === 'link' ? 'Link copied' : ''}</span>
    </div>

    {#if onLeave}
      <button class="leave" type="button" onclick={onLeave}>
        <SignOut size={20} aria-hidden="true" />
        <span>
          <span class="leave-label">{role === 'host' ? 'Back to sessions' : 'Leave this room'}</span>
          <span class="leave-hint">{role === 'host' ? 'The room stays open for you to come back to' : 'Come back any time with the same name'}</span>
        </span>
      </button>
    {/if}
  </div>
</dialog>

<style>
  dialog {
    width: 100%;
    max-width: 100%;
    max-height: 92dvh;
    margin: auto 0 0;
    overflow-y: auto;
    background: var(--bg);
    color: var(--fg);
    border: 0;
    border-top: var(--rule-thick) solid var(--rule);
  }
  dialog::backdrop { background: rgba(0, 0, 0, 0.6); }

  .content { padding-bottom: env(safe-area-inset-bottom); }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 8px 8px 16px;
    border-bottom: var(--rule-thin) solid var(--rule);
  }
  h2 { font-size: 16px; font-weight: 700; }

  .close-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    color: var(--fg-muted);
  }
  .close-btn:hover { color: var(--fg); }

  .body {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-4);
  }

  /* Dark on light in both themes: some scanners can't read it inverted. */
  .qr {
    width: min(240px, 33dvh);
    height: auto;
    background: #fff;
  }
  .qr path { fill: #000; }

  .hint {
    font-size: 14px;
    line-height: 1.4;
    text-align: center;
    color: var(--fg-muted);
  }
  .hint strong { color: var(--fg); overflow-wrap: anywhere; }

  .code {
    display: inline-flex;
    align-items: center;
    gap: var(--space-3);
    min-height: 52px;
    padding: 0 var(--space-4);
    font-family: var(--font-mono);
    font-size: 2.25rem;
    font-weight: 700;
    line-height: 1;
    letter-spacing: 0.1em;
  }
  .code:hover { color: var(--accent); }

  .link {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    width: 100%;
    max-width: 240px;
    min-height: 48px;
    border: var(--rule-thin) solid var(--rule);
    font-size: 15px;
    font-weight: 600;
  }
  .link:hover { background: var(--fg); color: var(--bg); }

  .leave {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    width: 100%;
    min-height: 60px;
    padding: var(--space-2) var(--space-4);
    text-align: left;
    border-top: var(--rule-thin) solid var(--rule);
  }
  .leave:hover { background: var(--bg-2); }
  .leave-label, .leave-hint { display: block; line-height: 1.35; }
  .leave-label { font-size: 15px; font-weight: 600; }
  .leave-hint { font-size: 12px; color: var(--fg-muted); }

  button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }

  @media (min-width: 768px) {
    dialog {
      width: 380px;
      margin: auto;
      border: var(--rule-thick) solid var(--rule);
      box-shadow: var(--shadow-overlay);
    }
    /* Big enough to scan off a laptop from across the table. */
    .qr { width: min(320px, 45dvh); }
    .link { max-width: 320px; }
  }
</style>
