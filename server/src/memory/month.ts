const MOSCOW = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit' });

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Calendar month of a moment in Moscow time, as `YYYY-MM`. */
export function moscowMonth(at: number): string {
  const parts = Object.fromEntries(MOSCOW.formatToParts(at).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}`;
}
