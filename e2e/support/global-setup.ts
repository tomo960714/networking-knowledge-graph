/**
 * Runs once before the browser tests:
 * - validates .env.e2e.local (see env.ts);
 * - signs in to the TEST project as the test account;
 * - refuses to run if that account holds anything that is not test data
 *   (every name must start with "E2E-"), so a misconfigured real account can
 *   never be written to. Leftovers of earlier runs are reported, not deleted.
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { E2E_PREFIX, signedInClient } from "./data";
import { loadE2EEnv } from "./env";

export default async function globalSetup(): Promise<void> {
  loadE2EEnv();
  mkdirSync(resolve(__dirname, "../.auth"), { recursive: true });
  // Offline smoke run (placeholder project, signed-out tests only): no account to check.
  if (process.env.E2E_SMOKE === "1") return;
  const db = await signedInClient();
  const foreign: string[] = [];
  const leftovers: string[] = [];
  for (const table of ["tasks", "companies", "people", "tags"] as const) {
    const { data, error } = await db.from(table).select("id, name").limit(1000);
    if (error) throw new Error(`E2E preflight: cannot read ${table} (${error.code}). Is the schema applied to the test project?`);
    for (const row of data ?? []) {
      if (String(row.name).startsWith(E2E_PREFIX)) leftovers.push(`${table} ${row.id}`);
      else foreign.push(table);
    }
  }
  await db.auth.signOut({ scope: "local" }); // only this helper session; "global" would also end the browser's stored session
  if (foreign.length > 0) {
    throw new Error(
      `E2E preflight: the test account contains ${foreign.length} record(s) that are not test data (in ${[...new Set(foreign)].join(", ")}). ` +
        "Refusing to run. Use an empty, dedicated test account in the test project.",
    );
  }
  if (leftovers.length > 0) {
    console.warn(`E2E preflight: ${leftovers.length} record(s) from earlier runs remain (not deleted automatically):\n- ${leftovers.join("\n- ")}`);
  }
}
