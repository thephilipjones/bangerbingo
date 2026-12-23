import type { StoredPlaylist } from './playlists.ts'

/** A player's pick for what to play next, as sent by the server (oldest first). */
export interface Suggestion extends StoredPlaylist {
  playerName: string
}

export interface SuggestedPlaylist extends StoredPlaylist {
  players: string[]
}

/** One entry per playlist: most players first, then whoever has waited longest. */
export function rankSuggestions(suggestions: Suggestion[]): SuggestedPlaylist[] {
  const byId = new Map<string, SuggestedPlaylist>()
  for (const { playerName, playlistId, name, description } of suggestions) {
    const entry = byId.get(playlistId)
    if (entry) entry.players.push(playerName)
    else byId.set(playlistId, { playlistId, name, description, players: [playerName] })
  }
  return [...byId.values()].sort((a, b) => b.players.length - a.players.length)
}

export function playersFor(suggestions: Suggestion[], playlistId: string): string[] {
  return suggestions.filter((s) => s.playlistId === playlistId).map((s) => s.playerName)
}

const letters = (name: string) => Array.from(name.trim())

/** First initial, or two letters when someone beside them shares it. */
export function initialsFor(name: string, group: string[]): string {
  const [first = '?', second = ''] = letters(name)
  const shared = group.some((other) => other !== name && letters(other)[0]?.toUpperCase() === first.toUpperCase())
  return first.toUpperCase() + (shared ? second.toLowerCase() : '')
}

const AVATAR_COLORS = 8

/** Fixed per name, so a player keeps one color on every screen. */
export function avatarColor(name: string): string {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return `var(--avatar-${hash % AVATAR_COLORS})`
}

const MAX_CIRCLES = 4

/** Four circles at most; a bigger group shows three and a count. */
export function visibleCircles(players: string[]): { shown: string[]; extra: number } {
  if (players.length <= MAX_CIRCLES) return { shown: players, extra: 0 }
  return { shown: players.slice(0, MAX_CIRCLES - 1), extra: players.length - (MAX_CIRCLES - 1) }
}
