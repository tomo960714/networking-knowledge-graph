# Data model

Source of truth: `supabase/migrations/`. TypeScript mirror:
`src/lib/db/database.types.ts` and `src/lib/db/constants.ts` (kept in sync
by `tests/db/schema-sync.test.ts`).

This document describes what the **database** provides. Some of it is not
yet used by the application:

| Database capability | Application status |
| --- | --- |
| Tasks, companies, people, notes, meeting notes, relationships, tags, node positions | Implemented in the UI |
| Built-in relationship types | Implemented |
| Custom relationship *types* | Database and data-access layer only; not exposed in the UI, which offers custom *labels* instead |
| `delete_task_keep_children` / `delete_task_subtree` | Implemented (three-option delete for parent tasks) |
| `follow_ups` table and `create_follow_ups()` | Implemented in the entry Overview (create, edit, complete / reopen, move, delete); batch creation is used by planned workflows |

See [ROADMAP.md](ROADMAP.md) for application status.

## Tables

| Table | Purpose |
| --- | --- |
| `entities` | Registry of every task, company and person (`id`, `kind`, `owner_id`). Managed by triggers only; clients can read it but not write. |
| `tasks` | Capabilities/applications. `parent_id` forms a single-parent hierarchy. |
| `companies` | Companies; `interest_level` low/medium/high (optional). |
| `people` | People; `contact_status` (free state, default identified); two independent classification flags. |
| `notes` | Dated notes on any entry. `kind = 'meeting'` (people only) adds topics, recommendations, takeaways, next steps. Kind and owning entry are immutable. |
| `relationship_types` | 7 built-in types (`owner_id` null, read-only, stable `key`) plus the user's custom types. |
| `relationships` | Typed and/or labelled links between entries, with direction, description, confidence, optional originating meeting note. |
| `tags`, `entity_tags` | Reusable tags (unique per user, case-insensitive) for companies and people. |
| `node_positions` | One saved graph position per entry, shared by all graph views. Presentation state only. |
| `follow_ups` | Actions to take, linked to one task, company or person, optionally from a meeting (migration `20261130120000_follow_ups.sql`, see [Follow-ups](#follow-ups)). |

## Integrity rules

- **Every reference to an entry uses `(id, kind, owner_id)`** as a composite
  foreign key into `entities`. This guarantees the entry exists, has the stated
  kind, and belongs to the same user.
- **Allowed relationship pairs:** task–company, task–person, person–company,
  person–person, either direction. Not task–task (that is the hierarchy),
  not company–company, not self-links.
- **Relationship types** may restrict kinds and direction (e.g. Works at:
  person → company); a trigger enforces this and copies the type's
  direction onto the relationship. Undirected types accept either order.
- **Type or label:** every relationship has a type, a custom label, or both.
- **Meeting-note origin:** a composite foreign key
  `(source_note_id, source_id, source_note_kind, owner_id) → notes (id, entity_id, kind, owner_id)`
  accepts only a meeting note **of the relationship's source person** (e.g.
  the person who made the recommendation or introduction). Deleting the note
  clears the reference; the relationship stays. Relationships whose
  source is a task or company cannot reference a meeting. The app offers
  only the source person's meetings; a relationship recorded from a meeting
  (including an undirected one) has that meeting's person as source; elsewhere
  the entry it is created from is the source. Endpoints never change on edit.
- **Task cycles** are rejected by a trigger (a task cannot move under itself
  or a descendant).
- **Field limits** (names 200 chars, URLs `http(s)://` and ≤ 2048, etc.) are
  database CHECK constraints, mirrored in `src/lib/validation`.

## Deletion behaviour

| Action | Result |
| --- | --- |
| Delete company/person/leaf task | Entry plus its relationships, notes, tag links, position |
| Plain delete of a task with subtasks | Refused (`has_children`) |
| `delete_task_keep_children(id)` | Children move to the task's parent (or top level); task deleted |
| `delete_task_subtree(id)` | Task, all descendants and all their relationships/notes/positions deleted |
| Delete note referenced by a relationship | Reference cleared, relationship kept |
| Delete tag | Removed from entries; entries kept |
| Delete custom relationship type in use | Refused (`in_use`) |
| Delete auth user | All of that user's data |

## Security

- RLS is enabled on every table. Policies allow the `authenticated` role
  access only to rows where `owner_id = auth.uid()`. Built-in relationship
  types are readable by any signed-in user and writable by nobody.
- `anon` has no privileges and no policies: anonymous requests are refused.
- `TRUNCATE` (which bypasses RLS) is revoked; `entities` is read-only for clients.
- `owner_id` defaults to `auth.uid()`; the app never sends it.
- Task delete functions are `SECURITY INVOKER`, so RLS applies inside them.
  Only the two entity-registry trigger functions are `SECURITY DEFINER`
  (clients may not write `entities` directly); they verify the owner.
- The app uses only the publishable key plus the user's session.

## Testing

Three levels, which verify different things:

| Level | What it proves | What it does not prove |
| --- | --- | --- |
| `tests/db/*` (part of `npm test`) | The real migrations, run in order in PGlite (in-process PostgreSQL 18): constraints, triggers, functions, deletion rules, and policy logic | Supabase roles and `auth.uid()` are **simulated** (`tests/db/helpers.ts`), so `rls-simulated.test.ts` verifies the policy logic, not hosted Supabase Auth |
| `supabase/verification/*.sql` (run manually in the SQL Editor) | Schema, privileges and integrity rules on the hosted PostgreSQL version; integrity scripts roll back all their changes | Not exercised through the Data API with real sessions |
| `npm run verify:hosted` ([HOSTED_RLS_TESTING.md](HOSTED_RLS_TESTING.md)) | Real Supabase Auth sessions and RLS through the Data API (PostgREST) with the publishable key | Covers the initial schema; follow-ups have a separate run, `npm run verify:hosted:follow-ups`, against a dedicated test project |

PGlite runs PostgreSQL 18; hosted projects may run an earlier major version.
Known difference: `ON DELETE RESTRICT` violations report `23503` up to 17 and
`23001` from 18; tests and the app's error mapping accept both (matched by
constraint name).

