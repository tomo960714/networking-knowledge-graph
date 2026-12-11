# Browser (end-to-end) testing

Playwright drives a real Chromium against a **local production build** of the
app connected to a **dedicated Supabase test project**. Browser tests never
use the project configured in `.env.local`.

> Use a test project that holds no real user data. The suite creates and
> deletes records in the test account it is given, and the safeguards below
> are designed around a project that exists only for testing.

## 1. One-time setup of the test project

Setup is manual; the tooling never creates projects, applies migrations,
changes project settings or creates accounts.

1. **Create a dedicated project** in the Supabase Dashboard (e.g.
   `networking-graph-test`). Free-tier projects pause after a period of
   inactivity; resume the project before running tests.
2. **Apply every migration, in order.** In the *test* project open
   **SQL Editor → New query** and run each file in `supabase/migrations/` in
   filename (timestamp) order, one at a time:
   1. `20261128120000_initial_schema.sql`
   2. `20261130120000_follow_ups.sql`

   Each should finish with "Success. No rows returned". Confirm the project
   name in the Dashboard before running anything. The pre-check and
   verification scripts for each migration are listed in the
   [README](../README.md#database-setup).
3. **Disable public sign-ups:** **Authentication → Sign In / Providers →
   Email** → turn off "Allow new users to sign up" (keep the Email provider
   enabled).
4. **Keep the default row limit:** **Project Settings → Data API → Max rows**
   stays at **1000**. The tests check that the app loads lists larger than
   this limit.
5. **Create the test account:** **Authentication → Users → Add user → Create
   new user** with an `@example.invalid` address (e.g.
   `e2e-runner@example.invalid`), a strong password, and **Auto Confirm User**.
6. **Local credentials:** copy `.env.e2e.example` to `.env.e2e.local` and fill
   in the test project's URL and publishable key (Project Settings → API Keys
   / Data API) and the test account's email and password. Do not edit
   `.env.local`; it stays pointed at your regular project.

## 2. Safety guards (checked before anything runs)

- `.env.e2e.local` must define both Supabase values, `E2E_EMAIL` and
  `E2E_PASSWORD`. Nothing falls back to `.env.local`.
- The key must be a modern publishable key (`sb_publishable_…`); secret
  keys and legacy JWT keys (anon or service_role) are refused, as in the
  application itself.
- The test project URL must differ from the URL in `.env.local` (compared
  without printing either).
- `E2E_EMAIL` must end in `@example.invalid`.
- An unquoted `#` in a value (which would silently truncate it) stops the run;
  quote such values: `E2E_PASSWORD='…'`.
- The app under test is built into its own folder (`.next-e2e`; offline smoke:
  `.next-e2e-smoke`) with the test project's values and served on
  `127.0.0.1:3200`, so the regular build and dev server are unaffected.
- Before any test, the runner signs in to the test project and stops if the
  test account holds anything that is not test data (names not starting with
  `E2E-`). Leftovers of earlier runs are listed, never deleted automatically.
- Values are never printed; failures name the variable, not its value. The
  stored test session (`e2e/.auth/`) is deleted after every run; traces
  (which would contain it) are off unless `E2E_TRACE=1`.

## 3. Test data and cleanup

- Every run has a unique run id; every record a test creates carries it in
  its name (e.g. `E2E-lx3k9ab Jane`).
- Each created record's **id** is registered as soon as it exists.
- Cleanup (when the test worker finishes, also when tests fail; per dataset in
  the performance run) deletes **only the registered ids** — newest first, in
  batches that list the ids explicitly — as the test account. Deleting an
  entry also removes its own notes, relationships and position (database
  cascade); nothing else is touched.
- A read-only check then lists anything still carrying the run id. If cleanup
  fails or something remains, the run reports the affected ids and stops; it
  never widens the deletion.
- A hard kill (e.g. `SIGKILL`) skips cleanup. Nothing is deleted then; the
  next run lists the leftover `E2E-…` records. Delete a leftover `e2e/.auth/`
  folder yourself — it holds test-session tokens.

