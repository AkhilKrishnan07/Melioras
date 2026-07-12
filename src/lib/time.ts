const DAILY_TZ = 'America/Los_Angeles';

/** True if both dates fall on the same calendar day in PST/PDT. */
export function sameDayPst(a: Date, b: Date): boolean {
  const fmt = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: DAILY_TZ });
  return fmt(a) === fmt(b);
}

/** Milliseconds until the next midnight PST/PDT (when dailies reset). */
export function msUntilPstMidnight(): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: DAILY_TZ,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const elapsedMs = (get('hour') * 3600 + get('minute') * 60 + get('second')) * 1000;
  return 24 * 3600 * 1000 - elapsedMs;
}

/** "1h 23m" / "45s" style humanized durations. */
export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (parts.length === 0 || (hours === 0 && seconds > 0)) parts.push(`${seconds}s`);
  return parts.join(' ');
}
