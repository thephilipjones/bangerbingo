// Node's fetch has no useful overall timeout, so a stalled DNS lookup or
// connection could hold a request open indefinitely. Every Spotify call goes
// through here so it either answers or throws.
export const SPOTIFY_TIMEOUT_MS = 10_000

export function spotifyFetch(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = SPOTIFY_TIMEOUT_MS,
): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs)
  return fetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout })
}
