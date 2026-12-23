// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

beforeEach(() => { sessionStorage.clear(); vi.resetModules() })
afterEach(() => { vi.restoreAllMocks() })
const load = () => import('../lib/wsUrl.ts')

describe('buildWsUrl', () => {
  it('sends name only for guests, and encodes it', async () => {
    const { buildWsUrl } = await load()
    const guest = new URL(buildWsUrl('ABCD', 'Zoë & Al'))
    expect(guest.pathname).toBe('/ws')
    expect(guest.searchParams.get('name')).toBe('Zoë & Al')
    expect(guest.searchParams.get('code')).toBe('ABCD')
    expect(new URL(buildWsUrl('ABCD')).searchParams.has('name')).toBe(false)
  })

  it('keeps the same ID across a refresh of the tab', async () => {
    const before = (await load()).getClientId()
    expect(before).toMatch(/^[0-9a-f]{32}$/)
    vi.resetModules()
    expect((await load()).getClientId()).toBe(before)
  })

  it('still gives a stable ID when storage is blocked', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    const { getClientId } = await load()
    expect(getClientId()).toMatch(/^[0-9a-f]{32}$/)
    expect(getClientId()).toBe(getClientId())
  })
})
