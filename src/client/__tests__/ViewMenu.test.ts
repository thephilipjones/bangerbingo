// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/svelte'
import ViewMenu from '../components/ViewMenu.svelte'
import CornerGhosts from '../components/CornerGhosts.svelte'
import { readViewPrefs, viewPrefs } from '../lib/viewPrefs.svelte.ts'

beforeEach(() => {
  localStorage.clear()
  viewPrefs.ghosts = true
  viewPrefs.boomBox = true
})
afterEach(cleanup)

describe('ViewMenu', () => {
  it('switches the ghosts off on the card and remembers it', async () => {
    const card = render(CornerGhosts, { playing: true })
    const { getByRole } = render(ViewMenu)
    expect(card.container.querySelector('.playing')).not.toBeNull()

    await fireEvent.click(getByRole('button', { name: 'View options' }))
    const ghosts = getByRole('switch', { name: 'Corner ghosts' })
    await fireEvent.click(ghosts)

    expect(ghosts.getAttribute('aria-checked')).toBe('false')
    expect(card.container.querySelector('.playing')).toBeNull()
    expect(readViewPrefs()).toEqual({ ghosts: false, boomBox: true })
  })

  it('closes on Escape and on a tap outside', async () => {
    const { getByRole, queryByRole } = render(ViewMenu)
    const trigger = getByRole('button', { name: 'View options' })
    await fireEvent.click(trigger)
    await fireEvent.keyDown(document, { key: 'Escape' })
    expect(queryByRole('switch', { name: 'Boom box' })).toBeNull()
    await fireEvent.click(trigger)
    await fireEvent.pointerDown(document.body)
    expect(queryByRole('switch', { name: 'Boom box' })).toBeNull()
  })

  it('falls back to on when saved prefs are unreadable', () => {
    localStorage.setItem('bb:view-prefs', '{nope')
    expect(readViewPrefs()).toEqual({ ghosts: true, boomBox: true })
  })
})
