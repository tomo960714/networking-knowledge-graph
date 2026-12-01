/** Removes the stored test session (it contains tokens) after every run. */
import { rmSync } from "node:fs";
import { resolve } from "node:path";

export default async function globalTeardown(): Promise<void> {
  rmSync(resolve(__dirname, "../.auth"), { recursive: true, force: true });
}
