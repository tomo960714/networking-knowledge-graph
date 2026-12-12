# Hosted Auth and RLS verification

`tests/hosted/rls.test.ts` checks Row Level Security against a **hosted**
Supabase project through the Data API, using the **publishable key** and
**real sessions** of two dedicated temporary accounts (no secret key, no
simulated roles). It complements the local database tests, which run the
migrations in PGlite with *simulated* Supabase roles
(`tests/db/rls-simulated.test.ts`).

It runs only via `npm run verify:hosted`; `npm test` never includes it.

> Run it against a dedicated test environment where possible. If you run it
> against a project that holds real data, the safeguards below limit it to
> rows created by the two temporary accounts, but a dedicated project removes
> that risk entirely.

Coverage: the tables of the initial schema. Follow-ups have a separate
verification that runs against the dedicated **test project** only; see
[Follow-ups](#follow-ups-npm-run-verifyhostedfollow-ups) below.

## 1. Temporary accounts

In the Dashboard: **Authentication → Users → Add user → Create new user**,
tick **Auto Confirm User**:

| Role in test | Email (must match exactly) |
| --- | --- |
| OWNER | `rls-verify-owner@example.invalid` |
| OTHER | `rls-verify-other@example.invalid` |

The test aborts before any write if the configured or signed-in emails differ.

## 2. Configuration (`.env.local`, git-ignored, never printed)

```
NEXT_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
VERIFY_OWNER_EMAIL=rls-verify-owner@example.invalid
VERIFY_OWNER_PASSWORD=...
VERIFY_OTHER_EMAIL=rls-verify-other@example.invalid
VERIFY_OTHER_PASSWORD=...
```

Passwords containing `#` (or spaces) must be quoted, e.g.
`VERIFY_OTHER_PASSWORD='…'`; unquoted, `#` starts a comment and truncates the
value.

The local clock must be within ±60 s of the server (checked automatically
before any write; supabase-js validates token expiry against the local clock).

## 3. Run

```bash
npm run verify:hosted
```

## 4. What it creates (names start with `RLS-VERIFY <run id>`)

- OWNER: 2 tasks (parent/child), 1 company, 2 people, 2 meeting notes, 1 tag,
  1 tag link, 1 custom relationship type, 2 relationships, 1 node position.
- OTHER: 1 task, 1 company, 1 person.
- Plus any row created by a security check that unexpectedly succeeds
  (tracked the same way).
- Sign-ins create normal Auth sessions; all are signed out at the end.

## 5. Cleanup (automatic, runs even if tests fail)

- Deletes **exactly the tracked ids**, one row per request, as the owning
  account, in dependency order (relationships → tag links → positions →
  notes → tasks (child first) → people → companies → custom type → tag).
- Then verifies (read-only) that every tracked id is gone for both accounts,
  and that no untracked row named with this run's prefix exists.
- No bulk, subtree or prefix deletes. Auth accounts are never deleted.
- Prints `CLEANUP COMPLETE …` or `CLEANUP INCOMPLETE …` with each problem.

## 6. Afterwards

1. Remove the `VERIFY_*` lines from `.env.local`.
2. Delete both temporary accounts (Authentication → Users → … → Delete user).

## If a run is interrupted before cleanup

Read-only check in the SQL Editor:

```sql
select 'tasks' t, count(*) from public.tasks where name like 'RLS-VERIFY%'
union all select 'companies', count(*) from public.companies where name like 'RLS-VERIFY%'
union all select 'people', count(*) from public.people where name like 'RLS-VERIFY%'
union all select 'tags', count(*) from public.tags where name like 'RLS-VERIFY%'
union all select 'relationship_types', count(*) from public.relationship_types where name like 'RLS-VERIFY%';
```

Deleting the two temporary accounts normally removes anything they still own
(cascade). Not verified: an account that still owns the custom relationship
type **and** relationships using it — `relationships.type_id` is
`ON DELETE RESTRICT`, so depending on the order of the cascades the account
deletion may be refused. If it is, delete the run's relationships (then the
type) in the Table Editor first, then delete the account.

## Follow-ups (`npm run verify:hosted:follow-ups`)

`tests/hosted/follow-ups.test.ts` checks the follow-up table and
`create_follow_ups()` through the real Data API, using the application's own
data-access functions with two temporary accounts. It is separate from the
check above and never uses `.env.local`.

**Status: passed** (December 2026, dedicated test project). First run: all
24 checks of sections 1–4 passed, cleanup complete with every tracked row
verified gone; the project-targeting guard was also seen to refuse a run
whose `CONFIRM_TEST_PROJECT` did not match, before any request was sent.
Latest run: **30/30** (27.8 s), including the six batch-read checks of
section 5 used by the after-meeting workflow's reconciliation. After that
run, the verification fixtures were removed, both temporary accounts were
deleted and their password variables were removed from the local
environment file (confirmed by the project owner, December 2026).

### Safety guards (checked before the first write)

- **Target:** the project in `.env.e2e.local` (the browser-test project).
  `.env.local` is read only to refuse that project; the npm script loads no
  env file into the process.
- The URL must be `https://<project-ref>.supabase.co` and differ from the
  project in `.env.local`; only a publishable key (`sb_publishable_…`) is
  accepted.
