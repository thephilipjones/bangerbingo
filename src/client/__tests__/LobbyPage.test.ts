// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/svelte'
import { tick } from 'svelte'
import LobbyPage from '../pages/LobbyPage.svelte'

class FakeWS extends EventTarget {
  static all: FakeWS[] = []
  readyState = 1
  constructor(public url: string) { super(); FakeWS.all.push(this) }
  send() {}
  close() { this.readyState = 3 }
  msg(data: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) })) }
}

beforeEach(() => {
  FakeWS.all = []
  vi.stubGlobal('WebSocket', FakeWS)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([{ code: 'AAAA', host_name: 'Philly' }])))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function settle() {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 0))
    await tick()
  }
}

async function renderLobby(players: string[] = []) {
  const view = render(LobbyPage, { code: 'AAAA', onRoundStarted() {}, onBackToDashboard() {} })
  const ws = FakeWS.all[0]
  ws.dispatchEvent(new Event('open'))
  ws.msg({ type: 'session:connect', players })
  await settle()
  return { ...view, ws }
}

describe('LobbyPage', () => {
  it('connects as the host, with a tab ID and no name', async () => {
    const { ws } = await renderLobby()
    const params = new URL(ws.url).searchParams
    expect(params.get('code')).toBe('AAAA')
    expect(params.get('cid')).toMatch(/^[0-9a-f]{32}$/)
    expect(params.has('name')).toBe(false)
  })

  it('follows a guest rename, leaving no ghost when they leave', async () => {
    const { ws, queryByText } = await renderLobby(['Bob'])
    ws.msg({ type: 'player:renamed', oldName: 'Bob', newName: 'Rob' })
    await settle()
    expect(queryByText('Rob')).toBeTruthy()
    expect(queryByText('Bob')).toBeNull()

    ws.msg({ type: 'player:left', name: 'Rob' })
    await settle()
    expect(queryByText('Rob')).toBeNull()
    expect(queryByText('Bob')).toBeNull()
  })

  it('does not list a renamed guest twice when the new name is already there', async () => {
    const { ws, queryAllByText } = await renderLobby(['Bob', 'Rob'])
    ws.msg({ type: 'player:renamed', oldName: 'Bob', newName: 'Rob' })
    await settle()
    expect(queryAllByText('Rob')).toHaveLength(1)
    expect(queryAllByText('Bob')).toHaveLength(0)
  })

  it('updates the host name on a host rename', async () => {
    const { ws, queryByText } = await renderLobby()
    expect(queryByText('Philly')).toBeTruthy()
    ws.msg({ type: 'player:renamed', oldName: 'Philly', newName: 'Phil', isHost: true })
    await settle()
    expect(queryByText('Phil')).toBeTruthy()
    expect(queryByText('Philly')).toBeNull()
  })

  it('hides the Spotify banner on auth:restored', async () => {
    const { ws, queryByText } = await renderLobby()
    ws.msg({ type: 'auth:degraded' })
    await settle()
    expect(queryByText(/Spotify session degraded/)).toBeTruthy()
    ws.msg({ type: 'auth:restored' })
    await settle()
    expect(queryByText(/Spotify session degraded/)).toBeNull()
  })

  it('shows the Spotify banner again after it was dismissed', async () => {
    const { ws, queryByText, getByRole } = await renderLobby()
    ws.msg({ type: 'auth:degraded' })
    await settle()
    await fireEvent.click(getByRole('button', { name: 'Dismiss' }))
    expect(queryByText(/Spotify session degraded/)).toBeNull()
    ws.msg({ type: 'auth:degraded' })
    await settle()
    expect(queryByText(/Spotify session degraded/)).toBeTruthy()
  })
})
