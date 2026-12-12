# Architecture

A Next.js App Router application backed by Supabase (PostgreSQL + Auth).
The browser talks to Next.js only; Next.js talks to Supabase with the signed-in
user's session and the **publishable** key, so every query is subject to Row
Level Security. Schema, constraints and policies are described in
[DATA_MODEL.md](DATA_MODEL.md); this document covers the application layers.

```
Browser ──► src/proxy.ts (session refresh, signed-out redirect)
        ──► Server Components (pages)  ──► loadWorkspace() ──┐
        ──► Server Actions (runAction) ──► src/lib/db/*  ─────┼──► Supabase Data API ──► PostgreSQL + RLS
                                                              │     (user session, publishable key)
Client state: WorkspaceProvider (reducer) + autosave registry ┘
```

## Authentication and authorization

- **Sign-in:** email and password on `/login` (Supabase Auth via
  `@supabase/ssr`, session in cookies). There is no sign-up page; accounts
  are created by an administrator in the Supabase Dashboard, and public
  sign-ups should be disabled on the project.
- **Proxy** (`src/proxy.ts` → `src/lib/supabase/proxy.ts`): refreshes the
  session cookie on every request and redirects signed-out page requests to
  `/login?next=…`. Server Action requests (`next-action` header) are not
  redirected, so the action itself can answer "signed out" and the client can
  offer recovery instead of treating it as a network failure. The routing
  decision is a pure, tested function (`src/lib/auth/routing.ts`), which also
  restricts `next` to same-app paths. Without a valid `next`, signing in (and
  `/`) leads to `/dashboard`; valid deep links are kept.
- **Pages:** `requireSession()` (`src/lib/auth/session.ts`) runs in the
  protected layout **and** in every page. It validates the access token with
  `getClaims()` (signature and expiry); cookie contents alone are never
  trusted.
- **Server Actions:** every action is wrapped in `runAction()`
  (`src/lib/actions/run.ts`), which verifies the user before touching data,
  runs the work with that user's Supabase client, and converts errors into a
  serializable `{ ok, data } | { ok: false, kind, message, fieldErrors }`.
  Besides input, constraint, not-found and session failures, `kind`
  distinguishes `retryable` (serialization failure or deadlock: rolled
  back, safe to repeat), `unavailable` (no usable answer — no connection, a
  gateway error or an unreadable response: the change may have been
  applied) and `id_conflict` (a client-generated id is taken by a different
  record). A code-less 4xx from the API gateway is a definitive rejection,
  not `unavailable`. A token rejected by the Data API (`PGRST301`–`PGRST303`)
  offers "sign in again" like an expired session, but its message does not
  claim the session expired (it may also be a wrong clock or configuration).
  Autosave treats the new kinds as server failures: drafts are kept and
  only a manual Retry re-sends them; nothing is retried automatically.
  Unexpected errors are logged by type only, never with request data.
- **Authorization is enforced by the database.** `owner_id` defaults to
  `auth.uid()` and is never accepted from the browser (validators reject it);
  RLS limits every row to its owner. The proxy and page checks are for user
  experience; RLS is the security boundary.
