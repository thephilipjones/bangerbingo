const STORAGE_KEY = 'bangerbingo.clientId'

let memoryId: string | null = null

/** Random ID for this browser tab. It survives a refresh, so the server can tell
 *  this tab coming back from someone else asking for the same name. */
export function getClientId(): string {
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY)
    if (stored) return stored
  } catch { /* storage blocked: the in-memory ID still covers reconnects */ }
  // Not randomUUID(): it is missing on plain-http origins such as a LAN address.
  memoryId ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
  try { sessionStorage.setItem(STORAGE_KEY, memoryId) } catch { /* see above */ }
  return memoryId
}

/** WebSocket URL for a room. Guests pass their name; the host leaves it out. */
export function buildWsUrl(code: string, guestName?: string): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const params = new URLSearchParams({ code, cid: getClientId() })
  if (guestName !== undefined) params.set('name', guestName)
  return `${protocol}//${window.location.host}/ws?${params}`
}
