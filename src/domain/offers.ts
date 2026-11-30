const HOUR = 3_600_000;

/**
 * When a waitlist offer expires.
 * Normal window: `hours` (default 24). If the session starts within 2×window,
 * the window is half the remaining time, but at least 2h — and never past the start.
 */
export function offerExpiry(now: Date, sessionStart: Date, hours = 24): Date {
  const remaining = sessionStart.getTime() - now.getTime();
  let window = hours * HOUR;
  if (remaining < 2 * window) window = Math.max(2 * HOUR, remaining / 2);
  window = Math.min(window, Math.max(remaining, 0));
  return new Date(now.getTime() + window);
}
