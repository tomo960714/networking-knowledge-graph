/**
 * Regression tests for the mode switches in playwright.config.ts
 * (E2E_SMOKE, E2E_NO_SERVER, E2E_SMOKE_REDIRECT_ONLY, E2E_PERF).
 *
 * Only the configuration module is evaluated: no browser is launched, no
 * Next.js server is started (webServer is just an object here) and nothing
 * connects to Supabase. For the normal test-project mode `loadE2EEnv` is
 * replaced by fixed fake values, so neither .env.e2e.local nor .env.local is read.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { PlaywrightTestConfig } from "@playwright/test";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../e2e/support/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../e2e/support/env")>();
  const fake = {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake-test-ref.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fake",
    E2E_EMAIL: "e2e-runner@example.invalid",
    E2E_PASSWORD: "fake-password",
  };
  return {
    ...actual,
    // The real loader reads no file in smoke mode and throws before reading when E2E_ENV_FILE is set;
    // only the test-project mode (which would read .env.e2e.local / .env.local) gets fake values.
    loadE2EEnv: () =>
      actual.isOfflineSmoke() || process.env.E2E_ENV_FILE ? actual.loadE2EEnv() : actual.validateE2EEnv(fake, undefined),
  };
});

const ROOT = resolve(__dirname, "../..");
const FAKE_URL = "https://fake-test-ref.supabase.co";
const OFFLINE_URL = "https://offline-smoke.invalid";
const MODE_VARS = ["E2E_SMOKE", "E2E_PERF", "E2E_NO_SERVER", "E2E_SMOKE_REDIRECT_ONLY", "E2E_PORT", "E2E_ENV_FILE", "E2E_TRACE"] as const;
type ModeEnv = Partial<Record<(typeof MODE_VARS)[number], string>>;

/** Evaluates playwright.config.ts afresh with exactly these mode variables. */
async function loadConfig(env: ModeEnv): Promise<PlaywrightTestConfig> {
  vi.resetModules();
  for (const key of MODE_VARS) vi.stubEnv(key, env[key]);
  return (await import("../../playwright.config")).default;
}

