export function nowIso(): string {
  return new Date().toISOString()
}

export function isoSinceMinutes(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString()
}

export function isoSinceHours(hours: number): string {
  return new Date(Date.now() - hours * 3_600_000).toISOString()
}

export function isoSinceDays(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString()
}

export function formatUtc(iso: string): string {
  return `${iso.slice(0, 16).replace('T', ' ')} UTC`
}
