// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/svelte'
import RoomCode from '../components/RoomCode.svelte'
import { qrPath, roomUrl } from '../lib/invite.ts'

let writeText: ReturnType<typeof vi.fn>
let coarse: boolean

beforeEach(() => {
  coarse = false
  writeText = vi.fn(async () => {})
  vi.stubGlobal('matchMedia', () => ({ matches: coarse }))
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  // jsdom has no modal dialogs
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
    this.dispatchEvent(new Event('close'))
  }
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete (navigator as { share?: unknown }).share
})

async function openSheet(props: { role?: 'host' | 'guest'; onLeave?: () => void } = {}) {
  const view = render(RoomCode, { code: 'XYZZ', role: 'guest', ...props })
  await fireEvent.click(view.getByRole('button', { name: /invite players/i }))
  return view
}

describe('invite sheet', () => {
  it('shows a QR code and copies the bare room code', async () => {
    const { getByRole, findByText } = await openSheet()
    expect(getByRole('img', { name: 'QR code to join room XYZZ' })).toBeTruthy()
    await fireEvent.click(getByRole('button', { name: 'Copy room code XYZZ' }))
    expect(writeText).toHaveBeenCalledWith('XYZZ')
    expect(await findByText('Room code copied')).toBeTruthy()
  })

  it('copies the prefilled join link on a computer', async () => {
    const { getByRole } = await openSheet()
    await fireEvent.click(getByRole('button', { name: 'Copy link' }))
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/XYZZ`)
  })

  it('opens the share sheet on a phone, and stays quiet when it is dismissed', async () => {
    coarse = true
    const share = vi.fn(async () => { throw new DOMException('dismissed', 'AbortError') })
    Object.defineProperty(navigator, 'share', { value: share, configurable: true })
    const { getByRole } = await openSheet()
    await fireEvent.click(getByRole('button', { name: 'Share link' }))
    expect(share).toHaveBeenCalledWith({ title: 'BangerBingo', url: `${window.location.origin}/XYZZ` })
    expect(writeText).not.toHaveBeenCalled()
  })

  it('offers each role its own way out', async () => {
    const onLeave = vi.fn()
    const guest = await openSheet({ onLeave })
    await fireEvent.click(guest.getByRole('button', { name: /Leave this room/ }))
    expect(onLeave).toHaveBeenCalledOnce()
    cleanup()
    const host = await openSheet({ role: 'host', onLeave })
    expect(host.getByRole('button', { name: /Back to sessions/ })).toBeTruthy()
  })

  it('closes, and keeps Escape from reaching an overlay underneath', async () => {
    const underneath = vi.fn()
    document.addEventListener('keydown', underneath)
    const { getByRole, queryByRole } = await openSheet()
    await fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(underneath).not.toHaveBeenCalled()
    await fireEvent.click(getByRole('button', { name: 'Close invite' }))
    expect(queryByRole('dialog')).toBeNull()
    document.removeEventListener('keydown', underneath)
  })
})

describe('invite helpers', () => {
  it('links to the room', () => {
    expect(roomUrl('XYZZ', 'https://bangerbingo.net')).toBe('https://bangerbingo.net/XYZZ')
  })

  it('leaves the quiet zone scanners need', () => {
    const { path, size } = qrPath('https://bangerbingo.net/XYZZ')
    const xs = [...path.matchAll(/M(\d+) (\d+)/g)].flatMap((m) => [Number(m[1]), Number(m[2])])
    expect(Math.min(...xs)).toBe(4)
    expect(Math.max(...xs)).toBe(size - 5)
  })
})
