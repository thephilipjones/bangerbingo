// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/svelte'
import { tick } from 'svelte'
import App from '../App.svelte'

class FakeWS extends EventTarget {
  static OPEN = 1
  static all: FakeWS[] = []
  readyState = 1
  onclose: ((e: { code: number }) => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  constructor(public url: string) { super(); FakeWS.all.push(this) }
  send() {}
  close() { this.readyState = 3 }
  msg(data: unknown) {
    const event = new MessageEvent('message', { data: JSON.stringify(data) })
    this.onmessage?.(event)
    this.dispatchEvent(event)
  }
}

beforeEach(() => {
  FakeWS.all = []
  localStorage.clear()
  localStorage.setItem('bangerbingo.guestName', 'Bob')
  history.replaceState(null, '', '/AAAA')
  vi.stubGlobal('WebSocket', FakeWS)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  history.replaceState(null, '', '/')
})

async function settle() {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 0))
    await tick()
  }
}

const codeField = (view: { getByLabelText: (text: string) => HTMLElement }) => view.getByLabelText('Room code') as HTMLInputElement

async function enterRoom() {
  const view = render(App)
  await settle()
  FakeWS.all[0].msg({ type: 'session:connect', role: 'guest', players: ['Bob'] })
  await settle()
  return view
}

describe('after a guest leaves', () => {
  it('keeps the name and code filled in, and rejoins only when asked', async () => {
    const view = await enterRoom()
    await fireEvent.click(view.getByRole('button', { name: 'Leave session' }))
    await settle()
    expect(window.location.pathname).toBe('/')
    expect(codeField(view).value).toBe('AAAA')
    expect(FakeWS.all).toHaveLength(1)

    await fireEvent.click(view.getByRole('button', { name: "I'm in" }))
    expect(FakeWS.all).toHaveLength(2)
    expect(new URL(FakeWS.all[1].url).searchParams.get('code')).toBe('AAAA')
  })

  it('drops the code when the host deleted the room', async () => {
    const view = await enterRoom()
    vi.useFakeTimers()
    FakeWS.all[0].msg({ type: 'session:end' })
    await vi.advanceTimersByTimeAsync(2500)
    expect(codeField(view).value).toBe('')
  })
})

describe('a link to an old room', () => {
  async function openDeadLink() {
    const view = render(App)
    await settle()
    FakeWS.all[0].onclose?.({ code: 4004 })
    await settle()
    expect(view.getByText('Room not found')).toBeTruthy()
    return view
  }

  it('lets another code be typed over it', async () => {
    const view = await openDeadLink()
    await fireEvent.input(codeField(view), { target: { value: 'bbbb' } })
    expect(window.location.pathname).toBe('/')
    await fireEvent.click(view.getByRole('button', { name: "I'm in" }))
    expect(new URL(FakeWS.all[1].url).searchParams.get('code')).toBe('BBBB')
  })

  it.each(['Clear room code', 'Home'])('is cleared by "%s"', async (name) => {
    const view = await openDeadLink()
    await fireEvent.click(view.getByRole('button', { name }))
    expect(codeField(view).value).toBe('')
    expect(window.location.pathname).toBe('/')
    expect(view.queryByText('Room not found')).toBeNull()
  })
})
