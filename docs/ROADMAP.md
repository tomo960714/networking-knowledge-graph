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

- **Follow-ups.** The database layer is complete: table, ownership rules,
  completion timestamps and a retry-safe batch creation function
  (`create_follow_ups`), verified locally and on a hosted project with the SQL
  verification scripts. The application infrastructure is implemented and
  covered by automated tests: data access, validation, Server Actions
  (create, batch create, edit, re-link, complete, reopen, delete) and
  workspace state, verified through the real Data API on a dedicated test
  project. Not yet built: the user interface.
  See [DATA_MODEL.md](DATA_MODEL.md#follow-ups).

## Planned

- Follow-up management in the entry panels (overdue, upcoming, no date,
  completed), with similar-follow-up warnings.
- A dashboard as the default page: overdue and upcoming follow-ups, recent
  meetings, and reconnect suggestions (based on recorded meetings).
- Meeting preparation (printable summary from existing data) and an
  after-meeting workflow.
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
  without asking.
- A database outage during autosave shows "Save failed" with Retry (not
  retried automatically).
- Sessions depend on an accurate system clock.
- Browser tests run in Chromium only.

## Deferred verification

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
