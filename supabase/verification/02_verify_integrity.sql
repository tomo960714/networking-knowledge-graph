-- =============================================================================
-- Integrity verification: constraints, triggers, task deletion.
--
-- SAFE BY CONSTRUCTION: this is ONE statement (a DO block). It always ends by
-- raising an error that carries the results. An error undoes everything the
-- statement did, so ALL temporary rows (including the two temporary auth
-- users) are rolled back — regardless of how the SQL Editor handles
-- transactions. It creates no tables, functions or other schema objects.
--
-- Expected outcome: an ERROR whose message starts with
--   "VERIFICATION FINISHED: 38 passed, 0 failed"
-- Any other error message means the script stopped early (see the message).
--
-- Runs as the SQL Editor's postgres role (table owner, so RLS does not apply
-- here; RLS is verified separately through the API). auth.uid() is pointed at
-- the temporary users via request.jwt.claims, local to this transaction.
-- =============================================================================

do $verify$
declare
  u1 uuid := gen_random_uuid();  -- temporary user who owns the test data
  u2 uuid := gen_random_uuid();  -- temporary second user (cross-owner checks)

  t_root uuid; t_child uuid; t_grand uuid; t_other uuid;
  t_a uuid; t_b uuid; t_c uuid;
  c_acme uuid; c_globex uuid;
  p_ada uuid; p_bob uuid; p_carol uuid; p_u2 uuid;
  n_ada_meeting uuid; n_bob_meeting uuid; n_ada_plain uuid;
  tag_id uuid; custom_type uuid;
  r_knows uuid; r_rec uuid;
  ok_multiple bool; ok_undirected bool; ok_entities bool; ok_note_cleared bool;
  ok_keep_gone bool; ok_keep_moved bool; ok_subtree_gone bool; ok_subtree_attached bool;
  ok_subtree_rest bool; ok_person_delete bool;
  v_count int;

  passed int := 0;
  failed int := 0;
  results text[] := '{}';

  c record;
  v_code text; v_constraint text; v_message text;
