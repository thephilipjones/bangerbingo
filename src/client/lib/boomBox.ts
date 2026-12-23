/**
 * The page is a sheet. Someone behind it carries a boom box: they walk up to one
 * spot, faint rings pulse out of it like a speaker cone, once per beat, and they
 * wander off. After a good stretch of nothing they turn up somewhere else.
 *
 * Distances are in units of the viewport diagonal and times in seconds, so the
 * motion looks the same on a phone and a laptop.
 */
export interface Visit {
  /** Where they are at the closest point, as fractions of the width and height. */
  x: number
  y: number
  /** Direction they walk in, radians. */
  heading: number
  /** How close they get, 0 to 1. */
  level: number
  /** Seconds of quiet first. */
  wait: number
  /** Seconds from first hearing them to losing them. */
  length: number
  /** Rings per second. Fixed for the visit: changing it would make rings jump. */
  pulse: number
}

const SPEED = 0.11
const WALK = 0.1
/** Stands in when nobody knows the song's tempo. */
export const DEFAULT_BPM = 100

type Rand = () => number
const between = (rand: Rand, lo: number, hi: number) => lo + rand() * (hi - lo)

/** Very fast songs pulse on every other beat and very slow ones on the half beat. */
export function pulseRate(bpm: number | null): number {
  let b = bpm && bpm > 0 && Number.isFinite(bpm) ? bpm : DEFAULT_BPM
  while (b > 150) b /= 2
  while (b < 70) b *= 2
  return b / 60
}

export function nextVisit(prev: Visit | null, bpm: number | null, rand: Rand = Math.random): Visit {
  let x = 0
  let y = 0
  // Turn up somewhere clearly different from last time.
  for (let i = 0; i < 12; i++) {
    x = between(rand, 0.05, 0.95)
    y = between(rand, 0.12, 0.95)
    if (!prev || Math.hypot(x - prev.x, y - prev.y) > 0.45) break
  }
  return {
    x,
    y,
    heading: between(rand, 0, Math.PI * 2),
    level: between(rand, 0.4, 1),
    wait: between(rand, 3, 12),
    length: between(rand, 9, 15),
    pulse: pulseRate(bpm),
  }
}

function reach(v: Visit): number {
  return 0.13 + 0.13 * v.level
}

/** Rings keep travelling after the walker has gone, so allow them time to die away. */
export function visitDuration(v: Visit): number {
  return v.wait + v.length + (reach(v) * 2) / SPEED
}

/** How loud it is at the sheet, `t` seconds into the visit: a long swell and fade. */
export function loudness(v: Visit, t: number): number {
  const at = (t - v.wait) / v.length
  return at <= 0 || at >= 1 ? 0 : v.level * Math.sin(Math.PI * at) ** 2
}

// Everything but the walker's position and the light depends only on distance, so
// each frame works out one radius of the sheet and spins it round.
const STEPS = 500
const LIMIT = 1.3
const glow = new Float32Array(STEPS + 2)
const edge = new Float32Array(STEPS + 2)

/**
 * Fills `out` (cols × rows) with how much each point of the sheet catches the
 * light, 0 to about 1. Never negative: a soft glow that the rings rise and dip
 * within, rather than separate light and dark bands.
 */
export function sheetGlow(v: Visit, t: number, out: Float32Array, cols: number, rows: number): void {
  if (t <= v.wait) {
    out.fill(0)
    return
  }
  const diag = Math.hypot(cols, rows)
  const step = WALK * (Math.min(1, (t - v.wait) / v.length) - 0.5)
  const sx = (v.x * cols) / diag + Math.cos(v.heading) * step
  const sy = (v.y * rows) / diag + Math.sin(v.heading) * step
  const r2 = reach(v) ** 2

  for (let k = 0; k < glow.length; k++) {
    const r = (k / STEPS) * LIMIT
    const heard = t - r / SPEED
    const strength = loudness(v, heard) * Math.exp((-r * r) / r2)
    const phase = 2 * Math.PI * v.pulse * (heard - v.wait)
    glow[k] = strength * (0.5 + 0.32 * Math.cos(phase))
    // Light from the upper left catches the near side of each ring. Fades to
    // nothing at the centre, where there is no side.
    edge[k] = strength * 0.18 * Math.sin(phase) * Math.min(1, r / 0.03)
  }

  for (let j = 0, n = 0; j < rows; j++) {
    const dy = j / diag - sy
    for (let i = 0; i < cols; i++, n++) {
      const dx = i / diag - sx
      const r = Math.sqrt(dx * dx + dy * dy)
      const at = Math.min(STEPS, (r / LIMIT) * STEPS)
      const k = at | 0
      const f = at - k
      const facing = r > 0 ? (dx * 0.6 + dy * 0.8) / r : 0
      out[n] = glow[k] + (glow[k + 1] - glow[k]) * f + facing * (edge[k] + (edge[k + 1] - edge[k]) * f)
    }
  }
}
