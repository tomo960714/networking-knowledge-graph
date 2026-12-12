# Roadmap

Status of the application as of December 2026. "Implemented" means available
in the UI and covered by the automated test suite (`npm run check`); see
[Verification status](#verification-status) for what was verified manually
in a browser and what was not. The application runs locally only: it is
not deployed and not production-ready.

## Implemented

- **Authentication:** email/password sign-in, sign-out, protected routes,
  session refresh, recovery from expired sessions without losing edits.
- **Password change** (Account page): the signed-in user's own password
  only; Supabase Auth verifies the current password; other sessions are
  signed out afterwards; confirmed, partially confirmed (sign-out of other
  sessions not confirmed) and uncertain outcomes are reported separately.
- **Deployment preparation:** limited security headers on every response,
  Node 24 pinned, Frankfurt function region configured (not deployed).
- **Entries:** tasks (capabilities, with a subtask hierarchy), companies and
  people, with search, duplicate warnings, and safe deletion (including the
  choice to keep or delete subtasks).
- **Relationships:** typed and/or labelled links between entries with
  direction, confidence and description; built-in relationship types with
  kind and direction rules; custom labels.
- **Notes and meetings:** dated notes on any entry; structured meeting notes
  for people (topics, recommendations, takeaways, next steps); relationships
  can reference the meeting they came from; networking summary per person
  (the most recent meeting is the latest one dated today or earlier).
- **Follow-ups** in every entry's Overview: groups for overdue, upcoming
  (every future date), no due date and completed, using the browser's local
  calendar date (updated at midnight); create, edit, complete / reopen, move
  to another task, company or person, and delete, each shown only after the
  server confirmed it; a link to the originating meeting; advisory warnings
  for open follow-ups with the same title; retry-safe creation (one id per
  attempt, locked content while the outcome is uncertain, "check whether it
  was saved", explicit "save as new" after an id conflict); follow-up counts
  in entry and meeting deletion confirmations.
- **Meeting preparation** (`/people/<id>/prepare`; "Prepare for meeting" at
  the top of a person's Overview and "Prepare" on dashboard reconnect
  suggestions): a read-only page built from recorded data only — recorded
  person fields and tags; a meeting summary (count, last past meeting and
  days since, future-dated records shown separately and never as held
  meetings); the most recent meeting in full and all earlier and
  future-dated meetings as expandable rows; open follow-ups linked to the
  person or from a meeting with them (each once, linked to where they are
  managed); recommendations and introductions in both directions;
  companies, capabilities and other people grouped per entry with the
  recorded label, direction, confidence and description; notes; follow-ups
  completed since the last meeting's date. Printing (or saving as PDF)
  through the browser includes everything, also collapsed content, in
  black on white. No AI, no generated summaries or talking points.
- **Dashboard** (`/dashboard`, the default page after signing in and the
  first navigation item): Overdue and Next 7 days (today through today + 6;
  a count of later follow-ups), collapsed No due date and Recently completed
  (today and the previous 13 days) for follow-ups of every entry, with the
  same server-confirmed complete / reopen, edit, move and delete as the
  Overview; reconnect suggestions (Connected or Met people without an open
  follow-up whose last recorded meeting is 90+ days old, or who have none —
  meeting-based, "Add follow-up…" opens the existing dialog); recommended
  contacts with who recommended or introduced them; the five most recent
  meetings; contact-status counts linking to the People filter; summary
  links to the sections; a welcome card for an empty workspace. Derived in
  the browser from the already loaded workspace (no extra queries).
- **After this meeting** (optional workflow on a saved meeting): follow-up
  suggestions parsed from the meeting's next steps (deterministic; list
  markers, checkboxes, continuation lines; long titles shortened with the
  full text kept; no AI), editable and linkable to any task, company or
  person; up to 50 created in one retry-safe batch with uncertain-outcome
  recovery (retry unchanged, authoritative check of what exists, explicit
  creation of missing items); warnings for matching follow-ups from the same
  meeting, on the linked entry and within the batch; thank-you follow-ups
  for the people who recommended or introduced the person; "Mark as Met"
  through the normal status autosave; recording recommended people from the
  meeting (with duplicate warnings and partial-failure recovery). Each
  action is confirmed separately; nothing happens automatically.
- **Tags** for companies and people.
- **Interactive network graph:** full and focused views (depth 1–3),
  search, strict/contextual filters, collapsible task hierarchies, grouped
  edges, drag to arrange (positions saved), drag to connect, quick creation
  from the canvas, keyboard access to nodes.
- **People status view:** filter and group people by contact status
  (URL-based, so it survives navigation).
- **Autosave** with ordered saves, retry, offline handling and unsaved-change
  protection on sign-out, tab close and form dismissal.
- **Reliability:** lists load completely beyond the 1,000-row API limit;
  deletes verify their effect; in-app error page.
- **Accessibility work:** keyboard support for the graph and option groups,
  focus return after dialogs, contrast fixes, small-screen layout.

## In progress

- **Verification of the current milestone: completed** (December 2026) —
  automated checks, hosted verification of the follow-up data layer, a
  consolidated manual acceptance in a browser, and corrections for the
  issues it found (see [Verification status](#verification-status)).
- **Invite-only alpha deployment (application side prepared, not
  deployed):** password change, security headers, Node 24 and region
  configuration are implemented ([DEPLOYMENT.md](DEPLOYMENT.md)); manual
  password QA (15/15), the direct Auth API check of current-password
  enforcement and a local check of the security headers passed on the test
  project. Pending: the alpha database project (owner checklist in
  [DEPLOYMENT.md §11](DEPLOYMENT.md#11-alpha-supabase-setup-checklist-owner-operated));
  hosting setup and the first cloud (production) build; the
  current-password check on the alpha project; deployed checks of headers, authentication,
  two-account isolation and account deletion; a backup export and restore
  rehearsal; the tester notice and onboarding.

## Planned

- After alpha feedback: an opportunities view (capability → company →
  contact), an activity timeline, further graph enhancements.

Out of scope by design: priorities, notifications, background reminders and
automatic status changes.

## Known limitations

- The whole workspace is loaded per page; designed for personal-scale data
  (hundreds to low thousands of entries). Lists are not virtualized.
- Two tabs or devices editing the same field: the last save wins, and the
  other tab shows the older value until reloaded (no cross-tab sync). This
  includes an autosave Retry, which can overwrite a newer edit made on
  another device.
- Graph positions changed on another device appear on the next full page
  load. Edges may cross nodes (no obstacle routing); there is no automatic
  re-arrange.
- Custom relationship *types* exist in the database but cannot be created in
  the UI; custom labels cover ad-hoc relationships.
- Changing a relationship's endpoints requires deleting and re-creating it.
- Only the current contact status is stored (no history); meeting next steps
  are free text.
- The task-cycle check is not protected against two concurrent re-parenting
  transactions.
- Switching to another entry while a connection form is open closes the form
  without asking. Follow-up dialogs block switching inside the app, but the
  browser's Back / Forward buttons still close them without asking — also a
  creation whose outcome is uncertain (if it was saved, it appears after the
  next reload).
- After-meeting workflow: it lives in the person's details panel, so the
  browser's Back / Forward buttons, or the person being deleted elsewhere,
  close it without asking (drafts and the tracking of an uncertain batch are
  then lost; follow-ups that were created appear after a reload). Drafts are
  not stored between visits. Next-steps parsing is line-based and does not
  interpret meaning. Recommendations and new people have no
  client-generated id, so an uncertain outcome cannot be verified: after a
  reload, a matching recommendation from the meeting that was not known
  before is reported as "found", which does not prove that the uncertain
  attempt created it (another tab or device may have). Neither is sent
  again without an explicit "… anyway" choice that warns about duplicates. Records found with other content are
  shown but must be edited from their entry after closing the workflow.
- Follow-up groups depend on the browser's local date, so they appear right
  after the page has loaded (not in the server-rendered page). The same
  applies to the dashboard's date-based sections.
- Meeting preparation shows the data as loaded with the page (reload after
  changes elsewhere); it uses recorded meetings only, and a follow-up
  completed on a meeting's date counts as "since the meeting" because
  meetings have no time. Company relationships are shown with their
  recorded labels only (no current / former distinction unless a label says
  so). Opening it from a person waits for that person's unsaved field edits
  to be saved; if a save fails or a field is invalid, it stays on the person.
- Dashboard: it shows the data loaded with the page; changes made in another
  tab or on another device appear after a reload. Reconnect suggestions use
  recorded meetings only (not e-mails, calls or ordinary notes), so they do
  not mean a person was not contacted. Follow-ups due after the 7-day window
  and older completed ones are only counted or omitted there (they stay in
  their entry's Overview). A meeting dated in the future is not listed under
  Recent meetings and makes that person ineligible for reconnecting.
- After-meeting workflow: if the meeting is deleted (and the data reloaded)
  while a recommendation from that meeting is still being recorded, the
  recommendation form disappears and the workflow can be closed before the
  request has answered; its result still reaches the loaded data, and
  nothing is sent twice. Accepted for the alpha.
- No password recovery by email and no self-registration: accounts are
  created, and forgotten passwords reset, by the project owner. Changing
  the temporary password after the first sign-in is encouraged, not
  enforced.
- After a password change, other devices are signed out, but an access
  token they already hold stays valid until it expires (up to 1 hour).
- The Content-Security-Policy is limited (framing, `<base>`, plugins, form
  targets); it does not restrict scripts and is not comprehensive
  cross-site-scripting protection. HSTS is left to the hosting platform
  until its deployed headers are checked.
- A database outage during autosave shows "Save failed" with Retry (not
  retried automatically).
- Sessions depend on an accurate system clock.
- Browser tests run in Chromium only.

## Verification status

**Automated (current):** `npm run check` — lint, typecheck and 1,296 unit,
component (simulated browser, jsdom), server and database (PGlite) tests —
passes. Hosted verification through the real Data API with two temporary
accounts passed for the initial schema and for follow-ups (30/30, including
the batch read used for reconciliation by the after-meeting workflow).
`npm audit` reported no vulnerabilities at the last check.

**Manual (December 2026):** a consolidated acceptance in a real browser
covered authentication; core networking (entries, relationships, notes,
graph); meetings and the after-meeting workflow; the dashboard; meeting
preparation; printing (collapsed content, long multipage content, dark
theme); deletion and data integrity; general usability (≈375 px width,
light and dark themes, basic keyboard navigation); and date handling. It
found one defect (the after-meeting workflow could not be closed after
recording a recommendation), which was fixed and retested, together with a
correction of the networking summary for future-dated meetings and a
stricter check of the public key. The results are recorded per scenario,
not per individual check, so the detailed per-feature checklists are not
claimed as passed item by item.

**Browser tests (historical):** the full Playwright suite (39 tests) and
the performance suite passed on 2026-11-29, before the current guarded test
configuration and before the follow-up interface, after-meeting workflow,
dashboard and meeting preparation existed; these features have no browser
tests. The offline smoke tests passed under the current configuration on
2026-11-30 and have not been re-run since the offline key format changed.

**Deferred (not verified):**

- The full authenticated Playwright suite and the performance benchmarks
  (100 / 300 / 500 entries) under the current configuration.
- A production build of the current code (`npm run build`).
- Detailed screen-reader and accessibility testing (beyond basic keyboard
  navigation and the earlier automated axe scans).
- Exhaustive concurrency: several tabs or devices editing or deleting the
  same data (documented last-save-wins behaviour).
- Manual recovery from lost or uncertain responses (uncertain outcomes,
  reconciliation, id conflicts, re-creating missing follow-ups, uncertain
  recommendations) — covered by component tests and, for the batch read,
  hosted verification only.
- Real midnight rollover and extreme time zones (covered by tests with
  simulated clocks and explicit time zones).
- Printing and PDF output in browsers other than the one used for the
  manual acceptance.
- **Multi-user operation and deployment:** data isolation between accounts
  is enforced by Row Level Security and tested (locally with simulated
  roles, and with two real accounts through the hosted API). The
  application has been used by a single user, has only been run locally,
  and has not been operated or load-tested as a multi-user service. The
  deployment configuration is prepared but has not been used; no hosted
  alpha environment exists yet.
- **Password change against a real Auth server:** covered by automated
  tests with a mocked Auth client and by a manual check on the test project
  (15/15 passed, December 2026, including other-session revocation and
  narrow-screen use). A direct Auth API check on the test project confirmed
  that Supabase refuses updates without, or with a wrong, current password,
  after the project's "Require current password" setting, found disabled,
  was enabled. The same check is still to be repeated on the alpha project.
- **Backups:** no export or restore rehearsal has been performed; data
  recoverability is not claimed.
