// December 1 to 27 in the host's own time zone, every year.
export function isChristmasSeason(now: Date = new Date()): boolean {
  return now.getMonth() === 11 && now.getDate() <= 27
}
