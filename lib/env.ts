// Fail-fast validation of required environment variables.
// Called lazily (on first auth use and at server instrumentation start)
// so that a missing secret stops the server instead of silently using
// an empty or predictable signing key.

let validated = false;

export function assertRequiredEnv(): void {
  if (validated) return;
  const problems: string[] = [];

  const sessionSecret = process.env.SESSION_SECRET;
  if (!sessionSecret || sessionSecret.length < 32) {
    problems.push("SESSION_SECRET must be set and at least 32 characters long");
  }
  if (!process.env.DATABASE_URL) {
    problems.push("DATABASE_URL must be set");
  }
  // CRON_SECRET is required in production deploys that use Vercel Cron.
  // In local development it may be unset; the cron route then rejects all calls.
  if (process.env.NODE_ENV === "production" && !process.env.CRON_SECRET) {
    problems.push("CRON_SECRET must be set in production");
  }

  if (problems.length > 0) {
    throw new Error(`Invalid server configuration: ${problems.join("; ")}`);
  }
  validated = true;
}
