/**
 * Safeguards of the manual QA development server (`npm run dev:qa`).
 * Pure checks with synthetic values; cache tests use isolated temporary
 * folders; process tests use fakes. No real env file, no real .next-qa, no
 * Next.js server and no network access beyond a loopback port probe.
 */
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { projectRefOf } from "../hosted/follow-ups-env";
import {
  FORWARDED_SIGNALS,
  NEXT_DEV_DOTENV_FILES,
  QA_DIST_DIR,
  QA_HOST,
  QA_MARKER,
  QA_PORT,
  SENSITIVE_ENV_NAMES,
  buildQaChildEnv,
  exitCodeFor,
  inspectQaCache,
  isPortAvailable,
  isPublishableKey,
  nextDevArgs,
  qaProjectRefOf,
  startupMessage,
  superviseChild,
  isSensitiveName,
  unexpectedDotenvVariables,
  urlSha256,
  validateQaEnv,
  writeQaMarker,
} from "../../scripts/dev-qa-env";

const ROOT = resolve(__dirname, "../..");
const TEST_REF = "synthtestrefaaaaaaaa";
const PERSONAL_REF = "synthpersonalrefbbbb";
const TEST_URL = `https://${TEST_REF}.supabase.co`;
const PERSONAL_URL = `https://${PERSONAL_REF}.supabase.co`;
// Low-entropy, obviously fictional fixtures (kept below secret-scanner thresholds).
const TEST_KEY = "sb_publishable_test_fixture";
const PERSONAL_KEY = "sb_publishable_personal_fixture";
const SECRET_VALUES = ["synthetic-e2e-password", "synthetic-owner-password", "synthetic-other-password", "sb_secret_placeholder"];
/** Legacy JWT-shaped key built at runtime (header.payload.signature), so no token literal is stored. */
const syntheticLegacyJwt = (role: string) =>
  [{ alg: "HS256", typ: "JWT" }, { role }].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).concat("synthetic-signature").join(".");

const testEnv = {
  NEXT_PUBLIC_SUPABASE_URL: TEST_URL,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: TEST_KEY,
  E2E_EMAIL: "e2e-runner@example.invalid",
  E2E_PASSWORD: SECRET_VALUES[0],
  FOLLOW_UP_VERIFY_OWNER_PASSWORD: SECRET_VALUES[1],
  FOLLOW_UP_VERIFY_OTHER_PASSWORD: SECRET_VALUES[2],
};
const personalEnv = { NEXT_PUBLIC_SUPABASE_URL: PERSONAL_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: PERSONAL_KEY };
const validate = (over: { test?: Record<string, string | undefined> | null; hash?: string[]; personal?: Record<string, string | undefined> | null; confirm?: string | undefined } = {}) =>
  validateQaEnv(
    over.test === undefined ? testEnv : over.test,
    over.hash ?? [],
    over.personal === undefined ? personalEnv : over.personal,
    "confirm" in over ? over.confirm : TEST_REF,
  );
const errorOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  return null;
};
/** No value of any synthetic fixture may ever appear in output. */
const expectNoValues = (text: string | null) => {
  expect(text).not.toBeNull();
  for (const v of [TEST_REF, PERSONAL_REF, TEST_KEY, PERSONAL_KEY, ...SECRET_VALUES, TEST_URL, PERSONAL_URL]) expect(text).not.toContain(v);
};

