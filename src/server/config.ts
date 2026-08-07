const required = (name: string): string => {
  const val = process.env[name]
  if (!val) throw new Error(`Missing required environment variable: ${name}`)
  return val
}

// For settings the app can run without locally but that silently break it in
// production. Throwing here fails the container's boot, so a missing value
// surfaces as a failed deploy rather than a server that answers /healthz with
// ok while being unable to do its job.
export const requiredInProduction = (name: string, consequence: string): string => {
  const val = process.env[name]
  if (val) return val
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error(`Missing required environment variable: ${name} — ${consequence}`)
  }
  return ''
}

export const config = {
  spotifyClientId: required('SPOTIFY_CLIENT_ID'),
  spotifyClientSecret: process.env['SPOTIFY_CLIENT_SECRET'] ?? '',
  spotifyRedirectUri: required('SPOTIFY_REDIRECT_URI'),
  sessionSecret: required('SESSION_SECRET'),
  // Story 14-4's CSWSH guard rejects every WebSocket upgrade when this is empty
  // under NODE_ENV=production. Nothing else degrades — HTTP serves fine and the
  // healthcheck passes — so an unset value is an invisible total outage: rooms
  // never register server-side and every action answers "Room session not
  // active". Staging ran that way for six days. Refuse to boot instead.
  wsAllowedOrigins: requiredInProduction(
    'WS_ALLOWED_ORIGINS',
    'without it every WebSocket upgrade is rejected and no room can start',
  ),
  port: parseInt(process.env['PORT'] ?? '3000', 10),
  nodeEnv: process.env['NODE_ENV'] ?? 'development',
  isProduction: process.env['NODE_ENV'] === 'production',
} as const
