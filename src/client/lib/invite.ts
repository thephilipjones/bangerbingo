import { encode } from 'uqr'

/** The link that opens the join page with the room code filled in. */
export function roomUrl(code: string, origin = window.location.origin): string {
  return `${origin}/${code}`
}

/** A QR code as a single SVG path, one unit per module. */
export function qrPath(text: string): { path: string; size: number } {
  const { data, size } = encode(text, { ecc: 'M', border: 4 })
  let path = ''
  data.forEach((row, y) => row.forEach((dark, x) => {
    if (dark) path += `M${x} ${y}h1v1h-1z`
  }))
  return { path, size }
}