describe("manual QA target validation", () => {
  it("accepts the isolated, confirmed test project and returns only its public values", () => {
    expect(validate()).toEqual({ url: TEST_URL, publishableKey: TEST_KEY, projectRef: TEST_REF });
    // Normalised: trailing slash, upper case, surrounding spaces, confirmation case.
    expect(validate({ test: { ...testEnv, NEXT_PUBLIC_SUPABASE_URL: ` ${TEST_URL.toUpperCase().replace("HTTPS", "https")}/ ` }, confirm: ` ${TEST_REF.toUpperCase()} ` }))
      .toEqual({ url: TEST_URL, publishableKey: TEST_KEY, projectRef: TEST_REF });
  });

  it("refuses missing test configuration", () => {
    expect(errorOf(() => validate({ test: null }))).toMatch(/\.env\.e2e\.local \(the TEST project\) is missing/);
    for (const key of ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"]) {
      expect(errorOf(() => validate({ test: { ...testEnv, [key]: undefined } }))).toContain(`${key} is missing in .env.e2e.local`);
      expect(errorOf(() => validate({ test: { ...testEnv, [key]: "  " } }))).toContain(`${key} is missing in .env.e2e.local`);
    }
  });

  it("refuses a required value cut short by an unquoted #, but ignores other keys", () => {
    expect(errorOf(() => validate({ hash: ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] }))).toMatch(/contains "#" without quotes/);
    expect(validate({ hash: ["E2E_PASSWORD"] }).url).toBe(TEST_URL);
  });

  it("refuses an invalid or unsupported test-project URL", () => {
    for (const url of [
      "not a url",
      `http://${TEST_REF}.supabase.co`,
      `https://${TEST_REF}.supabase.co/rest/v1`,
      `https://${TEST_REF}.supabase.co:8443`,
      `https://${TEST_REF}.supabase.co/?x=1`,
      `https://${TEST_REF}.supabase.co/#frag`,
      `https://user:pass@${TEST_REF}.supabase.co`,
      `https://${TEST_REF}.supabase.co.evil.example`,
      "https://short.supabase.co",
      "https://offline-smoke.invalid",
      "http://127.0.0.1:54321",
    ]) {
      expect(errorOf(() => validate({ test: { ...testEnv, NEXT_PUBLIC_SUPABASE_URL: url } })), url).toMatch(/must be exactly https:\/\/<project-ref>\.supabase\.co/);
    }
  });

  it("refuses when the personal project cannot be established", () => {
    expect(errorOf(() => validate({ personal: null }))).toMatch(/\.env\.local is missing/);
    for (const url of [undefined, "", "not a url", `http://${PERSONAL_REF}.supabase.co`, `${PERSONAL_URL}/rest/v1`]) {
      expect(errorOf(() => validate({ personal: { NEXT_PUBLIC_SUPABASE_URL: url } })), String(url)).toMatch(/personal project cannot be excluded/);
    }
  });

  it("refuses the personal project, including equivalent spellings of its URL", () => {
    for (const url of [PERSONAL_URL, `${PERSONAL_URL}/`, PERSONAL_URL.toUpperCase().replace("HTTPS", "https"), ` ${PERSONAL_URL} `]) {
      expect(errorOf(() => validate({ test: { ...testEnv, NEXT_PUBLIC_SUPABASE_URL: url }, confirm: PERSONAL_REF })), url).toMatch(/is the personal project/);
    }
    // Same project although .env.local spells it differently.
    expect(errorOf(() => validate({ personal: { NEXT_PUBLIC_SUPABASE_URL: `${TEST_URL.toUpperCase().replace("HTTPS", "https")}/` } }))).toMatch(/is the personal project/);
  });

  it("requires a matching CONFIRM_TEST_PROJECT", () => {
    expect(errorOf(() => validate({ confirm: undefined }))).toMatch(/CONFIRM_TEST_PROJECT is not set/);
    expect(errorOf(() => validate({ confirm: "  " }))).toMatch(/CONFIRM_TEST_PROJECT is not set/);
    expect(errorOf(() => validate({ confirm: PERSONAL_REF }))).toMatch(/CONFIRM_TEST_PROJECT does not match/);
    expect(errorOf(() => validate({ confirm: TEST_REF.slice(1) }))).toMatch(/CONFIRM_TEST_PROJECT does not match/);
  });

  it("accepts only modern publishable keys", () => {
    const legacyAnon = syntheticLegacyJwt("anon");
    const legacyServiceRole = syntheticLegacyJwt("service_role");
    for (const jwt of [legacyAnon, legacyServiceRole]) expect(jwt).toMatch(/^eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+$/);
    expect(legacyAnon).not.toBe(legacyServiceRole);
    for (const key of [SECRET_VALUES[3], legacyAnon, legacyServiceRole, "sb_publishable_", "sb_publishable_bad key", "publishable", "sb_publishable_x\n"]) {
      expect(isPublishableKey(key), key).toBe(false);
      if (key === key.trim()) expect(errorOf(() => validate({ test: { ...testEnv, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key } })), key).toMatch(/must be a publishable key/);
    }
    expect(isPublishableKey(TEST_KEY)).toBe(true);
  });

  it("is at least as strict as the hosted verification's projectRefOf", () => {
    for (const url of [TEST_URL, `${TEST_URL}/`, TEST_URL.toUpperCase().replace("HTTPS", "https")]) expect(qaProjectRefOf(url)).toBe(projectRefOf(url));
    for (const url of ["x", `http://${TEST_REF}.supabase.co`, `${TEST_URL}/path`]) expect(qaProjectRefOf(url)).toBeNull();
    // Accepted by projectRefOf, refused here.
    expect(projectRefOf(`${TEST_URL}?x=1`)).toBe(TEST_REF);
    expect(qaProjectRefOf(`${TEST_URL}?x=1`)).toBeNull();
  });

  it("never puts a value into an error message", () => {
    const failures = [
      () => validate({ test: { ...testEnv, NEXT_PUBLIC_SUPABASE_URL: `${TEST_URL}/x` } }),
      () => validate({ test: { ...testEnv, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: SECRET_VALUES[3] } }),
      () => validate({ test: { ...testEnv, NEXT_PUBLIC_SUPABASE_URL: PERSONAL_URL }, confirm: PERSONAL_REF }),
      () => validate({ confirm: PERSONAL_REF }),
      () => validate({ confirm: undefined }),
      () => validate({ personal: { NEXT_PUBLIC_SUPABASE_URL: `${PERSONAL_URL}/x` } }),
      () => validate({ hash: ["NEXT_PUBLIC_SUPABASE_URL"] }),
    ];
    for (const f of failures) expectNoValues(errorOf(f));
  });
});

