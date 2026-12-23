export interface Preset {
  name: string
  description: string
  playlistId: string
  section: string // heading it is listed under
  season?: 'christmas' // highlighted at the top of the list during that season
}

// All presets must be user-curated (non-Spotify-owned) playlists with ≥50 tracks.
// Owners can edit them at any time, and some pad them with unknown acts, so check the
// first 100 songs (what the 'top' song mix draws from) before adding one.
// Spotify-owned playlists (IDs starting `37i9dQZF1DX…`) are unreachable under the
// Feb 2026 API scope for individual-dev apps.
const SECTIONS: Array<{ title: string; season?: Preset['season']; presets: Array<Omit<Preset, 'section' | 'season'>> }> = [
  {
    title: 'Crowd-Pleasers',
    presets: [
      { name: 'Everyone Knows This', description: '100 of the most recognizable songs ever', playlistId: '50ozhW6x8mS6r64G4Dru0c' },
      { name: 'Karaoke Night', description: 'Sing-alongs from Neil Diamond to Adele', playlistId: '4Q1DQwGHkMTZp2gYhMRiCP' },
      { name: 'Party Floor-Fillers', description: 'Wedding dance floor hits from every era', playlistId: '2jjrgP5K9s9hLE0n19o4LM' },
      { name: 'One-Hit Wonders', description: 'They only needed the one', playlistId: '7zjBdZjF4fw4Ay4Bq2xUCf' },
      { name: 'Disney Sing-Along', description: 'Animated classics old and new', playlistId: '1AnUp3Ggrvd0pb1NqdJLY7' },
      { name: 'Disney Top 100', description: 'Fan-voted hits, movies to Disney Channel', playlistId: '5NtjgKz4doejP5HJtKXFcS' },
      { name: 'Movie Songs', description: 'Big-screen hits, from Grease to 8 Mile', playlistId: '2WgbsmbW9k4wv8rK7TgkNe' },
      { name: 'Musicals', description: 'Broadway, West End and movie musicals', playlistId: '1i3KHWlFGetbmQqYcVudt9' },
    ],
  },
  {
    title: 'Decades',
    presets: [
      { name: "Today's Hits", description: 'Current pop radio bangers', playlistId: '5iwkYfnHAGMEFLiHFFGnP4' },
      { name: '2010s Hits', description: 'Summer pop throwbacks of the 2010s', playlistId: '1tPWTwuxOLsE2Do1JQSUxA' },
      { name: '2000s Hits', description: 'The biggest songs of the 2000s', playlistId: '17faeq2o0WZl52aMNChzV0' },
      { name: '90s Hits', description: 'The biggest songs of the 90s', playlistId: '3C64V048fGyQfCjmu9TIGA' },
      { name: '80s Pop Hits', description: 'Classic pop hits from the 80s', playlistId: '49PAThhKRCCTXeydvq9uAp' },
      { name: '70s Hits', description: 'The biggest songs of the 70s', playlistId: '5KmBulox9POMt9hOt3VV1x' },
      { name: '60s Hits', description: 'British Invasion, soul and surf', playlistId: '3RMN4zg8YILHWy4LIhN2jx' },
    ],
  },
  {
    title: 'Artists',
    presets: [
      { name: 'Taylor Swift', description: 'Every era, from debut to now', playlistId: '30FhCIJEmgZPM4Kupy50qj' },
      { name: 'The Beatles', description: 'Fab Four greatest hits', playlistId: '71Eu2NCbRWMdY0Bn0E6bbb' },
      { name: 'Pop Legends', description: 'ABBA, Queen, Michael Jackson and friends', playlistId: '3tuIGqflJGBex1V2ib6Qx5' },
      { name: 'About to See', description: "Philip's upcoming shows", playlistId: '0peg7lWJ3q0Ai3RHq5rjvx' },
    ],
  },
  {
    title: 'Rock',
    presets: [
      { name: 'Rock Anthems', description: 'Guitar-driven crowd pleasers', playlistId: '6g5hmqnr1SH8aNEeDWzwcD' },
      { name: 'Dad Rock', description: '70s and 80s classic rock radio', playlistId: '3R0W6BcT9WCgl33ra1FgM9' },
      { name: 'Yacht Rock', description: 'Smooth 70s & 80s soft rock', playlistId: '2gzPI2Lxv9Apw5S4Z3CIy2' },
      { name: 'Power Ballads', description: '80s lighters-in-the-air anthems', playlistId: '7wNg25tXMIVjCXjDoVqHyY' },
      { name: '80s New Wave', description: 'Synth-pop and new wave essentials', playlistId: '49ZP1Xfm0ZFXvuxtFiuA59' },
      { name: 'Hair Metal', description: '80s glam rock power ballads', playlistId: '7s171XvYrcSuRlzlFfTEyv' },
      { name: '90s Grunge', description: 'Alt rock anthems of the 90s', playlistId: '2KqBLPKtQzrOyDKGWIUYxT' },
      { name: 'Metal Anthems', description: 'Heavy rock and metal classics', playlistId: '16weNrrZuTHZtsOkWqGWWZ' },
      { name: 'Pop Punk', description: '2000s pop punk and emo bangers', playlistId: '1jQx9cBFAsfnMV0tckNMQz' },
      { name: 'Indie Rock', description: '2000s indie and alternative favorites', playlistId: '0e4z7C4ofm8mztCOT78xWl' },
    ],
  },
  {
    title: 'Soul, Dance & Hip-Hop',
    presets: [
      { name: 'Motown Classics', description: 'Motown and soul essentials', playlistId: '70M2GdJysbCKToAuZkWw7a' },
      { name: 'Disco Fever', description: '70s disco floor-fillers', playlistId: '04BfJ5M0rAw7LHrZcBA3NZ' },
      { name: 'Boy Bands & Pop Divas', description: 'Backstreet, *NSYNC, Spice Girls and Britney', playlistId: '4gCrVeSnrSpGd1hKPtWqo1' },
      { name: '90s R&B', description: '90s slow jams and R&B classics', playlistId: '3HqCLOOJroddvv6pbOQXRg' },
      { name: '90s Hip-Hop', description: 'Throwback 90s rap classics', playlistId: '1cUJDDYTSqd5LTuImKdrlJ' },
      { name: '2000s Hip-Hop', description: '2000s hip-hop and R&B throwbacks', playlistId: '01pNIDYGqmeawppy32wr3D' },
    ],
  },
  {
    title: 'Country, Reggae & Latin',
    presets: [
      { name: '90s Country', description: 'Shania, Alan Jackson and Brooks & Dunn', playlistId: '0nuVDiRcOrvir5h4ksqCjp' },
      { name: 'Reggae Vibes', description: 'Reggae classics and reggae-pop hits', playlistId: '4Uen2pCveOgLtggeqxUsp8' },
      { name: 'Latin Party', description: 'Salsa, merengue and reggaeton hits', playlistId: '3PTfZQghDqUiX07qG2HSjT' },
    ],
  },
  {
    title: 'Christmas',
    season: 'christmas',
    presets: [
      { name: 'Christmas Hits', description: 'Holiday classics, from Bing to Mariah', playlistId: '57uKklDvfJRextIBcvQ2Ol' },
      { name: 'Christmas Pop', description: 'Ariana, Kelly, Sia and modern favorites', playlistId: '1u7w7jktBJN2bDbANDdPds' },
      { name: 'Crooner Christmas', description: 'Sinatra, Bing and Nat King Cole', playlistId: '4Pmtj9EXbBa90NCiOdAKgk' },
    ],
  },
]

// Flat, in display order. Sections pair up in a two-column grid, so related
// presets (the two Disney lists, for one) sit side by side.
export const PRESETS: Preset[] = SECTIONS.flatMap(({ title, season, presets }) =>
  presets.map((preset) => ({ ...preset, section: title, ...(season && { season }) })),
)
