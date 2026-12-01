-- =============================================================================
-- Integrity verification for follow-ups (after 20261130120000_follow_ups.sql):
-- constraints, references, completion timestamps, deletion and the
-- retry-safe create_follow_ups() function.
--
-- SAFE BY CONSTRUCTION: this is ONE statement (a DO block). It always ends by
-- raising an error that carries the results. An error undoes everything the
-- statement did, so ALL temporary rows (including the two temporary auth
-- users) are rolled back — regardless of how the SQL Editor handles
-- transactions. It creates, alters or drops no schema objects.
--
-- Expected outcome: an ERROR whose message starts with
--   "VERIFICATION FINISHED: 38 passed, 0 failed"
-- Any other error message means the script stopped early (see the message).
--
-- Runs as the SQL Editor's postgres role (table owner, so RLS does not apply
-- here; RLS is verified separately). auth.uid() is pointed at the temporary
-- users via request.jwt.claims, local to this transaction.
-- =============================================================================

do $verify$
declare
  u1 uuid := gen_random_uuid();  -- temporary user who owns the test data
  u2 uuid := gen_random_uuid();  -- temporary second user (cross-owner checks)
  claims_u1 text := json_build_object('sub', u1, 'role', 'authenticated')::text;
  claims_u2 text := json_build_object('sub', u2, 'role', 'authenticated')::text;

  t_root uuid; t_child uuid; t_grand uuid; t_a uuid; t_b uuid; t_c uuid;
  c_acme uuid; p_anna uuid; p_peter uuid; p_u2 uuid;
  n_anna_meeting uuid; n_peter_meeting uuid; n_anna_plain uuid; n_u2_meeting uuid;
  f_task uuid; f_company uuid; f_person uuid; f_done uuid; f_open uuid;
  f_from_meeting uuid; f_on_peter uuid; f_from_peter_meeting uuid;
  f_root uuid; f_child uuid; f_grand uuid; f_b uuid; f_c uuid; f_u2 uuid;
  rpc_a uuid := gen_random_uuid(); rpc_b uuid := gen_random_uuid(); rpc_c uuid := gen_random_uuid();
  rpc_items jsonb;
  v_ts timestamptz;
  v_count int;

  ok_kinds bool; ok_repeat bool; ok_complete bool; ok_forged_insert bool; ok_forged_update bool;
  ok_resave bool; ok_reopen bool; ok_relink bool;
  ok_rpc_create bool; ok_rpc_retry bool; ok_rpc_partial bool; ok_rpc_mismatch bool; ok_rpc_other_user bool;
  ok_meeting_kept bool; ok_meeting_fields bool; ok_person_delete bool; ok_person_other_kept bool;
  ok_subtree bool; ok_keep_children bool; ok_entry_delete bool; ok_user_delete bool;

  passed int := 0;
  failed int := 0;
  results text[] := '{}';

  c record;
  v_code text; v_constraint text; v_message text;
