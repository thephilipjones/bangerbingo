const STORAGE_KEY = 'bb:view-prefs'

export interface ViewPrefs {
  /** Grey dots that flicker where the squares meet. */
  ghosts: boolean
  /** Slow ripples across the page background. */
  boomBox: boolean
}

const DEFAULTS: ViewPrefs = { ghosts: true, boomBox: true }

export function readViewPrefs(): ViewPrefs {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<ViewPrefs> | null
    return {
      ghosts: typeof stored?.ghosts === 'boolean' ? stored.ghosts : DEFAULTS.ghosts,
      boomBox: typeof stored?.boomBox === 'boolean' ? stored.boomBox : DEFAULTS.boomBox,
    }
  } catch {
    return { ...DEFAULTS }
  }
}

/** Per-device view choices, shared by the View menu and whatever it switches. */
export const viewPrefs = $state<ViewPrefs>(readViewPrefs())

export function toggleViewPref(key: keyof ViewPrefs): void {
  viewPrefs[key] = !viewPrefs[key]
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(viewPrefs))
  } catch {
    /* best-effort persist */
  }
}