## 4. Running

Building and testing are **separate commands**, so the memory peak of
`next build` never overlaps with Chromium. A test run never builds: before
`next start` it checks (`scripts/e2e-build.mjs verify`) that a complete build
for the same target exists and is newer than the source, and stops otherwise.

```bash
npx playwright install chromium        # once
npm run build:e2e                      # production build for the test project → .next-e2e
npm run test:e2e                       # starts that build and runs the specs (never the performance suite)
npm run test:e2e -- e2e/auth.spec.ts   # a single file
npm run test:e2e:report                # open the last HTML report
```

Browser settings for every run: one worker, one Chromium, serial, **no
retries, stop at the first failure** (`maxFailures: 1`), headless, hardware
GPU disabled (`--disable-gpu`; the app uses no WebGL or canvas). No
`--disable-features=…` flag is passed on purpose: Playwright sets its own list
and Chromium honours only the last one.

Reports are kept per mode. Playwright empties a mode's folders when that mode
starts a run; other modes' folders are untouched:

| Mode | Report | Results |
| --- | --- | --- |
| Regular | `playwright-report/` | `test-results/` |
| Offline smoke | `playwright-report-smoke/` | `test-results-smoke/` |
| Performance | `playwright-report-perf/` | `test-results-perf/` |

`--list` writes no HTML report.

### Performance suite (opt-in)

Seeds 100, 300 and 500 synthetic entries in the test project and measures
graph and list interactions. It is locked twice: the `performance` Playwright
project exists only when `E2E_PERF=1`, and the spec skips itself otherwise.
Only `npm run test:e2e:perf` sets it; `npm run test:e2e` forces `E2E_PERF=0`.
Each run writes a new timestamped file `e2e/.perf/results-<date>T<time>.json`
(git-ignored); existing files are never overwritten. Optional:
`E2E_PERF_SIZES=100,300`.

### Offline smoke test (no Supabase, no records)

`e2e/smoke.spec.ts` contains two tests:

1. Chromium reports, via DevTools `SystemInfo.getInfo` (no page opened), only
   software/disabled GPU feature statuses including Vulkan, no hardware
   renderer, and `--disable-gpu` in its command line. Missing or unknown data
   fails the test as "inconclusive" (`e2e/support/gpu-status.ts`).
2. A protected page (`/tasks`) redirects to the login page when signed out.

The smoke mode needs **no env file**: `E2E_SMOKE=1` uses the built-in
placeholder `https://offline-smoke.invalid` (`.invalid` never resolves), a
synthetic key in the publishable-key format the application requires
(`sb_publishable_offline_smoke_synthetic`, not a credential) and no
account. It never reads `.env.e2e.local` or `.env.local`, uses its own build
folder (`.next-e2e-smoke`, checked by `verify`), and has no global
setup/teardown and no stored session.

```bash
npm run build:e2e:smoke     # → .next-e2e-smoke
npm run test:e2e:smoke      # only the smoke project exists in this mode
npm run test:e2e:smoke:gpu  # GPU check only, no Next.js server, no build needed
```

`test:e2e:smoke:gpu` sets `E2E_NO_SERVER=1`: no `webServer`, and the
configuration filters out every test except the GPU check.
`E2E_SMOKE_REDIRECT_ONLY=1` (with `E2E_SMOKE=1`) similarly selects only the
redirect test. Invalid combinations of these flags are refused by the
configuration (`tests/server/playwright-config.test.ts`).

### Resource-constrained machines

On machines with limited memory or unstable graphics drivers, run the build
and the tests one after the other, never at the same time, and consider
running each inside a memory-limited process group. On Linux with systemd:

```bash
systemd-run --user --scope -p MemoryMax=6G -p MemorySwapMax=0 npm run build:e2e:smoke
systemd-run --user --scope -p MemoryMax=3G -p MemorySwapMax=0 npm run test:e2e:smoke
```

### Other options

`E2E_PORT` (default 3200), `E2E_TRACE=1` (keep traces of failures — they
contain test-session tokens; delete them afterwards).