## Follow-ups

Migration `supabase/migrations/20261130120000_follow_ups.sql`.
**Status:** verified locally (PGlite tests) and applied to a hosted project,
where the SQL verification scripts passed (pre-check, `11`, `01`, `12`).
The Data API path was verified on a dedicated hosted test project with
`npm run verify:hosted:follow-ups` (two temporary accounts, real sessions,
publishable key): operations, cross-user isolation, ownership and
database-managed fields, retries, concurrent requests and error payloads;
all checks passed and cleanup was complete. The application has the
data-access layer, validation, Server Actions and workspace state for
follow-ups (`src/lib/db/follow-ups.ts`, `src/lib/validation/follow-ups.ts`,
`src/app/actions/follow-ups.ts`) and the management interface in the entry
Overview (`src/components/follow-ups/`).

The migration creates one table, three indexes, two functions, two
triggers and one policy; it changes no existing table, policy, function, type
or row.

### Columns

| Column | Type | Rule |
| --- | --- | --- |
| `id` | uuid PK | default random; the app sends its own (retry safety, below) |
| `owner_id` | uuid | default `auth.uid()`; RLS requires it to be the signed-in user |
| `entity_id`, `entity_kind` | uuid, `entity_kind` | required linked task, company or person |
| `title` | text | required, 1–200 characters after trimming |
| `description` | text | optional, ≤ 10,000 |
| `due_date` | date | optional, 2000-01-01 … 2099-12-31; a calendar date in the user's local date |
| `is_completed` | boolean | default false |
| `completed_at` | timestamptz | **database-managed**; set exactly when `is_completed` is true |
| `meeting_note_id`, `meeting_person_id` | uuid | optional originating meeting and its person (both or neither) |
| `meeting_note_kind` | `note_kind` | always `'meeting'` (makes the key below accept meeting notes only) |
| `created_at`, `updated_at` | timestamptz | `updated_at` via the shared `set_updated_at()` trigger |

