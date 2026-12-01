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
  restricts `next` to same-app paths.
- **Pages:** `requireSession()` (`src/lib/auth/session.ts`) runs in the
  protected layout **and** in every page. It validates the access token with
  `getClaims()` (signature and expiry); cookie contents alone are never
  trusted.
- **Server Actions:** every action is wrapped in `runAction()`
  (`src/lib/actions/run.ts`), which verifies the user before touching data,
  runs the work with that user's Supabase client, and converts errors into a
  serializable `{ ok, data } | { ok: false, kind, message, fieldErrors }`.
  Unexpected errors are logged by type only, never with request data.
- **Authorization is enforced by the database.** `owner_id` defaults to
  `auth.uid()` and is never accepted from the browser (validators reject it);
  RLS limits every row to its owner. The proxy and page checks are for user
  experience; RLS is the security boundary.
- **Configuration:** `src/lib/env.ts` validates the public Supabase URL and
  key and rejects a secret key (`sb_secret_…`) placed in the public variable.

## Database access

- `src/lib/db/` holds one module per area (`entries`, `notes`,
  `relationships`, `tags`, `positions`) with typed functions over the
  Supabase client. Types are hand-written in `database.types.ts`;
  `tests/db/schema-sync.test.ts` fails if they drift from the migrations.
- `src/lib/validation/` mirrors the database CHECK constraints so the UI can
  report field errors before a round-trip; the database remains authoritative
  (`tests/db/validation-agreement.test.ts`).
- PostgREST errors are mapped to typed `DataError`s (`errors.ts`), matched by
  constraint name so messages survive PostgreSQL version differences.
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

- Each section page (`/network`, `/tasks`, `/companies`, `/people`) loads
  the whole workspace on the server in one parallel batch
  (`src/lib/workspace/load.ts`): entries, relationships, types, tags, the
  section's notes and all meeting notes.
- `WorkspaceProvider` (`src/components/workspace/`) holds a client copy in a
  reducer. Successful actions update it locally; `router.refresh()` replaces
  it with fresher server data.
- Selection and filters that should survive navigation live in the URL
  (`?selected=…`, `?note=…`, `?status=…`, `?group=status`), updated through
  the History API without a reload.
- Lists, search and filtering run in the browser over the loaded data.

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
- **Unfinished forms** (create dialogs, connection forms) ask before
  discarding typed input.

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