/** Test titles in e2e/smoke.spec.ts, read from the source (never executed). */
const smokeTitles = [...readFileSync(resolve(ROOT, "e2e/smoke.spec.ts"), "utf8").matchAll(/^test\("([^"]+)"/gm)].map((m) => m[1]);
const GPU_TITLE = "Chromium runs without hardware GPU acceleration";
const REDIRECT_TITLE = "a protected page redirects to the login page (signed out, offline)";

const selected = (config: PlaywrightTestConfig, titles: string[]) => {
  const grep = config.grep;
  if (!grep) return titles;
  const patterns = Array.isArray(grep) ? grep : [grep];
  return titles.filter((t) => patterns.some((p) => p.test(t)));
};
const projectNames = (config: PlaywrightTestConfig) => (config.projects ?? []).map((p) => p.name);
const server = (config: PlaywrightTestConfig) => {
  const ws = config.webServer;
  expect(ws, "web server configured").toBeDefined();
  expect(Array.isArray(ws)).toBe(false);
  return ws as Exclude<PlaywrightTestConfig["webServer"], unknown[] | undefined>;
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("playwright.config.ts mode switches", () => {
  it("the smoke spec still has exactly the two known tests (the filters below depend on them)", () => {
    expect(smokeTitles).toEqual([GPU_TITLE, REDIRECT_TITLE]);
  });

  describe("redirect-only mode (E2E_SMOKE_REDIRECT_ONLY=1)", () => {
    it("is accepted with offline smoke mode and the server", async () => {
      const config = await loadConfig({ E2E_SMOKE: "1", E2E_PERF: "0", E2E_SMOKE_REDIRECT_ONLY: "1" });
      expect(projectNames(config)).toEqual(["smoke"]);
      expect(config.globalSetup).toBeUndefined();
      expect(config.globalTeardown).toBeUndefined();
    });

    it("is refused without offline smoke mode", async () => {
      for (const smoke of [undefined, "0", "true", ""]) {
        await expect(loadConfig({ E2E_SMOKE: smoke, E2E_SMOKE_REDIRECT_ONLY: "1" })).rejects.toThrow(
          "E2E_SMOKE_REDIRECT_ONLY=1 needs E2E_SMOKE=1",
        );
      }
    });

    it("requires the application server (refused with E2E_NO_SERVER=1)", async () => {
      await expect(loadConfig({ E2E_SMOKE: "1", E2E_NO_SERVER: "1", E2E_SMOKE_REDIRECT_ONLY: "1" })).rejects.toThrow(
        "needs E2E_SMOKE=1 and the server",
      );
    });

    it("selects only the signed-out redirect test", async () => {
      const config = await loadConfig({ E2E_SMOKE: "1", E2E_PERF: "0", E2E_SMOKE_REDIRECT_ONLY: "1" });
      expect(selected(config, smokeTitles)).toEqual([REDIRECT_TITLE]);
    });

    it("starts only the existing offline build, on loopback, against the placeholder project", async () => {
      const ws = server(await loadConfig({ E2E_SMOKE: "1", E2E_PERF: "0", E2E_SMOKE_REDIRECT_ONLY: "1" }));
      expect(ws.command).toContain("node scripts/e2e-build.mjs verify && ");
      expect(ws.command).toContain("next start -p 3200 -H 127.0.0.1");
      expect(ws.command).not.toMatch(/next build|next dev|e2e-build\.mjs build/);
      expect(ws.reuseExistingServer).toBe(false);
      expect(ws.env).toMatchObject({ NEXT_DIST_DIR: ".next-e2e-smoke", NEXT_PUBLIC_SUPABASE_URL: OFFLINE_URL });
      expect(Object.values(ws.env ?? {}).join(" ")).not.toContain("supabase.co");
    });
  });

  describe("other offline smoke modes", () => {
    it("GPU-only mode (E2E_NO_SERVER=1) has no server and selects only the GPU check", async () => {
      const config = await loadConfig({ E2E_SMOKE: "1", E2E_PERF: "0", E2E_NO_SERVER: "1" });
      expect(config.webServer).toBeUndefined();
      expect(selected(config, smokeTitles)).toEqual([GPU_TITLE]);
    });

    it("plain smoke mode runs both smoke tests against the offline build, in its own report folders", async () => {
      const config = await loadConfig({ E2E_SMOKE: "1", E2E_PERF: "0" });
      expect(config.grep).toBeUndefined();
      expect(selected(config, smokeTitles)).toEqual(smokeTitles);
      expect(server(config).env).toMatchObject({ NEXT_DIST_DIR: ".next-e2e-smoke", NEXT_PUBLIC_SUPABASE_URL: OFFLINE_URL });
      expect(config.outputDir).toBe("test-results-smoke");
      expect(config.reporter).toContainEqual(["html", { open: "never", outputFolder: "playwright-report-smoke" }]);
    });
  });

  describe("invalid combinations are rejected", () => {
    it.each<[string, ModeEnv, string]>([
      ["smoke + performance", { E2E_SMOKE: "1", E2E_PERF: "1" }, "cannot be combined"],
      ["smoke + performance + redirect-only", { E2E_SMOKE: "1", E2E_PERF: "1", E2E_SMOKE_REDIRECT_ONLY: "1" }, "cannot be combined"],
      ["no-server without smoke", { E2E_NO_SERVER: "1" }, "E2E_NO_SERVER=1 is only allowed with E2E_SMOKE=1"],
      ["no-server with performance", { E2E_PERF: "1", E2E_NO_SERVER: "1" }, "E2E_NO_SERVER=1 is only allowed with E2E_SMOKE=1"],
      ["redirect-only with performance", { E2E_PERF: "1", E2E_SMOKE_REDIRECT_ONLY: "1" }, "E2E_SMOKE_REDIRECT_ONLY=1 needs E2E_SMOKE=1"],
      ["redirect-only + no-server, no smoke", { E2E_NO_SERVER: "1", E2E_SMOKE_REDIRECT_ONLY: "1" }, "E2E_NO_SERVER=1 is only allowed"],
      ["removed E2E_ENV_FILE", { E2E_SMOKE: "1", E2E_ENV_FILE: ".env.other" }, "E2E_ENV_FILE is no longer supported"],
    ])("%s", async (_name, env, message) => {
      await expect(loadConfig(env)).rejects.toThrow(message);
    });
  });

  describe("performance tests cannot be enabled by accident", () => {
    it.each([undefined, "0", "", "true", "yes", " 1", "1 "])("E2E_PERF=%j adds no performance project", async (perf) => {
      const config = await loadConfig({ E2E_SMOKE: "0", E2E_PERF: perf });
      expect(projectNames(config)).toEqual(["setup", "chromium"]);
    });

    it("only E2E_PERF=1 (and not smoke) adds the performance project", async () => {
      const config = await loadConfig({ E2E_SMOKE: "0", E2E_PERF: "1" });
      expect(projectNames(config)).toEqual(["setup", "chromium", "performance"]);
      const perf = config.projects!.find((p) => p.name === "performance")!;
      expect(perf.dependencies).toEqual(["setup"]);
      expect(String(perf.testMatch)).toContain("performance");
    });

    it("the regular browser project never matches the performance or smoke spec", async () => {
      for (const perf of ["0", "1"]) {
        const chromium = (await loadConfig({ E2E_SMOKE: "0", E2E_PERF: perf })).projects!.find((p) => p.name === "chromium")!;
        const ignore = [chromium.testIgnore].flat() as RegExp[];
        for (const file of ["performance.spec.ts", "smoke.spec.ts", "auth.setup.ts"]) {
          expect(ignore.some((re) => re.test(file)), file).toBe(true);
        }
        expect(ignore.some((re) => re.test("entries.spec.ts"))).toBe(false);
      }
    });

    it("only `test:e2e:perf` sets E2E_PERF=1; every other Playwright script pins E2E_PERF=0", () => {
      const scripts: Record<string, string> = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")).scripts;
      const runs = Object.entries(scripts).filter(([, cmd]) => /playwright test/.test(cmd));
      expect(runs.length).toBeGreaterThan(0);
      for (const [name, cmd] of runs) {
        if (name === "test:e2e:perf") expect(cmd).toMatch(/(^| )E2E_SMOKE=0 E2E_PERF=1 /);
        else expect(cmd, name).toMatch(/(^| )E2E_PERF=0 /);
      }
      expect(scripts["test:e2e:smoke:gpu"]).toMatch(/E2E_SMOKE=1 .*E2E_NO_SERVER=1/);
    });

    it("the performance spec keeps its own skip guard (second lock)", () => {
      const spec = readFileSync(resolve(ROOT, "e2e/performance.spec.ts"), "utf8");
      expect(spec).toContain('test.skip(process.env.E2E_PERF !== "1"');
    });
  });

  describe("normal browser runs are unchanged", () => {
    it("setup + chromium against the test-project build, with global setup/teardown", async () => {
      const config = await loadConfig({ E2E_SMOKE: "0", E2E_PERF: "0" });
      expect(projectNames(config)).toEqual(["setup", "chromium"]);
      expect(config.grep).toBeUndefined();
      expect(config.globalSetup).toBe("./e2e/support/global-setup.ts");
      expect(config.globalTeardown).toBe("./e2e/support/global-teardown.ts");
      const chromium = config.projects!.find((p) => p.name === "chromium")!;
      expect(chromium.dependencies).toEqual(["setup"]);
      expect(chromium.use?.storageState).toBe("e2e/.auth/state.json");
      expect(config.outputDir).toBe("test-results");
      expect(config.reporter).toContainEqual(["html", { open: "never", outputFolder: "playwright-report" }]);
      const ws = server(config);
      expect(ws.command).toContain("node scripts/e2e-build.mjs verify && ");
      expect(ws.command).not.toMatch(/next build|next dev/);
      expect(ws.reuseExistingServer).toBe(false);
      expect(ws.env).toMatchObject({ NEXT_DIST_DIR: ".next-e2e", NEXT_PUBLIC_SUPABASE_URL: FAKE_URL });
    });

    it.each<[string, ModeEnv]>([
      ["normal", { E2E_SMOKE: "0", E2E_PERF: "0" }],
      ["performance", { E2E_SMOKE: "0", E2E_PERF: "1" }],
      ["smoke", { E2E_SMOKE: "1", E2E_PERF: "0" }],
      ["smoke GPU-only", { E2E_SMOKE: "1", E2E_PERF: "0", E2E_NO_SERVER: "1" }],
      ["smoke redirect-only", { E2E_SMOKE: "1", E2E_PERF: "0", E2E_SMOKE_REDIRECT_ONLY: "1" }],
    ])("%s mode keeps the resource-safety settings", async (_name, env) => {
      const config = await loadConfig(env);
      expect(config).toMatchObject({ workers: 1, fullyParallel: false, retries: 0, maxFailures: 1 });
      expect(config.use).toMatchObject({ headless: true, trace: "off", video: "off", baseURL: "http://127.0.0.1:3200" });
      expect(config.use?.launchOptions?.args).toEqual(["--disable-gpu"]);
    });
  });
});