No priority, no notifications, no unique-title rule (repeated titles are allowed).

### References and ownership

- **Linked entry:** `(entity_id, entity_kind, owner_id)` → `entities (id, kind, owner_id)`.
  The entry must exist, have that kind and belong to the same user. Re-linking
  to another of the user's entries is allowed and checked the same way.
- **Originating meeting:** `(meeting_note_id, meeting_person_id, meeting_note_kind, owner_id)`
  → the existing `notes (id, entity_id, kind, owner_id)` key. Only a *meeting*
  note of *that person*, owned by the same user, is accepted; ordinary notes,
  another person's or another user's meetings are rejected. The meeting can
  belong to a different entry than the follow-up (e.g. "Research Acme" from
  a meeting with Jane). `follow_ups_meeting_pair_check`: both columns or neither.
- Both keys include `owner_id`, so another user's entry or meeting can never be
  referenced, even with a known id.
- **RLS:** `follow_ups_owner_all` (all commands, role `authenticated`,
  `owner_id = auth.uid()` for reading and writing). `anon` has no privileges;
  `authenticated` has SELECT/INSERT/UPDATE/DELETE, no TRUNCATE.

### Deletion

| Action | Result |
| --- | --- |
| Delete the linked person, company or task | Its follow-ups are deleted |
| Delete a task subtree | Follow-ups of every deleted task are deleted |
| Delete a task, keeping its subtasks | The subtasks keep their follow-ups |
| Delete the originating meeting | Follow-ups stay; only the meeting reference is cleared (title, description, due date, completion kept) |
| Delete the meeting's person | Their meetings go, so follow-ups linked to *other* entries stay with the reference cleared |
| Delete the user | All of that user's follow-ups |

Existing deletion behaviour of entries, notes and relationships is unchanged.

### Completion timestamp

Trigger `follow_ups_manage_completion` (before insert or update): completing
sets `completed_at = now()`; saving an already completed follow-up keeps its
original time; reopening clears it. Any `completed_at` a client sends is
ignored. `follow_ups_completion_check` (`is_completed = (completed_at is not null)`)
keeps status and time consistent even if the trigger were missing.

### Retry-safe creation: `create_follow_ups(p_items jsonb)`

The app creates follow-ups through this function (SECURITY INVOKER, so RLS
and the caller's privileges apply). Each item has an `id` the **client
generates before the first attempt and reuses on every retry**, plus
`entity_id`, `entity_kind`, `title` and optionally `description`, `due_date`,
`meeting_note_id`, `meeting_person_id`. Any other field (`owner_id`,
`is_completed`, `completed_at`, …) is rejected.

Database guarantees (tested locally, `tests/db/follow-ups.test.ts`):
- **One call is atomic:** 1–50 items; either every item exists afterwards or
  the call fails and nothing it inserted remains.
- **Retry after a lost response:** ids that already exist are not inserted
  again (`ON CONFLICT (id) DO NOTHING`); the existing rows are returned, in
  their current state (e.g. completed meanwhile). No copies are created.
- **Partially existing batch:** if some ids exist (e.g. the client resubmits a
  batch with additional items), only the missing ones are inserted.
- **Never a false success:** after inserting, every requested id must be a
  follow-up *of the caller* whose linked entry, title, description, due date
  and meeting equal the request. Otherwise the whole call fails with
  `23505 / follow_ups_id_conflict`. This covers another user's row (invisible
  under RLS, and compared explicitly too) and a different or since-edited
  follow-up with the same id. All comparisons are null-safe (`IS DISTINCT FROM`):
  a value stored vs. null/omitted in the request (or the reverse) is a difference.
- Duplicate ids within one request are rejected (`22023`).

Application layer (implemented): single and batch creation both call this
function once; the data-access layer never generates ids, validates every
item first (same limits, 1–50 items, no duplicate ids, no database-managed
fields), and sends deterministic normalized values (so a retry sends exactly
the same payload). The answer is matched to the request **by id** (the
function returns request order, but the application does not depend on it);
a missing, duplicate, unexpected or malformed row, or no rows at all, is an
*unknown* outcome — never success, and never "nothing created".