- **Password change** (`/account`, `src/app/actions/account.ts`): the
  account is the verified session's user (no email or id from the form).
  The policy (`src/lib/auth/password.ts`: ≥ 12 characters, upper-case,
  lower-case and digits, ≤ 72 UTF-8 bytes, different from the current one,
  matching confirmation; never trimmed) is checked on the server before the
  request. `updateUser({ password, current_password })` is sent once;
  Supabase Auth verifies the current password ("Require current password
  when updating" must be enabled). Auth errors are classified by status and
  code, never by message: definitive refusals (not changed), signed out,
  and uncertain (network, 5xx, unreadable answer — may have changed; the
  user is guided, nothing is retried). After a confirmed change,
  `signOut({ scope: "others" })`; its failure is reported as "changed, other
  sessions not confirmed signed out". The form keeps passwords only in
  uncontrolled inputs (never in state, storage, URL or the unsaved-changes
  registry). Already-issued access tokens are not revoked.
- **Security headers:** `next.config.ts` adds a limited set to every path
  (`src/lib/security/headers.ts`): a CSP restricted to `frame-ancestors`,
  `base-uri`, `object-src` and `form-action`, `X-Frame-Options: DENY`,
  `nosniff`, `Referrer-Policy: no-referrer` and a restrictive
  `Permissions-Policy`. Scripts and styles are not restricted (Next.js
  inline scripts, React Flow inline styles); a nonce-based CSP and HSTS are
  deferred.
- **Configuration:** `src/lib/env.ts` validates the public Supabase URL and
  key. Only a modern publishable key (`sb_publishable_…`) is accepted;
  secret keys, legacy JWT keys (anon or service_role) and malformed values
  are rejected, and errors name the variable without its value.

## Database access

- `src/lib/db/` holds one module per area (`entries`, `notes`,
  `relationships`, `tags`, `positions`, `follow-ups`) with typed functions over the
  Supabase client. Types are hand-written in `database.types.ts`;
  `tests/db/schema-sync.test.ts` fails if they drift from the migrations.
- `src/lib/validation/` mirrors the database CHECK constraints so the UI can
  report field errors before a round-trip; the database remains authoritative
  (`tests/db/validation-agreement.test.ts`).
- PostgREST errors are mapped to typed `DataError`s (`errors.ts`), matched by
  constraint name so messages survive PostgreSQL version differences. Raw
  database messages are not passed to the browser unless written for users
  by our own functions.
- **Retry-safe creation:** follow-ups are created through one
  `create_follow_ups()` call per request, with ids generated by the client
  before the first attempt. Repeating the identical request returns the
  existing rows instead of creating copies; the caller's obligations are
  documented in `src/lib/db/follow-ups.ts` and
  [DATA_MODEL.md](DATA_MODEL.md#retry-safe-creation-create_follow_upsp_items-jsonb).
- **Reconciliation reads:** an uncertain creation (no usable answer) is
  resolved only by an authenticated read of its ids — `findFollowUp(id)` for
  one follow-up, `findFollowUpsByIds(ids)` (1–50 ids, one `id in (…)`
  query, RLS-scoped) for a batch. A failed or unreadable read is an error,
  never an empty result; workspace data and `router.refresh()` never resolve
  an uncertain creation.
- **Deletes verify their effect:** `deleted()` requires that a row was
  actually removed. A delete that matches nothing (already deleted elsewhere,
  or hidden by RLS) reports a "reload the page" message instead of a false
  success.
- Multi-row operations that must be atomic (deleting a task subtree, keeping
  children, retry-safe follow-up creation) are PostgreSQL functions declared
  `SECURITY INVOKER`, so RLS applies inside them.

## Pagination

PostgREST caps each response (Supabase default: 1,000 rows), and a capped
response is otherwise indistinguishable from a complete one. Every list query
goes through `fetchAll()` (`src/lib/db/client.ts`):

- requests `count: "exact"` with a stable order ending in a unique column;
- advances by the number of rows actually received, so a lower server cap
  also works;
- throws on any failed page, and throws if the server reports more rows than
  it returns — a partial list is never shown or used.

This matters beyond display: with a truncated list of node positions, the
graph would treat entries as unplaced and overwrite their saved positions.

## Workspace state

- Each section page (`/dashboard`, `/network`, `/tasks`, `/companies`,
  `/people`, and meeting preparation) loads
  the whole workspace on the server in one parallel batch
  (`src/lib/workspace/load.ts`): entries, relationships, types, tags, the
  section's notes, all meeting notes and all follow-ups (open and
  completed). Any failed list fails the whole load; nothing is shown as an
  empty list by mistake.
- `WorkspaceProvider` (`src/components/workspace/`) holds a client copy in a
  reducer. Successful actions update it locally with the rows the database
  returned; `router.refresh()` replaces it with fresher server data. Local
  deletes mirror the database cascades (e.g. deleting a meeting clears the
  meeting reference of its follow-ups; deleting an entry removes its
  follow-ups).
- Local deletes and the deletion confirmations share one set of cascade
  rules for follow-ups (`src/lib/follow-ups/cascade.ts`): the counts shown
  before deleting a person, company, task, task subtree or meeting are
  computed exactly as the reducer applies them afterwards.
- Follow-up changes are server-confirmed, not optimistic: the list changes
  only with the row the database returned. Dates are grouped by the
  browser's local calendar date (`src/lib/dates/local-date.ts`, which also
  provides the dashboard's 7-day window); date-only due dates are never
  converted to timestamps, and the date-based groups render only in the
  browser, so server and browser output agree.
- Selection and filters that should survive navigation live in the URL
  (`?selected=…`, `?note=…`, `?status=…`, `?group=status`), updated through
  the History API without a reload.
- Lists, search and filtering run in the browser over the loaded data.

## Dashboard

- **Data:** `/dashboard` uses the People page's workspace load
  (`loadWorkspace(db, "person")`: every person note, so every meeting) — no
  extra queries; a failed load shows the error page, never an empty
  dashboard.
- **Derivation** (`src/lib/dashboard/derive.ts`, pure and unit-tested):
  `deriveDatedDashboard` (follow-up sections, the later count, reconnect
  suggestions, recent meetings; needs the local date, so it runs only in the
  browser and again at local midnight) and `derivePeopleOverview`
  (empty-workspace check, recommended contacts, status counts; date-free).
  Follow-up sections reuse `groupFollowUps`; Recently completed compares the
  local calendar date of `completed_at` (`localDateOf`) with today and the
  previous 13 days (a future date is excluded). Recommendation recency uses
  the originating meeting's date, else the UTC date of the relationship's
  `created_at` (never `updated_at`); ties by `created_at`, then id.
- **Shared follow-up actions:** `useFollowUpActions`
  (`src/components/follow-ups/use-follow-up-actions.tsx`) holds the
  server-confirmed mutations used by both the Overview and the dashboard —
  complete / reopen, edit, move, delete, pending guards, failure toasts with
  Retry, sign-in recovery, `not_found` handling and the dialogs. Each view
  supplies only its grouping, focus targets and announcements through
  callbacks.
- **Focus:** after a change the dashboard tries a list of focus candidates
  (the row, its neighbours in the visible list, the section heading),
  skipping anything hidden; collapsed sections are never expanded by a
  change. Section headings are focusable targets for the summary links.

## Meeting preparation

- **Route:** `/people/[personId]/prepare` (under People: no navigation item
  of its own). The page calls `requireSession()`, reuses
  `loadWorkspace(db, "person")` (RLS, complete pagination, a failure goes to
  the error page) and looks the person up in that load. A missing, deleted,
  invalid or another account's id is simply not in the load and gets the
  same `notFound()` page; no query uses the raw id.
- **Server-side selection** (`selectPreparation`, `src/lib/meeting-prep/`):
  only the selected person's context reaches the browser — their recorded
  fields, tags, meetings and notes, follow-ups linked to them or from a
  meeting with them (one filter, so each appears once), and their direct
  relationships grouped per counterpart. Other entries become narrow
  references (id, kind, name; task path), and another person's meeting only
  id, owner, date and label. No `WorkspaceProvider`: the page is read-only
  and calls no Server Actions.
- **Browser derivation** (`derivePreparation`): with the local date
  (`useLocalToday`, updated at midnight): meetings dated today or earlier are
  past, later ones future-dated; the last past meeting and days since; open
  follow-up groups (`groupFollowUps`); follow-ups completed on or after the
  last meeting's date (`localDateOf`), not after today. Meetings and notes
  share one comparator with the dashboard (`compareNotesNewestFirst`: date,
  creation time, id).
- **Printing:** `window.print()`. Collapsed disclosures and "Show all"
  remainders are rendered with `hidden` and `data-print-expand`; a print
  stylesheet scoped to pages containing `[data-prep-root]` (`globals.css`)
  shows them, hides navigation and screen-only controls, unclips the app
  frame's height / overflow (`data-app-*` hooks) and uses light,
  black-on-white tokens.
- **Entry points:** "Prepare for meeting" in the person Overview (it first
  flushes the person's pending autosave, so the server-loaded page never
  shows an older value) and "Prepare" on dashboard reconnect suggestions.

## After-meeting workflow

- **Entry and hosting:** opened from a saved meeting card (never while the
  meeting's autosave is pending, unsaved or failed, so it always starts
  from the stored next steps). `AfterMeetingProvider`
  (`src/components/after-meeting/`) hosts the modal in the person's details
  panel, above the tabs, so collapsing a card, switching tabs or a workspace
  refresh keeps its drafts and attempts.
- **Pure model** (`src/lib/follow-ups/`): `parse-next-steps.ts`
  (deterministic suggestions; the meeting text is never changed),
  `after-meeting.ts` (draft rows, default selection, the 50-item limit,
  duplicate categories and acknowledgement keys, batch building, referrers)
  and `batch-attempt.ts` (the batch retry state machine: frozen payloads,
  sticky uncertainty, reconciliation into matching / differing / missing,
  explicit re-sending of missing items with their original ids, replacement
  drafts only after an id conflict and a completed read).
- **Independent actions:** follow-up creation (one `create_follow_ups()`
  call per confirmed batch), "Mark as Met" (the person's existing autosave
  controller — no second status-saving path) and recording a recommendation
  (`AddConnection` with `preset="recommendation"`: people only, type,
  direction and meeting fixed). They are confirmed and reported separately
  and are not one transaction.

## Graph modeling and rendering

- **Pure model** in `src/lib/graph/`: building the graph from workspace data,
  focus distance (measured on the full graph before filters), filters
  (strict or contextual), task-hierarchy collapsing with hidden-item counts,
  edge grouping per entry pair, deterministic placement of new entries, edge
  routing and label placement, search. All of it is unit-tested without a
  browser.
- **Rendering** with React Flow (`@xyflow/react`, pinned) in
  `src/components/network/`. React Flow only draws what the pure pipeline
  computed and reports user input.
- **Positions** are presentation state, stored separately in
  `node_positions` (one global layout per user, shared by every view).
  Entries without a saved position are placed deterministically and saved
  once; saved positions are never recalculated.
- **View settings** (mode, focus, depth, collapsed tasks) are kept per browser
  in `localStorage`; filters reset per visit.

## Autosave and session recovery

- **Controller** (`src/lib/autosave/controller.ts`, framework-free, one per
  record): local drafts win over server data until saved, so stale responses
  never overwrite newer edits; at most one save per record is in flight and
  saves apply in order; invalid fields are held back locally while valid
  ones save; network failures keep the draft for retry.
- **Registry** (`registry.ts`): per-tab store of controllers, so drafts
  survive switching entries and sections; retries on `online` and on return
  to the tab; drives the `beforeunload` warning.
- **Graph positions** use the same controller (one record whose fields are
  entity ids): batched over 600 ms, at most 500 per request.
- **Sign-out** saves pending edits first. If anything cannot be saved, or an
  unfinished form is open, the user must explicitly choose "Discard and sign
  out".
- **Expired sessions:** a failed save offers "Sign in again (new tab)" →
  `/reauthenticated`. Drafts stay in the original tab, which retries
  automatically when it regains focus.
- **Unfinished forms** (create dialogs, connection forms, the after-meeting
  workflow) ask before discarding typed input.

## Trade-offs

| Decision | Benefit | Cost |
| --- | --- | --- |
| Load the whole workspace per page | Simple; instant client-side search and graph operations | Scales to hundreds or low thousands of entries, not more; no list virtualization |
| Composite `(id, kind, owner_id)` foreign keys via an `entities` registry | Ownership and entry kind enforced by the database, not app code | Registry maintained by triggers; slightly more complex schema |
| Pure graph logic, React Flow for rendering only | Testable without a browser; library could be replaced | Custom code for placement, routing and labels |
| Last save wins per field; no cross-tab sync | Simple, predictable autosave | Two tabs editing the same field can overwrite each other |
| Hand-written database types | No generator dependency | Requires the schema-sync test to catch drift |
| Migrations applied manually with pre-checks and verification scripts | Every hosted change is reviewed and verified | No automated migration pipeline |
| PGlite for database tests | Real PostgreSQL semantics in-process, no containers | Supabase roles simulated; hosted verification is a separate step |
