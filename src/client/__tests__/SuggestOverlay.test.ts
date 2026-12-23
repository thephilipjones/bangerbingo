// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/svelte'
import SuggestOverlay from '../components/SuggestOverlay.svelte'

const PRESETS = [
  { name: 'Karaoke Night', description: 'Sing-alongs', playlistId: 'pl_kar', section: 'Crowd-Pleasers' },
  { name: 'Dad Rock', description: 'Classic rock', playlistId: 'pl_dad', section: 'Rock' },
]
const LINK_ID = '1AbCdEfGhIjKlMnOpQrStU'
const suggestion = (playerName: string, playlistId: string, name: string) => ({ playerName, playlistId, name, description: '' })

function open(props = {}) {
  const onSuggest = vi.fn(), onClear = vi.fn(), onClose = vi.fn()
  const view = render(SuggestOverlay, { code: 'ABCD', selfName: 'Sam', suggestions: [], onSuggest, onClear, onClose, ...props })
  return { ...view, onSuggest, onClear, onClose }
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => PRESETS }))
  Element.prototype.animate ??= function () {
    return { cancel() {}, finished: Promise.resolve() } as unknown as Animation
  }
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('SuggestOverlay', () => {
  it('suggests on tap, and takes the pick back on a second tap', async () => {
    const { findByRole, getByText, rerender, onSuggest, onClear } = open()
    const card = await findByRole('button', { name: /Dad Rock/ })
    await fireEvent.click(card)
    expect(onSuggest).toHaveBeenCalledWith('pl_dad')

    await rerender({ suggestions: [suggestion('Sam', 'pl_dad', 'Dad Rock')] })
    expect(card.getAttribute('aria-pressed')).toBe('true')
    expect(getByText('Your pick: Dad Rock')).toBeTruthy()
    await fireEvent.click(card)
    expect(onClear).toHaveBeenCalledOnce()
  })

  it("shows other players' circles without moving the list", async () => {
    const { findByRole, container } = open({ suggestions: [suggestion('Alex', 'pl_dad', 'Dad Rock'), suggestion('Jo', LINK_ID, "Jo's list")] })
    expect(await findByRole('img', { name: 'Suggested by Alex' })).toBeTruthy()
    // Jo's link is for the host; it isn't offered here.
    expect([...container.querySelectorAll('.preset-name')].map((e) => e.textContent)).toEqual(['Karaoke Night', 'Dad Rock'])
  })

  it('sends a pasted link once and lists it when accepted', async () => {
    const { findByText, getByRole, getByText, rerender, onSuggest } = open()
    await findByText('Dad Rock')
    const input = getByRole('searchbox') as HTMLInputElement
    await fireEvent.input(input, { target: { value: `https://open.spotify.com/playlist/${LINK_ID}?si=x` } })
    expect(onSuggest.mock.calls).toEqual([[LINK_ID]])
    expect(getByText('Checking that playlist…')).toBeTruthy()

    await rerender({ suggestions: [suggestion('Sam', LINK_ID, 'Road Trip')] })
    expect(input.value).toBe('')
    expect(getByText('Your link')).toBeTruthy()
    expect(onSuggest).toHaveBeenCalledOnce()
  })

  it('explains a refused link and a link to something else', async () => {
    const { findByText, getByRole, getByText, queryByText, rerender, onSuggest } = open()
    await findByText('Dad Rock')
    const input = getByRole('searchbox')
    await fireEvent.input(input, { target: { value: `https://open.spotify.com/playlist/${LINK_ID}` } })
    await rerender({ linkError: { message: 'It has to be public.' } })
    expect(getByText('It has to be public.')).toBeTruthy()
    expect(queryByText('Checking that playlist…')).toBeNull()

    onSuggest.mockClear()
    await fireEvent.input(input, { target: { value: 'https://open.spotify.com/track/abc' } })
    expect(getByText(/isn't a playlist link/)).toBeTruthy()
    expect(onSuggest).not.toHaveBeenCalled()
  })

  it('filters the list by what is typed', async () => {
    const { findByText, getByRole, queryByText } = open()
    await findByText('Dad Rock')
    await fireEvent.input(getByRole('searchbox'), { target: { value: 'sing' } })
    expect(queryByText('Dad Rock')).toBeNull()
    expect(queryByText('Karaoke Night')).toBeTruthy()
  })
})