begin
  -- ---------------------------------------------------------------------------
  -- Setup: two temporary auth users and sample data owned by u1
  -- ---------------------------------------------------------------------------
  insert into auth.users (id, email, aud, role) values
    (u1, 'phase-c-' || u1 || '@example.invalid', 'authenticated', 'authenticated'),
    (u2, 'phase-c-' || u2 || '@example.invalid', 'authenticated', 'authenticated');

  perform set_config('request.jwt.claims', json_build_object('sub', u2, 'role', 'authenticated')::text, true);
  insert into public.people (name) values ('VERIFY other-user person') returning id into p_u2;

  perform set_config('request.jwt.claims', json_build_object('sub', u1, 'role', 'authenticated')::text, true);

  insert into public.tasks (name) values ('VERIFY root') returning id into t_root;
  insert into public.tasks (name, parent_id) values ('VERIFY child', t_root) returning id into t_child;
  insert into public.tasks (name, parent_id) values ('VERIFY grandchild', t_child) returning id into t_grand;
  insert into public.tasks (name) values ('VERIFY other') returning id into t_other;
  insert into public.tasks (name) values ('VERIFY A') returning id into t_a;
  insert into public.tasks (name, parent_id) values ('VERIFY B', t_a) returning id into t_b;
  insert into public.tasks (name, parent_id) values ('VERIFY C', t_b) returning id into t_c;
  insert into public.companies (name, website) values ('VERIFY Acme', 'https://acme.example') returning id into c_acme;
  insert into public.companies (name) values ('VERIFY Globex') returning id into c_globex;
  insert into public.people (name) values ('VERIFY Ada') returning id into p_ada;
  insert into public.people (name) values ('VERIFY Bob') returning id into p_bob;
  insert into public.people (name) values ('VERIFY Carol') returning id into p_carol;
  insert into public.notes (entity_id, entity_kind, kind, topics)
    values (p_ada, 'person', 'meeting', 'VERIFY') returning id into n_ada_meeting;
  insert into public.notes (entity_id, entity_kind, kind, topics)
    values (p_bob, 'person', 'meeting', 'VERIFY') returning id into n_bob_meeting;
  insert into public.notes (entity_id, entity_kind, body)
    values (p_ada, 'person', 'VERIFY') returning id into n_ada_plain;
  insert into public.tags (name) values ('VERIFY tag') returning id into tag_id;
  insert into public.relationship_types (name, is_directed, source_kind, target_kind)
    values ('VERIFY custom type', true, 'person', 'person') returning id into custom_type;
  insert into public.relationships (source_id, source_kind, target_id, target_kind, type_id)
    values (p_ada, 'person', p_carol, 'person', custom_type);

  -- ---------------------------------------------------------------------------
  -- Part 1: invalid operations must be rejected with the expected error.
  -- Each runs in its own sub-transaction.
  -- ---------------------------------------------------------------------------
  for c in
    select * from (values
      ('Task: blank name rejected',
        $q$insert into public.tasks (name) values ('   ')$q$, '23514', 'tasks_name_check'),
      ('Task: cannot be its own parent',
        format('update public.tasks set parent_id = %L where id = %L', t_root, t_root), '23514', null),
      ('Task: cannot move under its own descendant (cycle)',
        format('update public.tasks set parent_id = %L where id = %L', t_grand, t_root), '23514', 'tasks_no_cycle'),
      ('Task: nonexistent parent rejected',
        format('insert into public.tasks (name, parent_id) values (''x'', %L)', gen_random_uuid()), '23503', 'tasks_parent_fkey'),
      ('Task: cannot be created on behalf of a different user than the signed-in one',
        format('insert into public.tasks (owner_id, name) values (%L, ''x'')', u2), '42501', null),
      ('Task: plain delete of a task with subtasks blocked',
        format('delete from public.tasks where id = %L', t_root), '23503', 'tasks_parent_fkey'),
      ('Company: website must be http(s)',
        $q$insert into public.companies (name, website) values ('x', 'acme.example')$q$, '23514', 'companies_website_check'),
      ('Relationship: task–task rejected',
        format('insert into public.relationships (source_id, source_kind, target_id, target_kind, custom_label) values (%L, ''task'', %L, ''task'', ''x'')', t_root, t_other),
        '23514', 'relationships_valid_pair_check'),
      ('Relationship: company–company rejected',
        format('insert into public.relationships (source_id, source_kind, target_id, target_kind, custom_label) values (%L, ''company'', %L, ''company'', ''x'')', c_acme, c_globex),
        '23514', 'relationships_valid_pair_check'),
      ('Relationship: self-link rejected',
        format('insert into public.relationships (source_id, source_kind, target_id, target_kind, custom_label) values (%L, ''person'', %L, ''person'', ''x'')', p_ada, p_ada),
        '23514', 'relationships_not_self_check'),
      ('Relationship: nonexistent target rejected',
        format('insert into public.relationships (source_id, source_kind, target_id, target_kind, custom_label) values (%L, ''person'', %L, ''company'', ''x'')', p_ada, gen_random_uuid()),
        '23503', 'relationships_target_fkey'),
      ('Relationship: wrong kind for an existing entry rejected',
        format('insert into public.relationships (source_id, source_kind, target_id, target_kind, custom_label) values (%L, ''task'', %L, ''company'', ''x'')', t_other, p_ada),
        '23503', 'relationships_target_fkey'),
      ('Relationship: entry of another user rejected',
        format('insert into public.relationships (owner_id, source_id, source_kind, target_id, target_kind, custom_label) values (%L, %L, ''person'', %L, ''task'', ''x'')', u2, p_u2, t_other),
        '23503', 'relationships_target_fkey'),
      ('Relationship: type or label required',
        format('insert into public.relationships (source_id, source_kind, target_id, target_kind) values (%L, ''person'', %L, ''person'')', p_ada, p_bob),
        '23514', 'relationships_type_or_label_check'),
      ('Relationship: "Works at" rejected for person → person',
        format('insert into public.relationships (source_id, source_kind, target_id, target_kind, type_id) values (%L, ''person'', %L, ''person'', (select id from public.relationship_types where key = ''works_at''))', p_ada, p_bob),
        '23514', 'relationships_type_kinds'),
      ('Relationship: "Works at" rejected in reverse (company → person)',
        format('insert into public.relationships (source_id, source_kind, target_id, target_kind, type_id) values (%L, ''company'', %L, ''person'', (select id from public.relationship_types where key = ''works_at''))', c_acme, p_ada),
        '23514', 'relationships_type_kinds'),
      ('Relationship: plain note cannot be the originating meeting',
        format('insert into public.relationships (source_id, source_kind, target_id, target_kind, custom_label, source_note_id) values (%L, ''person'', %L, ''person'', ''x'', %L)', p_ada, p_bob, n_ada_plain),
        '23503', 'relationships_source_note_fkey'),
      ('Relationship: meeting must belong to the source person (target''s meeting rejected)',
        format('insert into public.relationships (source_id, source_kind, target_id, target_kind, type_id, source_note_id) values (%L, ''person'', %L, ''person'', (select id from public.relationship_types where key = ''recommended''), %L)', p_ada, p_bob, n_bob_meeting),
        '23503', 'relationships_source_note_fkey'),
      -- ON DELETE RESTRICT reports 23503 up to PostgreSQL 17 and 23001 from 18 on.
      ('Relationship type: custom type in use cannot be deleted',
        format('delete from public.relationship_types where id = %L', custom_type), '23503|23001', 'relationships_type_id_fkey'),
      ('Relationship type: direction of a type in use cannot change',
        format('update public.relationship_types set is_directed = false where id = %L', custom_type), '23514', 'relationship_types_in_use'),
      ('Note: meeting notes not allowed on companies',
        format('insert into public.notes (entity_id, entity_kind, kind) values (%L, ''company'', ''meeting'')', c_acme),
        '23514', 'notes_meeting_only_for_people_check'),
      ('Note: meeting sections not allowed on plain notes',
        format('insert into public.notes (entity_id, entity_kind, topics) values (%L, ''person'', ''x'')', p_ada),
        '23514', 'notes_meeting_fields_check'),
      ('Note: type cannot change after creation',
        format('update public.notes set kind = ''note'', topics = null where id = %L', n_ada_meeting), '23514', 'notes_identity_immutable'),
      ('Note: cannot move to another entry',
        format('update public.notes set entity_id = %L where id = %L', p_bob, n_ada_plain), '23514', 'notes_identity_immutable'),
      ('Tag: cannot be attached to a task',
        format('insert into public.entity_tags (entity_id, entity_kind, tag_id) values (%L, ''task'', %L)', t_other, tag_id),
        '23514', 'entity_tags_kind_check'),
      ('Tag: names unique ignoring case and spaces',
        $q$insert into public.tags (name) values ('  verify TAG ')$q$, '23505', 'tags_owner_name_key'),
      ('Node position: NaN rejected',
        format('insert into public.node_positions (entity_id, entity_kind, x, y) values (%L, ''task'', ''NaN'', 0)', t_other),
        '23514', 'node_positions_x_check')
    ) as t (name, sql, code, constraint_name)
  loop
    begin
      execute c.sql;
      failed := failed + 1;
      results := results || format('FAIL  %s — expected error %s but the statement succeeded', c.name, c.code);
    exception when others then
      get stacked diagnostics v_code = returned_sqlstate, v_constraint = constraint_name, v_message = message_text;
      -- c.code may list accepted alternatives separated by "|".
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
  -- Each value is captured right after the step it verifies.
  -- ---------------------------------------------------------------------------

  -- Multiple relationships between the same two people; direction comes from the type.
  insert into public.relationships (source_id, source_kind, target_id, target_kind, type_id, is_directed)
    values (p_ada, 'person', p_bob, 'person', (select id from public.relationship_types where key = 'knows'), true)
    returning id into r_knows;
  insert into public.relationships (source_id, source_kind, target_id, target_kind, type_id)
    values (p_ada, 'person', p_bob, 'person', (select id from public.relationship_types where key = 'worked_with'));
  insert into public.relationships (source_id, source_kind, target_id, target_kind, type_id, source_note_id)
    values (p_ada, 'person', p_bob, 'person', (select id from public.relationship_types where key = 'recommended'), n_ada_meeting)
    returning id into r_rec;
  ok_multiple := (select count(*) = 3 from public.relationships where source_id = p_ada and target_id = p_bob);
  ok_undirected := (select not is_directed from public.relationships where id = r_knows);
  ok_entities := not exists (
    select 1 from (select id, kind, owner_id from public.tasks
                   union all select id, kind, owner_id from public.companies
                   union all select id, kind, owner_id from public.people) d
    where d.owner_id in (u1, u2)
      and not exists (select 1 from public.entities e where e.id = d.id and e.kind = d.kind));

  -- Deleting the originating meeting keeps the relationship and clears the reference.
  delete from public.notes where id = n_ada_meeting;
  ok_note_cleared := (select source_note_id is null from public.relationships where id = r_rec);

  -- Keep children: B is removed, its child C moves up to A.
  perform public.delete_task_keep_children(t_b);
  ok_keep_gone := not exists (select 1 from public.tasks where id = t_b);
  ok_keep_moved := (select parent_id = t_a from public.tasks where id = t_c);

  -- Subtree: root → child → grandchild, with attached relationship, note and position.
  insert into public.relationships (source_id, source_kind, target_id, target_kind, type_id)
    values (p_ada, 'person', t_grand, 'task', (select id from public.relationship_types where key = 'has_expertise_in'));
  insert into public.relationships (source_id, source_kind, target_id, target_kind, type_id)
    values (p_ada, 'person', t_other, 'task', (select id from public.relationship_types where key = 'has_expertise_in'));
  insert into public.notes (entity_id, entity_kind, body) values (t_child, 'task', 'VERIFY');
  insert into public.node_positions (entity_id, entity_kind, x, y) values (t_grand, 'task', 10, 20);
  select public.delete_task_subtree(t_root) into v_count;
  ok_subtree_gone := not exists (select 1 from public.tasks where id in (t_root, t_child, t_grand))
                 and not exists (select 1 from public.entities where id in (t_root, t_child, t_grand));
  ok_subtree_attached := not exists (select 1 from public.relationships where target_id in (t_root, t_child, t_grand))
                     and not exists (select 1 from public.notes where entity_id in (t_root, t_child, t_grand))
                     and not exists (select 1 from public.node_positions where entity_id in (t_root, t_child, t_grand));
  ok_subtree_rest := exists (select 1 from public.tasks where id = t_other)
                 and exists (select 1 from public.people where id = p_ada)
                 and exists (select 1 from public.relationships where source_id = p_ada and target_id = t_other);

  -- Deleting a person removes only that person's relationships.
  delete from public.people where id = p_bob;
  ok_person_delete := not exists (select 1 from public.relationships where p_bob in (source_id, target_id))
                  and exists (select 1 from public.relationships where source_id = p_ada and target_id = p_carol)
                  and exists (select 1 from public.people where id = p_ada);

  for c in
    select * from (values
      ('Valid: three distinct relationships between the same two people', ok_multiple),
      ('Valid: undirected type "Knows" stored as undirected', ok_undirected),
      ('Valid: every task, company and person has its entities row', ok_entities),
      ('Valid: deleting the originating meeting kept the relationship, cleared the reference', ok_note_cleared),
      ('Keep children: deleted task is gone', ok_keep_gone),
      ('Keep children: its child moved up to the grandparent', ok_keep_moved),
      ('Subtree: reported 3 deleted tasks', v_count = 3),
      ('Subtree: root, child and grandchild gone (tasks and entities)', ok_subtree_gone),
      ('Subtree: their relationships, notes and positions gone', ok_subtree_attached),
      ('Subtree: unrelated task, person and other relationship survive', ok_subtree_rest),
      ('Person delete: only that person''s relationships removed', ok_person_delete)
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

  -- ---------------------------------------------------------------------------
  -- Always abort: undoes every change made above.
  -- ---------------------------------------------------------------------------
  raise exception '%', format(
    E'VERIFICATION FINISHED: %s passed, %s failed. All test data has been rolled back.\n%s',
    passed, failed, array_to_string(results, E'\n'))
    using hint = 'This error is intentional: raising it rolls back every temporary row.';
end
$verify$;
