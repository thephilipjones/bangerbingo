import { describe, it, expect } from 'vitest'
import { loudness, nextVisit, pulseRate, sheetGlow, visitDuration, type Visit } from '../lib/boomBox.ts'

const visit: Visit = { x: 0.2, y: 0.8, heading: 0, level: 0.8, wait: 4, length: 10, pulse: 2 }
const COLS = 40
const ROWS = 80

function sheetAt(t: number): Float32Array {
  const out = new Float32Array(COLS * ROWS)
  sheetGlow(visit, t, out, COLS, ROWS)
  return out
}

describe('boom box', () => {
  it('waits, gets louder, peaks and fades', () => {
    expect(loudness(visit, 3)).toBe(0)
    expect(loudness(visit, 7)).toBeLessThan(loudness(visit, 9))
    expect(loudness(visit, 9)).toBeCloseTo(visit.level)
    expect(loudness(visit, 11)).toBeLessThan(loudness(visit, 9))
    expect(loudness(visit, 14)).toBe(0)
  })

  it('leaves the sheet flat between visits, so moving spots never jumps', () => {
    expect(Math.max(...sheetAt(4))).toBe(0)
    expect(Math.max(...sheetAt(9))).toBeGreaterThan(0.3)
    expect(Math.max(...sheetAt(visitDuration(visit)))).toBeLessThan(0.02)
  })

  it('only ever adds light', () => {
    for (let t = 4; t < visitDuration(visit); t += 0.37) {
      expect(Math.min(...sheetAt(t))).toBeGreaterThanOrEqual(-1e-6)
    }
  })

  it('pulses at the tempo, kept to a comfortable range', () => {
    expect(pulseRate(120)).toBe(2)
    expect(pulseRate(171)).toBeCloseTo(171 / 120)
    expect(pulseRate(60)).toBe(2)
    for (const unknown of [null, 0, -5, NaN, Infinity]) expect(pulseRate(unknown)).toBeCloseTo(100 / 60)
  })

  it('turns up somewhere else each time', () => {
    let seed = 7
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    let prev = nextVisit(null, 120, rand)
    for (let i = 0; i < 50; i++) {
      const next = nextVisit(prev, 120, rand)
      expect(Math.hypot(next.x - prev.x, next.y - prev.y)).toBeGreaterThan(0.45)
      prev = next
    }
  })
})
