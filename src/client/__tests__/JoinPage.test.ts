// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/svelte'
import JoinPage from '../pages/JoinPage.svelte'

class FakeWS {
  static all: FakeWS[] = []
  onclose: ((e: { code: number }) => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  constructor(public url: string) { FakeWS.all.push(this) }
  close() {}
  msg(data: unknown) { this.onmessage?.({ data: JSON.stringify(data) }) }
}

beforeEach(() => {
  FakeWS.all = []
  localStorage.clear()
  vi.stubGlobal('WebSocket', FakeWS)
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('JoinPage', () => {
  it('joins, stores and reports the name without surrounding spaces', async () => {
    const onJoined = vi.fn()
    const { getByLabelText, getByRole } = render(JoinPage, { prefillCode: 'AAAA', onJoined, onHostLogin() {} })
    const setItem = vi.spyOn(Storage.prototype, 'setItem')

    await fireEvent.input(getByLabelText('Your name'), { target: { value: ' Bob ' } })
    await fireEvent.click(getByRole('button', { name: "I'm in" }))
    FakeWS.all[0].msg({ type: 'session:connect', role: 'guest', players: ['Bob'] })

    expect(new URL(FakeWS.all[0].url).searchParams.get('name')).toBe('Bob')
    expect(onJoined.mock.calls[0][0]).toBe('Bob')
    expect(setItem.mock.calls.map((c) => c[1])).toContain('Bob')
    setItem.mockRestore()
  })
})