begin
  -- ---------------------------------------------------------------------------
  -- Setup: two temporary auth users and sample data
  -- ---------------------------------------------------------------------------
  insert into auth.users (id, email, aud, role) values
    (u1, 'phase-6-' || u1 || '@example.invalid', 'authenticated', 'authenticated'),
    (u2, 'phase-6-' || u2 || '@example.invalid', 'authenticated', 'authenticated');

  perform set_config('request.jwt.claims', claims_u2, true);
  insert into public.people (name) values ('VERIFY other-user person') returning id into p_u2;
  insert into public.notes (entity_id, entity_kind, kind, topics)
    values (p_u2, 'person', 'meeting', 'VERIFY') returning id into n_u2_meeting;
  insert into public.follow_ups (entity_id, entity_kind, title)
    values (p_u2, 'person', 'VERIFY other user') returning id into f_u2;

  perform set_config('request.jwt.claims', claims_u1, true);
  insert into public.tasks (name) values ('VERIFY root') returning id into t_root;
  insert into public.tasks (name, parent_id) values ('VERIFY child', t_root) returning id into t_child;
  insert into public.tasks (name, parent_id) values ('VERIFY grandchild', t_child) returning id into t_grand;
  insert into public.tasks (name) values ('VERIFY A') returning id into t_a;
  insert into public.tasks (name, parent_id) values ('VERIFY B', t_a) returning id into t_b;
  insert into public.tasks (name, parent_id) values ('VERIFY C', t_b) returning id into t_c;
  insert into public.companies (name) values ('VERIFY Acme') returning id into c_acme;
  insert into public.people (name) values ('VERIFY Anna') returning id into p_anna;
  insert into public.people (name) values ('VERIFY Peter') returning id into p_peter;
  insert into public.notes (entity_id, entity_kind, kind, topics)
    values (p_anna, 'person', 'meeting', 'VERIFY') returning id into n_anna_meeting;
  insert into public.notes (entity_id, entity_kind, kind, topics)
    values (p_peter, 'person', 'meeting', 'VERIFY') returning id into n_peter_meeting;
  insert into public.notes (entity_id, entity_kind, body)
    values (p_anna, 'person', 'VERIFY') returning id into n_anna_plain;

  -- ---------------------------------------------------------------------------
  -- Part 1: invalid operations must be rejected with the expected error.
  -- Each runs in its own sub-transaction.
  -- ---------------------------------------------------------------------------
  for c in
    select * from (values
      ('Title: blank rejected',
        format('insert into public.follow_ups (entity_id, entity_kind, title) values (%L, ''person'', ''   '')', p_anna),
        '23514', 'follow_ups_title_check'),
      ('Title: 201 characters rejected',
        format('insert into public.follow_ups (entity_id, entity_kind, title) values (%L, ''person'', %L)', p_anna, repeat('a', 201)),
        '23514', 'follow_ups_title_check'),
      ('Title: required',
        format('insert into public.follow_ups (entity_id, entity_kind) values (%L, ''person'')', p_anna),
        '23502', null),
      ('Description: 10,001 characters rejected',
        format('insert into public.follow_ups (entity_id, entity_kind, title, description) values (%L, ''person'', ''x'', %L)', p_anna, repeat('d', 10001)),
        '23514', 'follow_ups_description_check'),
      ('Due date: 1999-12-31 rejected',
        format('insert into public.follow_ups (entity_id, entity_kind, title, due_date) values (%L, ''person'', ''x'', ''1999-12-31'')', p_anna),
        '23514', 'follow_ups_due_date_check'),
      ('Due date: 2100-01-01 rejected',
        format('insert into public.follow_ups (entity_id, entity_kind, title, due_date) values (%L, ''person'', ''x'', ''2100-01-01'')', p_anna),
        '23514', 'follow_ups_due_date_check'),
      ('Entry: nonexistent rejected',
        format('insert into public.follow_ups (entity_id, entity_kind, title) values (%L, ''person'', ''x'')', gen_random_uuid()),
        '23503', 'follow_ups_entity_fkey'),
      ('Entry: wrong kind for an existing entry rejected',
        format('insert into public.follow_ups (entity_id, entity_kind, title) values (%L, ''company'', ''x'')', p_anna),
        '23503', 'follow_ups_entity_fkey'),
      ('Entry: another user''s entry rejected',
        format('insert into public.follow_ups (entity_id, entity_kind, title) values (%L, ''person'', ''x'')', p_u2),
        '23503', 'follow_ups_entity_fkey'),
      ('Meeting: another user''s meeting rejected',
        format('insert into public.follow_ups (entity_id, entity_kind, title, meeting_note_id, meeting_person_id) values (%L, ''person'', ''x'', %L, %L)', p_anna, n_u2_meeting, p_u2),
        '23503', 'follow_ups_meeting_fkey'),
      ('Meeting: ordinary note rejected',
        format('insert into public.follow_ups (entity_id, entity_kind, title, meeting_note_id, meeting_person_id) values (%L, ''person'', ''x'', %L, %L)', p_anna, n_anna_plain, p_anna),
        '23503', 'follow_ups_meeting_fkey'),
      ('Meeting: paired with the wrong person rejected',
        format('insert into public.follow_ups (entity_id, entity_kind, title, meeting_note_id, meeting_person_id) values (%L, ''person'', ''x'', %L, %L)', p_anna, n_anna_meeting, p_peter),
        '23503', 'follow_ups_meeting_fkey'),
      ('Meeting: half reference rejected',
        format('insert into public.follow_ups (entity_id, entity_kind, title, meeting_note_id) values (%L, ''person'', ''x'', %L)', p_anna, n_anna_meeting),
        '23514', 'follow_ups_meeting_pair_check'),
      ('Meeting: note kind must be meeting',
        format('insert into public.follow_ups (entity_id, entity_kind, title, meeting_note_kind) values (%L, ''person'', ''x'', ''note'')', p_anna),
        '23514', 'follow_ups_meeting_note_kind_check'),
      ('create_follow_ups: unexpected field (owner_id) rejected',
        format('select * from public.create_follow_ups(%L::jsonb)',
               jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'owner_id', u2, 'entity_id', p_anna, 'entity_kind', 'person', 'title', 'x'))),
        '22023', null),
      ('create_follow_ups: same id twice in one request rejected',
        format('select * from public.create_follow_ups(%L::jsonb)',
               jsonb_build_array(jsonb_build_object('id', rpc_c, 'entity_id', p_anna, 'entity_kind', 'person', 'title', 'x'),
                                 jsonb_build_object('id', rpc_c, 'entity_id', p_anna, 'entity_kind', 'person', 'title', 'x'))),
        '22023', null),
      ('create_follow_ups: empty request rejected',
        $q$select * from public.create_follow_ups('[]'::jsonb)$q$, '22023', null)
    ) as t (name, sql, code, constraint_name)
  loop
    begin
      execute c.sql;
      failed := failed + 1;
      results := results || format('FAIL  %s — expected error %s but the statement succeeded', c.name, c.code);
    exception when others then
      get stacked diagnostics v_code = returned_sqlstate, v_constraint = constraint_name, v_message = message_text;
      if v_code = any (string_to_array(c.code, '|'))
         and (c.constraint_name is null or c.constraint_name = v_constraint) then
        passed := passed + 1;
        results := results || format('PASS  %s', c.name);
      else
        failed := failed + 1;
        results := results || format('FAIL  %s — expected %s/%s, got %s/%s: %s',
                                     c.name, c.code, coalesce(c.constraint_name, '*'),
                                     v_code, coalesce(nullif(v_constraint, ''), '-'), v_message);
      end if;
    end;
  end loop;

  -- ---------------------------------------------------------------------------
  -- Part 2: valid operations must succeed with the expected effects.
  -- now() is constant within this transaction, so a database-set completion
  -- time equals now() exactly.
  -- ---------------------------------------------------------------------------

  -- One follow-up for each kind of entry; owner comes from auth.uid().
  insert into public.follow_ups (entity_id, entity_kind, title) values (t_a, 'task', 'VERIFY task') returning id into f_task;
  insert into public.follow_ups (entity_id, entity_kind, title, due_date) values (c_acme, 'company', 'VERIFY company', '2099-12-31') returning id into f_company;
  insert into public.follow_ups (entity_id, entity_kind, title) values (p_anna, 'person', 'VERIFY person') returning id into f_person;
  ok_kinds := (select count(*) = 3 and bool_and(owner_id = u1 and not is_completed and completed_at is null)
               from public.follow_ups where id in (f_task, f_company, f_person));

  -- Repeated titles are allowed, also within one meeting.
  insert into public.follow_ups (entity_id, entity_kind, title, meeting_note_id, meeting_person_id)
    select p_anna, 'person', 'VERIFY same title', n_anna_meeting, p_anna from generate_series(1, 2);
  ok_repeat := (select count(*) = 2 from public.follow_ups where title = 'VERIFY same title');

  -- Completion is database-managed.
  insert into public.follow_ups (entity_id, entity_kind, title) values (p_anna, 'person', 'VERIFY complete me') returning id into f_done;
  update public.follow_ups set is_completed = true where id = f_done;
  ok_complete := (select is_completed and completed_at = now() from public.follow_ups where id = f_done);
  insert into public.follow_ups (entity_id, entity_kind, title, is_completed, completed_at)
    values (p_anna, 'person', 'VERIFY forged', true, '2001-01-01') returning completed_at into v_ts;
  ok_forged_insert := v_ts = now();
  insert into public.follow_ups (entity_id, entity_kind, title, completed_at)
    values (p_anna, 'person', 'VERIFY open forged', '2001-01-01') returning id into f_open;
  update public.follow_ups set completed_at = '2001-01-01' where id in (f_done, f_open);
  ok_forged_update := (select completed_at = now() from public.follow_ups where id = f_done)
                  and (select completed_at is null from public.follow_ups where id = f_open);
  update public.follow_ups set title = 'VERIFY completed, edited', is_completed = true where id = f_done;
  ok_resave := (select is_completed and completed_at = now() from public.follow_ups where id = f_done);
  update public.follow_ups set is_completed = false where id = f_done;
  ok_reopen := (select not is_completed and completed_at is null from public.follow_ups where id = f_done);

  -- Re-linking to another of the user's entries.
  update public.follow_ups set entity_id = c_acme, entity_kind = 'company' where id = f_person;
  ok_relink := (select entity_id = c_acme and entity_kind = 'company' from public.follow_ups where id = f_person);
  update public.follow_ups set entity_id = p_anna, entity_kind = 'person' where id = f_person;

  -- create_follow_ups: create, retry, partial batch, mismatch, other user.
  rpc_items := jsonb_build_array(
    jsonb_build_object('id', rpc_a, 'entity_id', p_anna, 'entity_kind', 'person', 'title', 'VERIFY rpc A',
                       'meeting_note_id', n_anna_meeting, 'meeting_person_id', p_anna),
    jsonb_build_object('id', rpc_b, 'entity_id', c_acme, 'entity_kind', 'company', 'title', 'VERIFY rpc B', 'due_date', '2026-12-31'));
  select count(*) into v_count from public.create_follow_ups(rpc_items);
  ok_rpc_create := v_count = 2 and (select count(*) = 2 from public.follow_ups where id in (rpc_a, rpc_b) and owner_id = u1);
  select count(*) into v_count from public.create_follow_ups(rpc_items);
  ok_rpc_retry := v_count = 2 and (select count(*) = 2 from public.follow_ups where title like 'VERIFY rpc %');
  select count(*) into v_count from public.create_follow_ups(rpc_items || jsonb_build_array(
    jsonb_build_object('id', rpc_c, 'entity_id', p_anna, 'entity_kind', 'person', 'title', 'VERIFY rpc C')));
  ok_rpc_partial := v_count = 3 and (select count(*) = 3 from public.follow_ups where title like 'VERIFY rpc %');
  begin
    perform public.create_follow_ups(jsonb_build_array(
      jsonb_build_object('id', gen_random_uuid(), 'entity_id', p_anna, 'entity_kind', 'person', 'title', 'VERIFY rpc new'),
      jsonb_build_object('id', rpc_a, 'entity_id', p_anna, 'entity_kind', 'person', 'title', 'VERIFY rpc A changed',
                         'meeting_note_id', n_anna_meeting, 'meeting_person_id', p_anna)));
    ok_rpc_mismatch := false;
  exception when others then
    get stacked diagnostics v_code = returned_sqlstate, v_constraint = constraint_name;
    ok_rpc_mismatch := v_code = '23505' and v_constraint = 'follow_ups_id_conflict'
                   and not exists (select 1 from public.follow_ups where title = 'VERIFY rpc new');
  end;
  perform set_config('request.jwt.claims', claims_u2, true);
  begin
    perform public.create_follow_ups(jsonb_build_array(
      jsonb_build_object('id', rpc_c, 'entity_id', p_anna, 'entity_kind', 'person', 'title', 'VERIFY rpc C')));
    ok_rpc_other_user := false;
  exception when others then
    get stacked diagnostics v_code = returned_sqlstate, v_constraint = constraint_name;
    ok_rpc_other_user := v_code = '23505' and v_constraint = 'follow_ups_id_conflict';
  end;
  perform set_config('request.jwt.claims', claims_u1, true);

  -- Deleting the originating meeting keeps the follow-ups; only the reference is cleared.
  insert into public.follow_ups (entity_id, entity_kind, title, description, due_date, is_completed, meeting_note_id, meeting_person_id)
    values (c_acme, 'company', 'VERIFY from meeting', 'kept', '2026-12-24', true, n_anna_meeting, p_anna)
    returning id into f_from_meeting;
  delete from public.notes where id = n_anna_meeting;
  ok_meeting_kept := not exists (select 1 from public.follow_ups where meeting_note_id = n_anna_meeting)
                 and (select count(*) = 4 from public.follow_ups
                      where id in (f_from_meeting, rpc_a) or title = 'VERIFY same title');
  ok_meeting_fields := (select meeting_note_id is null and meeting_person_id is null and title = 'VERIFY from meeting'
                               and description = 'kept' and due_date = '2026-12-24' and is_completed and completed_at = now()
                        from public.follow_ups where id = f_from_meeting);

  -- Deleting the meeting's person: their own follow-ups go, others from their meeting stay.
  insert into public.follow_ups (entity_id, entity_kind, title) values (p_peter, 'person', 'VERIFY on Peter') returning id into f_on_peter;
  insert into public.follow_ups (entity_id, entity_kind, title, meeting_note_id, meeting_person_id)
    values (c_acme, 'company', 'VERIFY from Peter meeting', n_peter_meeting, p_peter) returning id into f_from_peter_meeting;
  delete from public.people where id = p_peter;
  ok_person_delete := not exists (select 1 from public.follow_ups where id = f_on_peter);
  ok_person_other_kept := (select meeting_note_id is null and meeting_person_id is null
                           from public.follow_ups where id = f_from_peter_meeting);

  -- Task subtree and keep-children.
  insert into public.follow_ups (entity_id, entity_kind, title) values (t_root, 'task', 'VERIFY root') returning id into f_root;
  insert into public.follow_ups (entity_id, entity_kind, title) values (t_child, 'task', 'VERIFY child') returning id into f_child;
  insert into public.follow_ups (entity_id, entity_kind, title) values (t_grand, 'task', 'VERIFY grandchild') returning id into f_grand;
  insert into public.follow_ups (entity_id, entity_kind, title) values (t_b, 'task', 'VERIFY B') returning id into f_b;
  insert into public.follow_ups (entity_id, entity_kind, title) values (t_c, 'task', 'VERIFY C') returning id into f_c;
  perform public.delete_task_subtree(t_root);
  ok_subtree := not exists (select 1 from public.follow_ups where id in (f_root, f_child, f_grand))
            and exists (select 1 from public.follow_ups where id = f_task);
  perform public.delete_task_keep_children(t_b);
  ok_keep_children := not exists (select 1 from public.follow_ups where id = f_b)
                  and exists (select 1 from public.follow_ups where id = f_c);

  -- Deleting a company removes its follow-ups only.
  delete from public.companies where id = c_acme;
  ok_entry_delete := not exists (select 1 from public.follow_ups where entity_id = c_acme)
                 and exists (select 1 from public.follow_ups where id = f_person);

  -- Deleting a user removes all of that user's follow-ups and nobody else's.
  delete from auth.users where id = u2;
  ok_user_delete := not exists (select 1 from public.follow_ups where id = f_u2)
                and exists (select 1 from public.follow_ups where id = f_person);

  for c in
    select * from (values
      ('Valid: follow-ups for a task, a company and a person, owned by the signed-in user', ok_kinds),
      ('Valid: repeated titles allowed (also within one meeting)', ok_repeat),
      ('Completion: completing records the database time', ok_complete),
      ('Completion: a forged completed_at on insert is ignored', ok_forged_insert),
      ('Completion: completed_at cannot be changed by an update', ok_forged_update),
      -- now() is constant here, so keeping an OLDER time is verified locally (tests/db/follow-ups.test.ts).
      ('Completion: saving a completed follow-up keeps it completed with a time set', ok_resave),
      ('Completion: reopening clears the time', ok_reopen),
      ('Re-linking to another entry of the same user works', ok_relink),
      ('create_follow_ups: creates all items for the signed-in user', ok_rpc_create),
      ('create_follow_ups: retrying the same request creates no copies', ok_rpc_retry),
      ('create_follow_ups: partially existing batch inserts only the missing item', ok_rpc_partial),
      ('create_follow_ups: existing id with different content fails the whole call', ok_rpc_mismatch),
      ('create_follow_ups: another user''s existing id is never reported as created', ok_rpc_other_user),
      ('Meeting deleted: its follow-ups are kept', ok_meeting_kept),
      ('Meeting deleted: reference cleared; title, description, due date, completion kept', ok_meeting_fields),
      ('Person deleted: follow-ups linked to that person removed', ok_person_delete),
      ('Person deleted: follow-ups from their meeting linked elsewhere kept, reference cleared', ok_person_other_kept),
      ('Subtree delete: follow-ups of all deleted tasks removed, others kept', ok_subtree),
      ('Keep children: deleted task''s follow-ups removed, the moved subtask''s kept', ok_keep_children),
      ('Company deleted: its follow-ups removed, others kept', ok_entry_delete)
    ) as t (name, ok)
  loop
    if coalesce(c.ok, false) then
      passed := passed + 1;
      results := results || format('PASS  %s', c.name);
    else
      failed := failed + 1;
      results := results || format('FAIL  %s', c.name);
    end if;
  end loop;

  -- Checked last: deleting u2 above may have changed u2-dependent rows only.
  if coalesce(ok_user_delete, false) then
    passed := passed + 1;
    results := array_append(results, 'PASS  User deleted: all of that user''s follow-ups removed, nobody else''s');
  else
    failed := failed + 1;
    results := array_append(results, 'FAIL  User deleted: all of that user''s follow-ups removed, nobody else''s');
  end if;

  -- ---------------------------------------------------------------------------
  -- Always abort: undoes every change made above.
  -- ---------------------------------------------------------------------------
  raise exception '%', format(
    E'VERIFICATION FINISHED: %s passed, %s failed. All test data has been rolled back.\n%s',
    passed, failed, array_to_string(results, E'\n'))
    using hint = 'This error is intentional: raising it rolls back every temporary row.';
end
$verify$;
