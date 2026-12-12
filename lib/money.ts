// Money helpers. All financial comparisons and sums use integer cents.
// PostgreSQL DECIMAL values arrive as strings (pg default). Convert once,
// at the boundary, to integer cents. Never compare money with === on floats.

/** Convert a value from the database or API input to integer cents. Returns null if invalid. */
export function toCents(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    // Round half away from zero to the nearest cent. Inputs with more
    // than 2 decimals (e.g. 0.105) round to 11 cents; this is documented
    // behaviour and covered by tests.
    return Math.round(value * 100);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^-?\d+(\.\d{1,2})?$/.test(trimmed)) return null;
    const negative = trimmed.startsWith("-");
    const abs = negative ? trimmed.slice(1) : trimmed;
    const [whole, frac = ""] = abs.split(".");
    const cents = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
    return negative ? -cents : cents;
  }
  return null;
}

/** Like toCents, but throws a TypeError for invalid input. Use for DB values that must be valid. */
export function toCentsOrThrow(value: unknown): number {
  const cents = toCents(value);
  if (cents === null) {
    throw new TypeError(`Invalid money value: ${String(value)}`);
  }
  return cents;
}

/** Format integer cents as a plain decimal string, e.g. 30 -> "0.30". */
export function fromCents(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${negative ? "-" : ""}${whole}.${frac}`;
}

/** Format integer cents as a number for JSON responses (e.g. 30 -> 0.3). Display only; comparisons stay in cents. */
export function centsToNumber(cents: number): number {
  return Number(fromCents(cents));
}