- **Explicit confirmation per run:** `CONFIRM_TEST_PROJECT` must equal the
  test project's reference. Without it, nothing is contacted.
- Fixed accounts `fu-verify-owner@example.invalid` and
  `fu-verify-other@example.invalid`; the signed-in emails must match, and
  the two must be different users.
- Local clock within ±60 s of the server.
- The follow-up migration must be applied (read-only probes); otherwise the
  run stops before writing anything.
- The accounts must hold nothing but data of earlier runs (names/titles
  starting with `FU-VERIFY`); otherwise the run stops. Earlier leftovers are
  counted, never deleted.
- Output: test names, counts, error codes and observations — never
  passwords, tokens or keys.

### What it checks

1. **Operations** (as OWNER): single and batch creation, reads (all, by
   entry, by meeting), editing, re-linking, completion and reopening with a
   database-managed `completed_at` (set, kept, cleared; forged values
   ignored), deletion and `not_found` afterwards.
2. **Security:** OTHER cannot read, change or delete OWNER's follow-ups,
   link to OWNER's entries, re-link to them, or reference OWNER's meeting;
   an ordinary note is refused as a meeting; reusing OWNER's id is an id
   conflict that reveals nothing; anonymous select, insert and RPC are
   refused; an unusable token is refused; the RPC rejects `owner_id`,
   `is_completed`, `completed_at`, timestamps and `meeting_note_kind`;
   direct inserts for another owner and ownership transfer are refused.
3. **Idempotency and concurrency:** sequential identical retries; six
   concurrent identical batches (each must succeed or be retryable; failed
   ones are retried unchanged; exactly one row per id); two concurrent
   conflicting payloads for one id (one wins, the other conflicts); batch
   retry with an added item; atomic rollback of a batch with one invalid
   item; retry after completion (returns the current row) and after an
   edit (id conflict, row unchanged).
4. **Data API contract:** RPC result shape (array of full rows, date-only
   `due_date`), whether the result arrives in request order (logged; the
   application matches rows by id either way), and the codes and
   application classification of id conflicts, foreign entries and
   meetings, check constraints, impossible dates, oversized batches and
   missing rows. Timing-dependent outcomes are logged as `OBSERVED …` lines.
5. **Batch read** (`findFollowUpsByIds`, used by the after-meeting workflow
   to reconcile an uncertain batch creation; added later, see below):
   several ids returned in request order with their stored content; missing
   ids absent, and only-missing ids give a successful empty list; mixed
   accessible and inaccessible ids return only the caller's rows (for both
   accounts); OTHER asking for OWNER's ids gets an empty list, also through
   the raw Data API; anonymous and forged-token reads are refused rather
   than answered with an empty list; invalid input (empty, over 50, repeated
   ids) is refused before any request.

Sections 1–5 passed on the dedicated test project (latest run 30/30,
December 2026). Section 5 uses the same command, accounts, guards and
cleanup, and its rows are tracked and deleted like all others.

### Prerequisites

1. The dedicated test project (see [E2E_TESTING.md](E2E_TESTING.md)) with
   **both migrations applied**, including `20261130120000_follow_ups.sql`.
   If unsure, run `supabase/verification/10_precheck_follow_ups.sql`
   (read-only) in the test project's SQL Editor; if the follow-up objects
   are missing, apply the migration there and run scripts `11` and `12` as
   described in [DATA_MODEL.md](DATA_MODEL.md#applying-the-follow-up-migration-manual).
   Confirm the project name in the Dashboard before running anything.
2. In the **test** project: **Authentication → Users → Add user → Create
   new user**, with **Auto Confirm User**, for
   `fu-verify-owner@example.invalid` and `fu-verify-other@example.invalid`
   (strong passwords).
3. In `.env.e2e.local` (git-ignored), add:
   ```
   FOLLOW_UP_VERIFY_OWNER_PASSWORD='…'
   FOLLOW_UP_VERIFY_OTHER_PASSWORD='…'
   ```
4. The test project is resumed (free projects pause when unused) and the
   system clock is synchronized.

### Run

```bash
CONFIRM_TEST_PROJECT=<test-project-ref> npm run verify:hosted:follow-ups
```

`<test-project-ref>` is the subdomain of the test project's URL
(`https://<ref>.supabase.co`), as shown in its Dashboard address.

### Cleanup and afterwards

- Cleanup runs even when checks fail: it deletes exactly the tracked ids
  (follow-ups, then notes, then entries), one row per request, as the
  owning account, verifies they are gone and that nothing else carries the
  run's prefix, then prints `CLEANUP COMPLETE` or `CLEANUP INCOMPLETE` with
  each problem.
- The two accounts are never deleted automatically. Afterwards remove the
  `FOLLOW_UP_VERIFY_*` lines and delete both accounts in the test project.
- If a run is interrupted, deleting the two accounts removes everything
  they own (cascade). Read-only check:
  ```sql
  select 'follow_ups' t, count(*) from public.follow_ups where title like 'FU-VERIFY%'
  union all select 'tasks', count(*) from public.tasks where name like 'FU-VERIFY%'
  union all select 'companies', count(*) from public.companies where name like 'FU-VERIFY%'
  union all select 'people', count(*) from public.people where name like 'FU-VERIFY%';
  ```
