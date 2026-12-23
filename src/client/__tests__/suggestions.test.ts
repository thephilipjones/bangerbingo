import { describe, it, expect } from 'vitest'
import { avatarColor, initialsFor, rankSuggestions, visibleCircles, type Suggestion } from '../lib/suggestions.ts'

const pick = (playerName: string, playlistId: string): Suggestion => ({ playerName, playlistId, name: playlistId, description: '' })

describe('rankSuggestions', () => {
  it('puts the most-wanted playlist first and breaks ties by who asked first', () => {
    const ranked = rankSuggestions([pick('Ann', 'rock'), pick('Bo', 'disco'), pick('Cy', 'pop'), pick('Di', 'pop')])
    expect(ranked.map((r) => [r.playlistId, r.players])).toEqual([['pop', ['Cy', 'Di']], ['rock', ['Ann']], ['disco', ['Bo']]])
  })
})

describe('initialsFor', () => {
  it('uses one letter, or two when someone in the group shares it', () => {
    expect(initialsFor('sam', ['sam', 'Alex'])).toBe('S')
    expect(initialsFor('sam', ['sam', 'Steve'])).toBe('Sa')
  })
  it('keeps an emoji whole', () => {
    expect(initialsFor('🎸 Joe', ['🎸 Joe'])).toBe('🎸')
  })
})

describe('visibleCircles', () => {
  it('shows up to four, then three and a count', () => {
    expect(visibleCircles(['a', 'b', 'c', 'd'])).toEqual({ shown: ['a', 'b', 'c', 'd'], extra: 0 })
    expect(visibleCircles(['a', 'b', 'c', 'd', 'e'])).toEqual({ shown: ['a', 'b', 'c'], extra: 2 })
  })
})

it('avatarColor is stable for a name', () => {
  expect(avatarColor('Sam')).toBe(avatarColor('Sam'))
  expect(avatarColor('Sam')).toMatch(/^var\(--avatar-[0-7]\)$/)
})