describe("manual QA server environment", () => {
  const qa = validate();
  const parent = {
    PATH: "/usr/bin",
    HOME: "/home/someone",
    NODE_ENV: "test",
    NEXT_DIST_DIR: ".next",
    CONFIRM_TEST_PROJECT: TEST_REF,
    NEXT_PUBLIC_SUPABASE_URL: PERSONAL_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: PERSONAL_KEY,
    NEXT_PUBLIC_SOMETHING_ELSE: "inherited",
    E2E_PASSWORD: SECRET_VALUES[0],
    FOLLOW_UP_VERIFY_OWNER_PASSWORD: SECRET_VALUES[1],
    FOLLOW_UP_VERIFY_OTHER_PASSWORD: SECRET_VALUES[2],
    VERIFY_OWNER_PASSWORD: "synthetic-rls-owner",
    VERIFY_OTHER_PASSWORD: "synthetic-rls-other",
    SUPABASE_SERVICE_ROLE_KEY: "synthetic-service-role",
    SUPABASE_SECRET_KEY: SECRET_VALUES[3],
    SUPABASE_ACCESS_TOKEN: "synthetic-token",
    SUPABASE_DB_PASSWORD: "synthetic-db",
    UNDEFINED_ONE: undefined,
  };
  const child = buildQaChildEnv(parent, qa);

  it("overrides inherited personal values with the test project's public values", () => {
    expect(child.NEXT_PUBLIC_SUPABASE_URL).toBe(TEST_URL);
    expect(child.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY).toBe(TEST_KEY);
    expect(Object.values(child)).not.toContain(PERSONAL_URL);
    expect(Object.values(child)).not.toContain(PERSONAL_KEY);
  });

  it("passes no other public variable, no NODE_ENV and no confirmation reference", () => {
    expect(Object.keys(child).filter((k) => k.startsWith("NEXT_PUBLIC_")).sort()).toEqual(["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_URL"]);
    expect(child).not.toHaveProperty("NODE_ENV");
    expect(child).not.toHaveProperty("CONFIRM_TEST_PROJECT");
    expect(child).not.toHaveProperty("UNDEFINED_ONE");
  });

  it("removes every known sensitive inherited variable and forwards no hosted-verification password", () => {
    for (const name of SENSITIVE_ENV_NAMES) expect(child, name).not.toHaveProperty(name);
    const all = JSON.stringify(child);
    for (const v of [...SECRET_VALUES, "synthetic-rls-owner", "synthetic-service-role", "synthetic-token", "synthetic-db"]) expect(all).not.toContain(v);
  });

  it("selects only the two public values from .env.e2e.local, even if it holds passwords", () => {
    expect(Object.keys(qa).sort()).toEqual(["projectRef", "publishableKey", "url"]);
    const fromFileOnly = buildQaChildEnv({}, qa);
    expect(fromFileOnly).toEqual({
      NEXT_DIST_DIR: QA_DIST_DIR,
      NEXT_TELEMETRY_DISABLED: "1",
      NEXT_PUBLIC_SUPABASE_URL: TEST_URL,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: TEST_KEY,
    });
  });

  it("applies the QA cache folder and disables telemetry; keeps ordinary variables", () => {
    expect(child.NEXT_DIST_DIR).toBe(".next-qa");
    expect(child.NEXT_TELEMETRY_DISABLED).toBe("1");
    expect(child.PATH).toBe("/usr/bin");
    expect(child.HOME).toBe("/home/someone");
  });

  it("has no fallback: without a validated configuration nothing is built", () => {
    expect(() => validate({ test: null })).toThrow();
    expect(() => validate({ personal: null })).toThrow();
  });

  it("also strips credential-like inherited names, but keeps ordinary ones", () => {
    const extra = buildQaChildEnv({ GITHUB_ACCESS_TOKEN: "synthetic-gh", SOME_SECRET: "synthetic-s", MY_PRIVATE_KEY: "synthetic-k", TERM: "xterm", VERIFY_OWNER_EMAIL: "owner@example.invalid" }, qa);
    expect(extra).not.toHaveProperty("GITHUB_ACCESS_TOKEN");
    expect(extra).not.toHaveProperty("SOME_SECRET");
    expect(extra).not.toHaveProperty("MY_PRIVATE_KEY");
    expect(extra.TERM).toBe("xterm");
    expect(extra.VERIFY_OWNER_EMAIL).toBe("owner@example.invalid");
    for (const name of SENSITIVE_ENV_NAMES) expect(isSensitiveName(name), name).toBe(true);
    for (const name of ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_URL", "PATH", "E2E_EMAIL"]) expect(isSensitiveName(name), name).toBe(false);
  });

  it("finds variables Next.js would load from its own dotenv files although they must not reach the server", () => {
    expect(NEXT_DEV_DOTENV_FILES).toEqual([".env.development.local", ".env.local", ".env.development", ".env"]);
    // The personal project's two public values are fine: the launcher's values override them.
    expect(unexpectedDotenvVariables({ ".env.local": personalEnv, ".env": null, ".env.development": { OTHER: "x", VERIFY_OWNER_EMAIL: "x@example.invalid" } })).toEqual([]);
    expect(unexpectedDotenvVariables({ ".env.local": { ...personalEnv, NEXT_PUBLIC_EXTRA: "synthetic" } })).toEqual(["NEXT_PUBLIC_EXTRA (.env.local)"]);
    // Hosted RLS verification passwords documented for .env.local.
    expect(unexpectedDotenvVariables({ ".env.local": { ...personalEnv, VERIFY_OWNER_PASSWORD: "synthetic-rls-owner", VERIFY_OTHER_PASSWORD: "synthetic-rls-other" } }))
      .toEqual(["VERIFY_OWNER_PASSWORD (.env.local)", "VERIFY_OTHER_PASSWORD (.env.local)"]);
    expect(unexpectedDotenvVariables({ ".env": { SUPABASE_SERVICE_ROLE_KEY: "synthetic" }, ".env.development.local": { E2E_PASSWORD: "synthetic" } }))
      .toEqual(["SUPABASE_SERVICE_ROLE_KEY (.env)", "E2E_PASSWORD (.env.development.local)"]);
    const listed = unexpectedDotenvVariables({ ".env.local": { NEXT_PUBLIC_EXTRA: "synthetic", VERIFY_OWNER_PASSWORD: "synthetic-rls-owner" } }).join();
    expect(listed).not.toContain("synthetic");
  });
});

describe("manual QA cache marker", () => {
  const temps: string[] = [];
  const tempRoot = () => {
    const dir = mkdtempSync(join(tmpdir(), "dev-qa-test-"));
    temps.push(dir);
    return dir;
  };
  afterEach(() => {
    // Only the isolated temporary folders created by this test file.
    for (const dir of temps.splice(0)) {
      try {
        chmodSync(join(dir, QA_DIST_DIR, QA_MARKER), 0o600);
      } catch {
        /* not every test creates a marker */
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const HASH = urlSha256(TEST_URL);

  it("hashes the normalised URL, never storing it", () => {
    expect(HASH).toMatch(/^[0-9a-f]{64}$/);
    expect(urlSha256(`${TEST_URL.toUpperCase()}/`)).toBe(HASH);
    expect(urlSha256(PERSONAL_URL)).not.toBe(HASH);
  });

  it("allows a missing folder and creates the marker (with no URL, ref or key)", () => {
    const dir = join(tempRoot(), QA_DIST_DIR);
    expect(inspectQaCache(dir, HASH)).toEqual({ ok: true, writeMarker: true });
    writeQaMarker(dir, HASH);
    const text = readFileSync(join(dir, QA_MARKER), "utf8");
    expect(JSON.parse(text)).toMatchObject({ target: "manual-qa", urlSha256: HASH });
    expectNoValues(text);
    expect(inspectQaCache(dir, HASH)).toEqual({ ok: true, writeMarker: false });
  });

  it("allows an empty folder", () => {
    const dir = join(tempRoot(), QA_DIST_DIR);
    mkdirSync(dir);
    expect(inspectQaCache(dir, HASH)).toEqual({ ok: true, writeMarker: true });
  });

  it("keeps the marker in the cache root, outside the `dev` folder `next dev` clears on startup", () => {
    const dir = join(tempRoot(), QA_DIST_DIR);
    writeQaMarker(dir, HASH);
    expect(readdirSync(dir)).toEqual([QA_MARKER]);
    expect(QA_MARKER).not.toContain("/");
  });

  it("allows a matching marker next to cached content", () => {
    const dir = join(tempRoot(), QA_DIST_DIR);
    writeQaMarker(dir, HASH);
    mkdirSync(join(dir, "dev"));
    expect(inspectQaCache(dir, HASH)).toEqual({ ok: true, writeMarker: false });
  });

  it("refuses a marker of another project", () => {
    const dir = join(tempRoot(), QA_DIST_DIR);
    writeQaMarker(dir, urlSha256(PERSONAL_URL));
    const decision = inspectQaCache(dir, HASH);
    expect(decision).toMatchObject({ ok: false });
    expect(!decision.ok && decision.problem).toMatch(/different project.*remove the folder manually \(rm -rf \.next-qa\)/);
  });

  it("refuses a nonempty folder without a marker and changes nothing", () => {
    const dir = join(tempRoot(), QA_DIST_DIR);
    mkdirSync(join(dir, "dev"), { recursive: true });
    expect(inspectQaCache(dir, HASH)).toMatchObject({ ok: false, problem: expect.stringMatching(/no QA target marker/) });
    expect(readdirSync(dir)).toEqual(["dev"]);
  });

  it("refuses malformed markers", () => {
    for (const content of ["not json", "null", "[]", "{}", JSON.stringify({ target: "manual-qa", urlSha256: "abc" }), JSON.stringify({ target: "test-project", urlSha256: HASH })]) {
      const dir = join(tempRoot(), QA_DIST_DIR);
      mkdirSync(dir);
      writeFileSync(join(dir, QA_MARKER), content);
      expect(inspectQaCache(dir, HASH), content).toMatchObject({ ok: false, problem: expect.stringMatching(/malformed/) });
    }
  });

  it("refuses an unreadable marker", () => {
    const asFolder = join(tempRoot(), QA_DIST_DIR);
    mkdirSync(join(asFolder, QA_MARKER), { recursive: true });
    expect(inspectQaCache(asFolder, HASH)).toMatchObject({ ok: false, problem: expect.stringMatching(/unreadable or malformed/) });

    if (process.getuid?.() !== 0) {
      const dir = join(tempRoot(), QA_DIST_DIR);
      writeQaMarker(dir, HASH);
      chmodSync(join(dir, QA_MARKER), 0o000);
      expect(inspectQaCache(dir, HASH)).toMatchObject({ ok: false, problem: expect.stringMatching(/unreadable or malformed/) });
    }
  });

  it("refuses a file in place of the folder", () => {
    const path = join(tempRoot(), QA_DIST_DIR);
    writeFileSync(path, "");
    expect(inspectQaCache(path, HASH)).toMatchObject({ ok: false, problem: expect.stringMatching(/not a folder/) });
  });

  it("never overwrites an existing marker", () => {
    const dir = join(tempRoot(), QA_DIST_DIR);
    writeQaMarker(dir, urlSha256(PERSONAL_URL));
    expect(() => writeQaMarker(dir, HASH)).toThrow();
    expect(JSON.parse(readFileSync(join(dir, QA_MARKER), "utf8")).urlSha256).toBe(urlSha256(PERSONAL_URL));
  });
});

describe("manual QA process handling", () => {
  it("starts `next dev` on loopback 127.0.0.1:3100 with an explicit port (no silent port change)", () => {
    expect(QA_HOST).toBe("127.0.0.1");
    expect(QA_PORT).toBe(3100);
    expect(nextDevArgs()).toEqual(["dev", "--port", "3100", "--hostname", "127.0.0.1"]);
    expect(nextDevArgs()).not.toContain("build");
  });

  it("reports an occupied port", async () => {
    const blocker = createServer();
    await new Promise<void>((done) => blocker.listen({ host: "127.0.0.1", port: 0 }, done));
    const { port } = blocker.address() as AddressInfo;
    try {
      expect(await isPortAvailable("127.0.0.1", port)).toBe(false);
    } finally {
      await new Promise<void>((done) => blocker.close(() => done()));
    }
    expect(await isPortAvailable("127.0.0.1", port)).toBe(true);
  });

  it("propagates the child's exit status", () => {
    expect(exitCodeFor(0, null)).toBe(0);
    expect(exitCodeFor(3, null)).toBe(3);
    expect(exitCodeFor(null, "SIGINT")).toBe(130);
    expect(exitCodeFor(null, "SIGTERM")).toBe(143);
    expect(exitCodeFor(null, null)).toBe(1);
  });

  const setup = () => {
    const child = Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null as NodeJS.Signals | null, kills: [] as string[] });
    (child as unknown as { kill: (s: NodeJS.Signals) => void }).kill = (s) => void child.kills.push(s);
    const host = Object.assign(new EventEmitter(), { exits: [] as number[], errors: [] as string[] });
    superviseChild(child as never, {
      on: (signal, listener) => host.on(signal, listener),
      exit: (code) => void host.exits.push(code),
      error: (message) => void host.errors.push(message),
    });
    return { child, host };
  };

  it("forwards Ctrl+C and termination to the running server, then exits with its status", () => {
    const { child, host } = setup();
    expect(FORWARDED_SIGNALS).toEqual(["SIGINT", "SIGTERM", "SIGHUP"]);
    host.emit("SIGINT");
    host.emit("SIGTERM");
    expect(child.kills).toEqual(["SIGINT", "SIGTERM"]);
    child.signalCode = "SIGINT";
    child.emit("exit", null, "SIGINT");
    expect(host.exits).toEqual([130]);
    host.emit("SIGINT");
    expect(child.kills).toEqual(["SIGINT", "SIGTERM"]);
  });

  it("exits with the server's own exit code (e.g. port taken after the check)", () => {
    const { child, host } = setup();
    child.exitCode = 1;
    child.emit("exit", 1, null);
    expect(host.exits).toEqual([1]);
  });

  it("handles a failed start without printing values", () => {
    const { child, host } = setup();
    child.emit("error", Object.assign(new Error(`spawn failed ${TEST_KEY}`), { code: "ENOENT" }));
    expect(host.exits).toEqual([1]);
    expect(host.errors).toHaveLength(1);
    expect(host.errors[0]).toMatch(/could not be started \(ENOENT\)/);
    expectNoValues(host.errors[0]);
  });

  it("prints a clearly identifiable startup message without values", () => {
    const message = startupMessage();
    expect(message).toMatch(/MANUAL QA MODE/);
    expect(message).toMatch(/Test project confirmed/);
    expect(message).toMatch(/Personal project \(\.env\.local\) excluded/);
    expect(message).toContain("http://127.0.0.1:3100");
    expect(message).toContain(".next-qa");
    expectNoValues(message);
  });
});

describe("manual QA wiring", () => {
  const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");
  const scripts: Record<string, string> = JSON.parse(read("package.json")).scripts;
  const launcher = read("scripts/dev-qa.mjs");

  it("adds `dev:qa` and leaves normal development and hosted verification unchanged", () => {
    expect(scripts["dev:qa"]).toBe("node scripts/dev-qa.mjs");
    expect(scripts.dev).toBe("NEXT_TELEMETRY_DISABLED=1 next dev");
    expect(scripts["verify:hosted"]).toBe("RUN_HOSTED_VERIFY=1 node --env-file=.env.local node_modules/vitest/vitest.mjs run --config vitest.hosted.config.mts");
    expect(scripts["verify:hosted:follow-ups"]).toBe("RUN_HOSTED_FOLLOW_UPS_VERIFY=1 vitest run --config vitest.hosted-follow-ups.config.mts");
    expect(scripts.build).toBe("NEXT_TELEMETRY_DISABLED=1 next build");
  });

  it("launcher: validates first, runs `next dev` attached, loads no env file wholesale and deletes nothing", () => {
    expect(launcher).toContain("validateQaEnv(");
    expect(launcher).toContain("inspectQaCache(");
    expect(launcher).toContain("isPortAvailable(");
    expect(launcher).toContain("buildQaChildEnv(process.env, env)");
    expect(launcher).toContain('stdio: "inherit"');
    expect(launcher.indexOf("writeQaMarker(")).toBeLessThan(launcher.indexOf("spawn(process.execPath"));
    expect(launcher.indexOf("isPortAvailable(")).toBeLessThan(launcher.indexOf("writeQaMarker("));
    expect(launcher).toContain("unexpectedDotenvVariables(");
    expect(launcher.indexOf("unexpectedDotenvVariables(")).toBeLessThan(launcher.indexOf("writeQaMarker("));
    for (const forbidden of ["detached", "--env-file", "rmSync", "rm(", "unlink", "\"build\"", 'from "dotenv"']) expect(launcher, forbidden).not.toContain(forbidden);
  });

  it("type-checks and lints around the QA cache, which Git ignores", () => {
    const include: string[] = JSON.parse(read("tsconfig.json")).include;
    expect(include).toEqual(expect.arrayContaining([".next-qa/types/**/*.ts", ".next-qa/dev/types/**/*.ts"]));
    expect(read("eslint.config.mjs")).toContain('".next-qa/**"');
    const gitignore = read(".gitignore").split(/\r?\n/);
    expect(gitignore).toContain("/.next-*/");
    expect(gitignore.some((l) => /^\.env\*$/.test(l))).toBe(true);
  });

  it("the app reads no public variable other than the two Supabase values", () => {
    const found = new Set<string>();
    const visit = (path: string) => {
      if (statSync(path).isDirectory()) return readdirSync(path).forEach((n) => visit(join(path, n)));
      if (!/\.(ts|tsx)$/.test(path) || /\.test\.tsx?$/.test(path)) return;
      for (const m of readFileSync(path, "utf8").matchAll(/process\.env\.(NEXT_PUBLIC_\w+)/g)) found.add(m[1]);
    };
    visit(resolve(ROOT, "src"));
    expect([...found].sort()).toEqual(["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_URL"]);
  });
});
