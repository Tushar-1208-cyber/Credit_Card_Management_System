import { assertRequiredEnv } from "@/lib/env";

/** Runs once when the server starts. Fails fast on bad configuration. */
export async function register() {
  assertRequiredEnv();
}
