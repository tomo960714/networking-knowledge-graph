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

Coverage: the tables of the initial schema. The `follow_ups` table and the
`create_follow_ups()` function are not yet covered by this API-level check
(their database rules are verified by the SQL scripts and PGlite tests; see
[DATA_MODEL.md](DATA_MODEL.md#follow-ups)).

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

Deleting the two temporary accounts removes anything they still own (cascade).
