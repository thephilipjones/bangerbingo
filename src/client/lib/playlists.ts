export interface StoredPlaylist {
  playlistId: string
  name: string
  description: string
}

export interface Preset extends StoredPlaylist {
  section?: string
  season?: 'christmas'
}

export interface PlaylistSection {
  title: string
  holiday?: boolean
  playlists: StoredPlaylist[]
}

/** Presets under their headings, with the Christmas ones first in season. */
export function groupPresets(presets: Preset[], christmasSeason: boolean): PlaylistSection[] {
  const sections: PlaylistSection[] = []
  for (const preset of presets) {
    const holiday = christmasSeason && preset.season === 'christmas'
    const title = holiday ? 'Holiday Picks' : (preset.section ?? 'Playlists')
    const section = sections.find((s) => s.title === title)
    if (section) section.playlists.push(preset)
    else sections.push({ title, holiday, playlists: [preset] })
  }
  return sections.sort((a, b) => Number(b.holiday) - Number(a.holiday))
}
