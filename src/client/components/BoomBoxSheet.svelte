<script lang="ts">
  import { onDestroy } from 'svelte'
  import { nextVisit, pulseRate, sheetGlow, visitDuration, type Visit } from '../lib/boomBox.ts'
  import { getTheme } from '../lib/theme.ts'
  import { viewPrefs } from '../lib/viewPrefs.svelte.ts'

  let { playing = false, bpm = null }: {
    playing?: boolean
    /** The song's tempo, or null when unknown. */
    bpm?: number | null
  } = $props()

  const FRAME_MS = 1000 / 30
  const FADE_S = 1.2
  /** Peak opacity out of 255. Meant to be noticed now and then, not watched. */
  const DARK_STRENGTH = 42
  const LIGHT_STRENGTH = 26

  // Drawn small and stretched: the blur is free and suits cloth.
  let canvas = $state<HTMLCanvasElement | null>(null)
  const on = $derived(playing && viewPrefs.boomBox)

  let ctx: CanvasRenderingContext2D | null = null
  let image: ImageData | null = null
  let glow = new Float32Array(0)
  let grain = new Float32Array(0)
  let visit: Visit | null = null
  let visitTime = 0
  let volume = 0
  let last = 0
  let raf = 0

  function fit(el: HTMLCanvasElement) {
    const w = el.clientWidth
    const h = el.clientHeight
    const cell = Math.max(4, Math.hypot(w, h) / 220)
    const cols = Math.max(2, Math.ceil(w / cell))
    const rows = Math.max(2, Math.ceil(h / cell))
    if (image && image.width === cols && image.height === rows) return
    el.width = cols
    el.height = rows
    image = ctx!.createImageData(cols, rows)
    glow = new Float32Array(cols * rows)
    grain = Float32Array.from(glow, () => Math.random() - 0.5)
  }

  function draw(v: Visit) {
    if (!ctx || !image) return
    const { width: cols, height: rows, data } = image
    sheetGlow(v, visitTime, glow, cols, rows)
    // One warm tone per theme: paper light on ink, ink shadow on paper.
    const dark = getTheme() === 'dark'
    const [r, g, b] = dark ? [239, 235, 228] : [17, 17, 17]
    const strength = (dark ? DARK_STRENGTH : LIGHT_STRENGTH) * volume
    for (let n = 0, p = 0; n < glow.length; n++, p += 4) {
      data[p] = r
      data[p + 1] = g
      data[p + 2] = b
      // The grain breaks up the visible steps a gradient this faint would have.
      data[p + 3] = glow[n] > 0.002 ? glow[n] * strength + grain[n] : 0
    }
    ctx.putImageData(image, 0, 0)
  }

  function frame(now: number) {
    raf = requestAnimationFrame(frame)
    if (now - last < FRAME_MS - 2 || !canvas) return
    // A tab that was in the background picks up where it left off.
    const dt = Math.min(0.1, (now - last) / 1000)
    last = now
    // A new tempo means a new song: let this visit fade and start again.
    const stale = visit !== null && visit.pulse !== pulseRate(bpm)
    volume = Math.min(1, Math.max(0, volume + (on && !stale ? dt : -dt) / FADE_S))
    if (!on && volume === 0) {
      ctx?.clearRect(0, 0, canvas.width, canvas.height)
      visit = null
      stop()
      return
    }
    visitTime += dt
    if (!visit || (stale && volume === 0) || visitTime > visitDuration(visit)) {
      visit = nextVisit(visit, bpm)
      visitTime = 0
    }
    fit(canvas)
    draw(visit)
  }

  function stop() {
    cancelAnimationFrame(raf)
    raf = 0
  }

  $effect(() => {
    if (!on || !canvas || raf) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    ctx ??= canvas.getContext('2d')
    if (!ctx) return
    last = performance.now()
    raf = requestAnimationFrame(frame)
  })

  onDestroy(stop)
</script>

<canvas bind:this={canvas} class="sheet" aria-hidden="true"></canvas>

<style>
  /* Behind the page, in front of the body background. */
  .sheet {
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100vh;
    height: 100lvh;
    z-index: -1;
    pointer-events: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .sheet { display: none; }
  }
</style>
