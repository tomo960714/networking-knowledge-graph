# Networking Knowledge Graph

A private-workspace web application for mapping professional capabilities,
companies, people and the relationships between them, and exploring that
network as an interactive graph.

## The problem

Professional networking produces information that is hard to keep in one
place: who works where, who recommended or introduced whom, what was
discussed in a meeting, and which people and companies are relevant to which
skills. Contact lists and notes apps store these facts separately; the
connections between them, which are often the most useful part, get lost.

This application stores entries (capabilities, companies, people), typed
relationships between them, and dated notes and meetings, and lets you
navigate the result as a graph, for example "everyone within two steps of
this company" or "who did I meet through this person".

## Intended audience

Individuals who manage their own professional network, for example during
a job search, career change or business development, and who want a
structured, private alternative to spreadsheets and free-form notes. Each
account is a private workspace; the application is not a shared or team CRM.

## Features

- **Entries:** tasks (capabilities, with a subtask hierarchy), companies and
  people, with search and duplicate warnings.
- **Relationships:** typed and/or labelled links (e.g. *works at*,
  *recommended*, *introduced me to*) with direction, confidence and
  description; type rules restrict which entry kinds they connect.
- **Notes and meetings:** dated notes on any entry; structured meeting notes
  for people; relationships can record the meeting they came from; a
  networking summary per person.
- **Dashboard** (the default page after signing in): overdue follow-ups,
  follow-ups due in the next 7 days, follow-ups without a due date and
  recently completed ones across all entries (managed in place),
  reconnect suggestions based on recorded meetings, recommended contacts,
  recent meetings and contact-status counts — all derived from the loaded
  workspace, by the browser's local date.