## 5. What the specs cover

| File | Covers |
| --- | --- |
| `auth.spec.ts` | Redirects of every protected route (including `/dashboard` and `/people/<id>/prepare`), wrong password, sign-in (lands on the dashboard), reload, sign-out |
| `entries.spec.ts` | Create/edit task, company, person (persisted), subtask, navigation, duplicate warning, cancelled creation, delete confirmation |
| `relationships.spec.ts` | Create, edit, delete, two per pair, direction kept, task–task not offered |
| `meetings.spec.ts` | Meeting, recommended person from it (inline, status Recommended), link, navigation both ways, status persists, change/remove origin |
| `graph.spec.ts` | Load, select (click + keyboard), Focused + depth, search, filters, collapse, drag + reload, drag-to-connect |
| `autosave.spec.ts` | Persistence, rapid edits, section switch, offline + reconnect, sign-out protection, expired session + recovery |
| `accessibility.spec.ts` | axe (WCAG 2.1 A/AA, serious + critical fail), keyboard sign-in, dialog focus, focus indicator, four viewport sizes |
| `performance.spec.ts` | Opt-in (`E2E_PERF=1`) timings at 100/300/500 entries |
| `smoke.spec.ts` | Offline (`E2E_SMOKE=1`): no hardware GPU in Chromium, one signed-out redirect |

## 6. Run history and known limitations

| Run | Date | Configuration | Result |
| --- | --- | --- | --- |
| Full authenticated suite | 2026-11-29 | Before the guarded configuration | 39/39 passed, cleanup complete |
| Performance suite | 2026-11-29 | Before the guarded configuration | 4/4 passed, datasets removed |
| Offline smoke: GPU check | 2026-11-30 | Current guarded configuration | Passed |
| Offline smoke: signed-out redirect | 2026-11-30 | Current guarded configuration | Passed |

These are historical results. None of the suites has been run since; in
particular:

- The full authenticated suite and the performance suite have not been
  re-run under the current guarded configuration (`maxFailures: 1`,
  explicit `--disable-gpu`, separate build step), nor against the current
  application. The `auth.spec.ts` additions for the dashboard and meeting
  preparation have never been run.
- The offline smoke test has not been re-run since the offline key became
  a synthetic publishable-format value (December 2026); that value is
  checked by the unit tests of the configuration.
- Features added after the browser suite was written are not covered by
  any spec: People status grouping, the follow-up interface, the
  after-meeting workflow, the dashboard and meeting preparation (including
  printing). They are covered by unit, component (jsdom) and database tests,
  and their main workflows passed manual acceptance in a browser; see
  [ROADMAP.md](ROADMAP.md#verification-status).
- Chromium only; no Firefox or WebKit.
- Not covered: two tabs editing the same record (documented last-save-wins
  behaviour), visual details such as colours and label placement, database
  outages during page load (the error page is unit-tested only), and touch
  gestures on real devices (only viewport sizes are emulated).

## 7. Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| "E2E configuration error: … is missing" | Fill in `.env.e2e.local` (see §1.6). |
| "… must not be the real project" | `.env.e2e.local` points at the same project as `.env.local`; use the test project. |
| Sign-in fails with "Invalid login credentials" | Wrong test password, or the user was not created / not auto-confirmed in the test project. |
| A value containing `#` is rejected | Wrap it in single quotes: `E2E_PASSWORD='…'`. |
| Everything times out at login | Test project paused (resume it) or no network. |
| Sessions fail randomly | System clock not synchronized; Supabase tokens are validated against the local clock. |
| Chromium does not start | Run `npx playwright install chromium` (and install missing system libraries listed in the error). |
| Port 3200 in use | Stop the other process, or set `E2E_PORT`. |
| "E2E build: no complete … build" / "built for a different target" / "source changed" | Run `npm run build:e2e` (or `build:e2e:smoke`) first; test runs never build. |
| Smoke test 1 fails ("hardware accelerated" / Vulkan) | GPU flags are not effective in this environment; stop and investigate before running other browser tests. |
