// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, fireEvent, screen } from '@testing-library/svelte'
import DevicePicker from '../components/DevicePicker.svelte'

const getDevices = vi.fn(async () => ({
  devices: [
    { id: 'sonos-1', name: 'Living Room', type: 'Speaker', is_active: true, is_restricted: false, volume_percent: 60 },
  ],
}))

vi.mock('../lib/api.ts', () => ({
  get getDevices() { return getDevices },
}))

function mount(overrides: Record<string, unknown> = {}) {
  const onClose = vi.fn()
  const onDeviceSelected = vi.fn()
  render(DevicePicker, {
    props: {
      code: 'ABCD',
      activeDeviceId: null,
      incomingError: null,
      onDeviceSelected,
      onClose,
      ...overrides,
    },
  })
  return { onClose, onDeviceSelected }
}

afterEach(() => {
  cleanup()
  getDevices.mockClear()
})

describe('DevicePicker', () => {
  // Regression guard: story 14-5 left the close button bound to a `handleClose`
  // that no longer existed. Dev builds defer the lookup to click time, so only a
  // click exercises it; production builds throw at mount.
  it('every template handler resolves — close button invokes onClose', async () => {
    const { onClose } = mount()
    await fireEvent.click(screen.getByLabelText('Close'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('backdrop click invokes onClose', async () => {
    const { onClose } = mount()
    const backdrop = document.querySelector('.overlay')!
    await fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('selecting a device reports it and closes the sheet', async () => {
    const { onClose, onDeviceSelected } = mount()
    const row = await screen.findByText('Living Room')
    await fireEvent.click(row)
    expect(onDeviceSelected).toHaveBeenCalledWith(expect.objectContaining({ id: 'sonos-1' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('tells the host how to surface a speaker that is asleep', async () => {
    mount()
    await screen.findByText('Living Room')
    // Shown alongside a populated list, not just an empty one: an idle Sonos is
    // absent from Spotify's device list while other devices are present.
    expect(screen.getByText(/Don't see your speaker/i)).toBeTruthy()
  })

  it('Refresh re-fetches the device list', async () => {
    mount()
    await screen.findByText('Living Room')
    getDevices.mockClear()
    await fireEvent.click(screen.getByText('Refresh'))
    expect(getDevices).toHaveBeenCalled()
  })
})