Failures are reported by kind. Each kind describes **this request only**; an
earlier attempt with the same ids may still have created the items, so ids
are never replaced:

| Kind | Meaning for this request | Next step |
| --- | --- | --- |
| `validation`, `invalid` | Rejected; created nothing | Change the input, keep the ids |
| `id_conflict` | Created nothing: an id belongs to a record with different content (possibly this item, created earlier and edited since) | Reload; never resend with new ids automatically |
| `unauthorized` | Not signed in, or the token was rejected; created nothing | Sign in again, retry unchanged |
| `retryable` | Serialization failure or deadlock (`40001`, `40P01`); rolled back | Retry unchanged |
| `unavailable`, `unknown`, or the request itself failing | No usable answer; the items **may** exist | Retry unchanged to learn the outcome |

A retry of an item that was completed meanwhile succeeds and returns the
completed row; a retry of an item whose title, description, due date or
linked entry was edited meanwhile is an `id_conflict`.

The create dialog follows this contract (`src/lib/follow-ups/create-attempt.ts`):
one id per attempt, generated on the first submission; the content is locked
while the outcome is uncertain, and Retry sends the identical request; a
later definitive rejection does not end the uncertainty; "Check whether it
was saved" reads the id from the server (`findFollowUp`), and only that
read — never possibly stale page data — can resolve it; a new id is
generated only through an explicit "Save as new" after a checked id
conflict. Similar open follow-ups of the same entry (normalized title) are
reported as an advisory warning; deliberate duplicates stay possible.

The after-meeting workflow creates up to 50 follow-ups per confirmed batch
under the same contract (`src/lib/follow-ups/batch-attempt.ts`): ids are
generated once, when a valid batch is first submitted, and stay with their
drafts; an uncertain batch is frozen and retried unchanged; a batch read
(`findFollowUpsByIds`, one `id in (…)` query under RLS) reports which items
exist now — as submitted, with other content (never overwritten), or
missing. That is the current state, not a partial commit (a call is
atomic): records may have been edited or deleted since. Missing items can
be sent again with their original ids and content only as a new, explicitly
confirmed request (which may recreate a follow-up deleted meanwhile); new
ids are offered only after an id conflict and a completed read. A record
whose meeting link was cleared because the meeting was deleted still counts
as created. No table, constraint or flag tracks which suggestions were
processed: warnings compare titles of follow-ups from the same meeting and
of open follow-ups on the linked entry.

Limitations: the guarantees hold per call. A workflow spread over several
requests (e.g. creating follow-ups, then changing a contact status) is not
one transaction; each step is separately safe to retry. An id conflict with
another user's row reveals that some row uses that id — this needs a random
UUID guessed in advance and reveals nothing else (the same accepted class as
node positions).

### Applying the follow-up migration (manual)

1. Review `supabase/migrations/20261130120000_follow_ups.sql`.
2. In the Supabase SQL Editor run `supabase/verification/10_precheck_follow_ups.sql`
   (read-only). Expect: Postgres 15+ `true`; **no rows** in the collision list;
   all prerequisite columns `true`; note the row counts.
3. Paste and run the migration file. It is one transaction: on any error
   nothing is applied.
4. Run `11_verify_follow_ups_schema.sql` (read-only): **21 rows, all PASS**.
   Checks 18–20 show who holds EXECUTE on the two functions in the details column.
5. Run `01_verify_schema.sql` again: still **19 PASS** (original schema unchanged).
6. Run `12_verify_follow_ups_integrity.sql`: it ends with an intentional
   ERROR whose message starts **"VERIFICATION FINISHED: 38 passed, 0 failed"**;
   all its temporary rows are rolled back.
7. Optionally re-run step 2's last query: existing row counts are unchanged.

If a step does not match, stop and investigate; do not retry with changes.
Hosted RLS through the real API (PostgREST, `npm run verify:hosted`) is not
yet extended to follow-ups.
