import { AUTH } from "../config";

export function isLocked(lockedUntil: Date | null | undefined, now = new Date()): boolean {
  return !!lockedUntil && lockedUntil.getTime() > now.getTime();
}

/** State after one more failed attempt. Locks for LOCKOUT_MINUTES on the LOCKOUT_MAX_ATTEMPTS-th failure. */
export function afterFailure(failedAttempts: number, now = new Date()): { failedAttempts: number; lockedUntil: Date | null } {
  const n = failedAttempts + 1;
  if (n >= AUTH.LOCKOUT_MAX_ATTEMPTS) {
    return { failedAttempts: 0, lockedUntil: new Date(now.getTime() + AUTH.LOCKOUT_MINUTES * 60_000) };
  }
  return { failedAttempts: n, lockedUntil: null };
}
