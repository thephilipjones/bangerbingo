import { broadcast, roomSockets, type RoomState } from './ws.ts'
import { withFreshToken } from './auth.ts'
import { getHostById } from './db.ts'
import { PRESETS } from './music/presets.ts'
import { getPlaylistMeta, getPlaylistTracks, InsufficientTracksError, SpotifyApiError } from './music/spotify.ts'

// A guest's pick for what to play next. One per guest, advisory: the host decides.
export interface PlaylistSuggestion {
  playlistId: string
  name: string
  description: string
}

// How long a guest who dropped off keeps their pick. Phones sleep and reconnect
// all the time, but a pick from someone who went home shouldn't linger.
export const SUGGESTION_GRACE_MS = 10 * 60_000

// Looking up a pasted link uses the host's Spotify account, so cap it per room.
const LOOKUPS_PER_MINUTE = 20
const lookupTimes = new WeakMap<RoomState, number[]>()

function takeLookup(room: RoomState): boolean {
  const now = Date.now()
  const recent = (lookupTimes.get(room) ?? []).filter((t) => now - t < 60_000)
  if (recent.length >= LOOKUPS_PER_MINUTE) return false
  lookupTimes.set(room, [...recent, now])
  return true
}

// Oldest pick first, which is how ties are broken for the host.
export function suggestionsMessage(room: RoomState): object {
  return {
    type: 'suggestions:updated',
    suggestions: Array.from(room.suggestions ?? [], ([playerName, s]) => ({ playerName, ...s })),
  }
}

export function setSuggestion(code: string, room: RoomState, playerName: string, suggestion: PlaylistSuggestion): void {
  room.suggestions ??= new Map()
  room.suggestions.delete(playerName) // a changed pick goes to the back of the line
  room.suggestions.set(playerName, suggestion)
  broadcast(code, suggestionsMessage(room))
}

export function clearSuggestion(code: string, room: RoomState, playerName: string): void {
  if (room.suggestions?.delete(playerName)) broadcast(code, suggestionsMessage(room))
}

export function expireSuggestionIfGone(code: string, room: RoomState, playerName: string): void {
  if (!room.suggestions?.has(playerName)) return
  setTimeout(() => {
    if (roomSockets.get(code) === room && !room.guests.has(playerName)) clearSuggestion(code, room, playerName)
  }, SUGGESTION_GRACE_MS).unref()
}

export function renameSuggestion(code: string, room: RoomState, oldName: string, newName: string): void {
  if (!room.suggestions?.has(oldName)) return
  room.suggestions = new Map(
    Array.from(room.suggestions)
      .filter(([name]) => name !== newName)
      .map(([name, s]) => [name === oldName ? newName : name, s]),
  )
  broadcast(code, suggestionsMessage(room))
}

// Everyone who picked this playlist got their wish, so they can pick again.
export function clearPlayedSuggestions(code: string, room: RoomState, playlistId: string): void {
  const granted = Array.from(room.suggestions ?? []).filter(([, s]) => s.playlistId === playlistId)
  if (granted.length === 0) return
  for (const [name] of granted) room.suggestions!.delete(name)
  broadcast(code, suggestionsMessage(room))
}

export function knownPlaylistName(room: RoomState, playlistId: string): string | undefined {
  return PRESETS.find((p) => p.playlistId === playlistId)?.name
    ?? Array.from(room.suggestions?.values() ?? []).find((s) => s.playlistId === playlistId)?.name
}

export type ResolvedSuggestion = { suggestion: PlaylistSuggestion } | { error: string }

export function presetSuggestion(playlistId: string): PlaylistSuggestion | undefined {
  const preset = PRESETS.find((p) => p.playlistId === playlistId)
  return preset && { playlistId, name: preset.name, description: preset.description }
}

// Check a pasted playlist now, so the host never taps one that can't start a round.
export async function lookUpSuggestion(room: RoomState, playlistId: string): Promise<ResolvedSuggestion> {
  const unavailable = { error: "Couldn't check that link right now. Try again, or pick from the list." }
  if (!takeLookup(room)) return { error: 'Too many links at once. Try again in a minute.' }
  try {
    const host = getHostById(room.hostUserId)
    const freshHost = host && await withFreshToken(host)
    if (!freshHost) return unavailable
    const [tracks, meta] = await Promise.all([
      getPlaylistTracks(playlistId, freshHost.access_token, 'top'),
      getPlaylistMeta(playlistId, freshHost.access_token),
    ])
    return { suggestion: { playlistId, name: meta.name, description: `${meta.trackCount || tracks.length} songs` } }
  } catch (err) {
    if (err instanceof InsufficientTracksError) return { error: 'That playlist is too short. Bingo needs at least 25 different songs.' }
    if (err instanceof SpotifyApiError && [401, 403, 404].includes(err.status))
      return { error: "Couldn't open that playlist. It has to be public, and Spotify's own playlists don't work." }
    return unavailable
  }
}
