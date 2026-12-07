# Roadmap

Status of the application as of December 2026. "Implemented" means available
in the UI and covered by the automated test suite (`npm run check`); see
[Deferred verification](#deferred-verification) for what has not been
re-verified in a browser.

## Implemented

- **Authentication:** email/password sign-in, sign-out, protected routes,
  session refresh, recovery from expired sessions without losing edits.
- **Entries:** tasks (capabilities, with a subtask hierarchy), companies and
  people, with search, duplicate warnings, and safe deletion (including the
  choice to keep or delete subtasks).
- **Relationships:** typed and/or labelled links between entries with
  direction, confidence and description; built-in relationship types with
  kind and direction rules; custom labels.
- **Notes and meetings:** dated notes on any entry; structured meeting notes
  for people (topics, recommendations, takeaways, next steps); relationships
  can reference the meeting they came from; networking summary per person.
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

- **Follow-ups (remaining parts).** The database layer, the application
  infrastructure (verified through the real Data API on a dedicated test
  project), the management interface in the entry Overview and the
  after-meeting workflow, the dashboard and meeting preparation are done —
  all planned feature implementations of this milestone are complete.
  Still to come: the verification step and the alpha deployment (below). See [DATA_MODEL.md](DATA_MODEL.md#follow-ups).

## Planned

- A verification step (next): detailed manual acceptance of the dashboard
  and meeting preparation (including comprehensive print verification),
  the hosted verification of the batch read used by the after-meeting
  workflow, a review of the person Overview's networking summary (it
  still treats a meeting dated in the future as the most recent one,
  unlike meeting preparation and the dashboard), and the remaining
  deferred checks listed below.
- A first, invite-only alpha deployment (not yet configured).
- Later: an opportunities view (capability → company → contact), an activity
  timeline, further graph enhancements.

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
- A database outage during autosave shows "Save failed" with Retry (not
  retried automatically).
- Sessions depend on an accurate system clock.
- Browser tests run in Chromium only.

## Deferred verification

- **Follow-up interface:** covered by component tests in a simulated browser
  (jsdom), and its main workflows (create, group, edit, complete / reopen,
  duplicate warnings, move, delete, deletion counts, unsaved-form
  protection, persistence after reload, layout) passed manual acceptance
  testing in a browser. Not covered by automated browser tests, and not
  manually verified: screen-reader announcements and detailed keyboard /
  focus behaviour, uncertain-outcome recovery after a lost response, and
  regrouping at local midnight (these are covered by component tests only).
- **After-meeting workflow:** covered by unit tests and component tests in a
  simulated browser (jsdom), and its main workflows (next-step suggestions,
  manual and successive batch creation, duplicate warnings, meeting
  references, Mark as Met, recommended people, referrer thank-yous, discard
  confirmation, usability) passed manual acceptance testing in a browser.
  Not covered by automated browser tests, and not manually verified:
  advanced failure recovery (uncertain outcomes, reconciliation, id
  conflicts, missing-item re-creation, uncertain recommendations),
  concurrency (other tabs or devices), screen-reader announcements and
  detailed keyboard / focus behaviour (covered by component tests only).
  The batch read it uses for reconciliation has a prepared hosted verification
  (`npm run verify:hosted:follow-ups`, section 5) that has not been run yet;
  the rest of the follow-up hosted verification passed earlier.
- **Dashboard:** covered by unit tests and component tests in a simulated
  browser (jsdom); a preliminary manual review in a browser was
  satisfactory, but detailed manual acceptance (routing and deep links,
  follow-up actions across sections, failure recovery, reconnect and
  recommendation behaviour, long lists, empty workspace, layout, keyboard,
  screen-reader announcements and midnight rollover) is still to be done
  in the planned verification step before the alpha deployment. Not
  covered by automated browser tests. The browser test definitions were updated for
  the new default page (`/dashboard` protected; signing in without a
  requested page opens it) but have not been run.
- **Meeting preparation:** covered by unit tests and component tests in a
  simulated browser (jsdom), including the structure prepared for printing
  (collapsed and "Show all" content kept in the page and marked for print).
  Preliminary manual checks in a browser passed: opening it from a
  person's Overview, the recorded identity, meeting history and
  follow-ups, expanding earlier meetings and long descriptions, links to
  related entries and originating meetings, back to the person, and an
  inspection of the print preview (collapsed content included, no clipping
  or application navigation in the inspected printout). Still to be done in
  the planned verification step: detailed manual acceptance and
  comprehensive print verification (different content lengths, page
  breaks, light and dark themes, other browsers, PDF output). Not manually
  verified: screen-reader behaviour and advanced accessibility, all date
  boundaries, all sign-in and not-found scenarios. The protected-route
  browser test definition was extended but not run.
- **Browser end-to-end suite:** the full authenticated Playwright suite and
  the performance suite have not been re-run under the current, more
  conservative test configuration. Only the offline smoke tests have run
  under it. Features added since (People status view) are covered by
  component tests only.
- **Multi-user operation:** data isolation between accounts is enforced by RLS
  and tested (simulated locally, and with two real accounts through the
  hosted API for the initial schema and for follow-ups). The application has been used and
  manually tested by a single user; it has not been operated or load-tested
  as a multi-user service.
- **Deployment:** the application has only been run locally. No production
  deployment configuration is provided or verified.
