// Simple in-memory login rate limiter (per process).
// Limits failed login attempts per username+IP key.
// Note: in-memory state resets on restart and is per server instance.
// For multi-instance deployments, move this to a shared store (e.g. Redis).

type Entry = { count: number; firstAt: number };

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;

const attempts = new Map<string, Entry>();

function keyFor(username: string, ip: string): string {
  return `${ip}|${username.trim().toLowerCase()}`;
}

/** Returns true if this key is currently blocked. */
export function isLoginBlocked(username: string, ip: string): boolean {
  const entry = attempts.get(keyFor(username, ip));
  if (!entry) return false;
  if (Date.now() - entry.firstAt > WINDOW_MS) {
    attempts.delete(keyFor(username, ip));
    return false;
  }
  return entry.count >= MAX_FAILURES;
}

/** Record one failed login attempt. */
export function recordLoginFailure(username: string, ip: string): void {
  const key = keyFor(username, ip);
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || now - entry.firstAt > WINDOW_MS) {
    attempts.set(key, { count: 1, firstAt: now });
    return;
  }
  entry.count += 1;
}

/** Clear failures after a successful login. */
export function clearLoginFailures(username: string, ip: string): void {
  attempts.delete(keyFor(username, ip));
}

/** Seconds until the current block expires (0 if not blocked). For the Retry-After header. */
export function loginRetryAfterSeconds(username: string, ip: string): number {
  const entry = attempts.get(keyFor(username, ip));
  if (!entry) return 0;
  const remaining = WINDOW_MS - (Date.now() - entry.firstAt);
  return remaining > 0 ? Math.ceil(remaining / 1000) : 0;
}
