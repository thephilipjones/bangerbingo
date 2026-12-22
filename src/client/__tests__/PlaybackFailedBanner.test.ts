// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte'
import PlaybackFailedBanner from '../components/PlaybackFailedBanner.svelte'

afterEach(cleanup)

describe('PlaybackFailedBanner', () => {
  it.each([
    ['pause', /music may still be playing/],
    ['play', /song may not be playing/],
  ] as const)('explains a failed %s', (action, text) => {
    render(PlaybackFailedBanner, { props: { action, onRetry: vi.fn() } })
    expect(screen.getByRole('alert').textContent).toMatch(text)
  })

  it('retries on click', async () => {
    const onRetry = vi.fn()
    render(PlaybackFailedBanner, { props: { action: 'pause', onRetry } })
    await fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })
})