- **Meeting preparation** (`/people/<id>/prepare`, "Prepare for meeting"
  in a person's Overview): a read-only, printable briefing from recorded
  data — the person's recorded details, meeting summary and full meeting
  history (past and future-dated records kept apart), open follow-ups linked
  to the person or from their meetings, recommendations and introductions,
  related companies, capabilities and people, notes, and follow-ups
  completed since the last meeting. Printing uses the browser's own print
  dialog (which can save as PDF) and includes collapsed content.
- **Follow-ups** at the top of every entry's Overview: grouped into
  overdue, upcoming, no due date and completed (by the browser's local
  date), with create, edit, complete / reopen, move to another entry and
  delete; links to the meeting a follow-up came from; similar-title
  warnings; retry-safe creation.
- **After this meeting:** an optional workflow on each saved meeting that
  suggests follow-ups from its free-text next steps (editable drafts,
  deterministic parsing, no AI), creates the selected ones in one retry-safe
  batch, offers thank-you follow-ups for the people who recommended or
  introduced the person, marks the person as Met and records recommended
  people — each only when you confirm it.
- **Tags** for companies and people; contact-status filtering and grouping
  for people.
- **Interactive graph:** full and focused views (depth 1–3), search,
  filters, collapsible task hierarchies, drag to arrange and drag to connect,
  keyboard access.
- **Autosave** with ordered, retryable saves; edits are protected on
  sign-out, tab close, offline periods and expired sessions.
- **Account:** signed-in users change their own password (current password
  verified by Supabase Auth; other sessions signed out). There is no
  sign-up and no email-based recovery; accounts and password resets are
  handled by the project owner.

Planned features and current limitations are listed in the
[roadmap](docs/ROADMAP.md).

## Technology

- Next.js 16 (App Router, Server Actions) · React 19 · TypeScript 5
- Tailwind CSS 4 · shadcn/ui (Radix)
- Supabase: PostgreSQL with Row Level Security, Supabase Auth, `@supabase/ssr`
- React Flow (`@xyflow/react`) for graph rendering
- Vitest, React Testing Library (jsdom) and PGlite (in-process PostgreSQL)
  for unit, component and database tests
- Playwright (Chromium) with axe-core for browser and accessibility tests

## Architecture

Pages are Server Components that verify the session and load the user's
workspace through Supabase with the user's own session. All writes go
through Server Actions that verify the user first. The database enforces
ownership with Row Level Security and composite foreign keys, so every row is
tied to its owner and cross-user references are rejected. Graph logic (focus,
filters, collapsing, placement, edge routing) is pure TypeScript; React Flow
only renders it.

Details: [ARCHITECTURE.md](docs/ARCHITECTURE.md) (application layers) and
[DATA_MODEL.md](docs/DATA_MODEL.md) (schema, integrity and security rules).

```
src/app/            Routes: login, protected sections, Server Actions
src/components/     UI: entries, connections, notes, tags, network graph, autosave
src/lib/            Auth, data access, validation, graph logic, autosave (framework-free)
supabase/           Migrations and SQL verification scripts
tests/              Unit, component, server and database tests (Vitest)
e2e/                Browser tests (Playwright)
docs/               Technical documentation
```

## Getting started

### Requirements

- Node.js 24 or later
- A Supabase project
- A synchronized system clock (Supabase token expiry is checked against it)

### Install and configure

```bash
npm install
cp .env.example .env.local
```

Fill in `.env.local` with your project's URL and **publishable** key
(Dashboard → Project Settings → API Keys / Data API). Only a modern
publishable key (`sb_publishable_…`) is accepted: the app refuses secret
keys, legacy JWT keys (anon or service_role) and malformed values, naming
the variable but never printing its value.

### Database setup

Migrations are applied manually in the Supabase **SQL Editor**, in order.
Each has a read-only pre-check and verification scripts in
`supabase/verification/`:

| # | Migration | Pre-check | Verify after applying |
| --- | --- | --- | --- |
| 1 | `20261128120000_initial_schema.sql` | `00_precheck.sql` | `01_verify_schema.sql`, `02_verify_integrity.sql` |
| 2 | `20261130120000_follow_ups.sql` | `10_precheck_follow_ups.sql` | `11_verify_follow_ups_schema.sql`, `01_verify_schema.sql`, `12_verify_follow_ups_integrity.sql` |

For each migration: run the pre-check, run the migration file (each is a
single transaction), then run its verification scripts. The integrity scripts
roll back every change they make. Expected results for the follow-up migration
are described in
[DATA_MODEL.md](docs/DATA_MODEL.md#applying-the-follow-up-migration-manual).
`npm test` runs every migration and verification script against PGlite
before anything touches a hosted project.

There is no seed data; the application starts empty.

### Accounts

The application has no sign-up page. In the Supabase Dashboard:

1. **Authentication → Sign In / Providers → Email:** turn off
   "Allow new users to sign up".
2. **Authentication → Users → Add user:** create each account with email and
   password and tick *Auto Confirm User*.

### Run

```bash
npm run dev        # http://localhost:3000
```

## Scripts and testing

| Command | Purpose | Uses a hosted project? |
| --- | --- | --- |
| `npm run dev` | Development server | Your project (`.env.local`) |
| `npm run build` / `npm start` | Production build / serve locally | Your project |
| `npm run lint` | ESLint | No |
| `npm run typecheck` | Route type generation + `tsc` | No |
| `npm test` | Unit, component, server and database tests (Vitest, PGlite) | No |
| `npm run check` | Lint + typecheck + tests | No |
| `npm run build:e2e` / `npm run test:e2e` | Build for, then run, browser tests | Dedicated test project only |
| `npm run build:e2e:smoke` / `npm run test:e2e:smoke` | Offline browser smoke test | No |
| `npm run test:e2e:perf` | Opt-in browser performance run (synthetic data) | Dedicated test project only |
| `npm run test:e2e:report` | Open the last browser-test report | No |
| `npm run verify:hosted` | Auth/RLS verification through the real Data API | Yes, with two temporary accounts |
| `npm run verify:hosted:follow-ups` | Follow-up verification through the real Data API (needs `CONFIRM_TEST_PROJECT`) | Dedicated test project only, two temporary accounts |

- **Browser tests** use a separate Supabase test project configured in
  `.env.e2e.local` (template: `.env.e2e.example`). The runner refuses to start
  if that configuration is incomplete, matches `.env.local`, or uses an
  account outside `@example.invalid`; it deletes only the records it tracked.
  See [E2E_TESTING.md](docs/E2E_TESTING.md).
- **Hosted RLS verification** signs in as two temporary accounts and checks
  that neither can read or change the other's data. The follow-up
  verification runs only against the test project in `.env.e2e.local`,
  confirmed per run. See [HOSTED_RLS_TESTING.md](docs/HOSTED_RLS_TESTING.md).

Prefer dedicated test projects over projects containing real user data for
every test that touches a hosted database.

Next.js telemetry is disabled in the npm scripts.

## Security and data isolation

- Every table has Row Level Security; policies give the `authenticated` role
  access only to rows where `owner_id = auth.uid()`. The `anon` role has no
  privileges, and `TRUNCATE` is revoked.
- `owner_id` is set by the database from the session; the application never
  sends it, and validation rejects it.
- References between rows use composite foreign keys that include
  `owner_id`, so a row can never point at another user's data, even with a
  known id.
- Server code uses only the publishable key and the signed-in user's
  session. No service-role key is used by the application.
- Sessions are validated server-side (`getClaims()`) in every page and every
  Server Action.
- Signed-in users can change their own password (**Account**); Supabase Auth
  verifies the current password ("Require current password when updating"
  must be enabled on the project). Other sessions are signed out afterwards;
  already-issued access tokens stay valid until they expire (1 hour).
- Every response carries a limited set of security headers (framing,
  `<base>`, plugins, form targets, MIME sniffing, referrer, permissions).
  The Content-Security-Policy does not restrict scripts, so it is not
  comprehensive cross-site-scripting protection. See
  [DEPLOYMENT.md](docs/DEPLOYMENT.md#5-security-headers).

Isolation is tested locally against the real migrations with simulated
Supabase roles, and through the hosted Data API with two real accounts (see
[Current status](#current-status) for scope).

Environment files (`.env.local`, `.env.e2e.local`) contain credentials and
are excluded from version control; only the `.example` templates are tracked.

## Current status

Under active development; run locally only. **Not deployed, and not
production-ready.** An invite-only alpha for a few trusted testers is being
prepared: the application side (password change, security headers, Node 24
and Frankfurt region configuration) is in place and has passed manual
checks on the test project, including a direct Auth API check that the
current password is enforced. No hosting project or alpha database exists
yet and no deployed check has run. See [DEPLOYMENT.md](docs/DEPLOYMENT.md).

**Implemented:** all features listed above (Milestones 1–6, including
follow-ups, the after-meeting workflow, the dashboard and meeting
preparation).

**Automated verification:**

- `npm run check` (lint, typecheck, 1,296 unit, component, server and
  database tests) passes. Component tests run in a simulated browser
  (jsdom); database tests run the real migrations in PGlite with simulated
  Supabase roles.
- Hosted verification through the real Data API on a dedicated test
  project: the initial schema's Auth/RLS checks and the follow-up checks
  (30/30, December 2026) passed.
- Browser (Playwright) tests: the full suite last passed on 2026-11-29,
  before the current guarded test configuration and before the follow-up
  interface, after-meeting workflow, dashboard and meeting preparation were
  added; those features have no browser tests. Only the offline smoke tests
  have run under the current configuration (2026-11-30). See
  [E2E_TESTING.md](docs/E2E_TESTING.md#6-run-history-and-known-limitations).
- `npm audit`: no known vulnerabilities at the last check (December 2026).

**Manual verification:** a consolidated manual acceptance in a real browser
(December 2026) covered authentication, core networking, the meeting and
after-meeting workflow, the dashboard, meeting preparation, printing
(collapsed and multipage content, dark theme), deletion and data integrity,
general usability (≈375 px width, light and dark themes, basic keyboard
navigation) and date handling. The one defect it found was fixed and
retested.

**Not yet verified:** detailed screen-reader and accessibility testing,
exhaustive concurrency (several tabs or devices), manual recovery from lost
responses, real midnight rollover and extreme time zones, printing in other
browsers, browser performance benchmarks, a current production build, and
operation as a multi-user service. The application has been used by a
single user; data isolation between accounts is enforced by Row Level
Security and tested, but no deployment exists yet.

**Known limitations:** see the [roadmap](docs/ROADMAP.md#known-limitations).

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Data model](docs/DATA_MODEL.md)
- [Browser testing](docs/E2E_TESTING.md)
- [Hosted Auth/RLS verification](docs/HOSTED_RLS_TESTING.md)
- [Deployment (invite-only alpha)](docs/DEPLOYMENT.md)
- [Roadmap](docs/ROADMAP.md)

## License

No license has been selected yet.
