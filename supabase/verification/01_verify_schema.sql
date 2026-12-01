-- READ-ONLY schema verification. Run in the Supabase SQL Editor AFTER applying
-- 20261128120000_initial_schema.sql. It only reads system catalogs and the
-- built-in relationship types; it changes nothing.
--
-- Returns one row per check. Every row should say PASS.

with
expected_tables (t) as (
  values ('entities'), ('tasks'), ('companies'), ('people'), ('notes'),
         ('relationship_types'), ('relationships'), ('tags'), ('entity_tags'), ('node_positions')
),
tbl as (
  select c.oid, c.relname, c.relrowsecurity
  from pg_class c
  join expected_tables e on e.t = c.relname
  where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
),
expected_policies (tablename, policyname) as (
  values ('entities', 'entities_owner_select'),
         ('tasks', 'tasks_owner_all'),
         ('companies', 'companies_owner_all'),
         ('people', 'people_owner_all'),
         ('notes', 'notes_owner_all'),
         ('relationships', 'relationships_owner_all'),
         ('tags', 'tags_owner_all'),
         ('entity_tags', 'entity_tags_owner_all'),
         ('node_positions', 'node_positions_owner_all'),
         ('relationship_types', 'relationship_types_select'),
         ('relationship_types', 'relationship_types_owner_insert'),
         ('relationship_types', 'relationship_types_owner_update'),
         ('relationship_types', 'relationship_types_owner_delete')
),
actual_policies as (
  select tablename::text, policyname::text, roles
  from pg_policies
  where schemaname = 'public' and tablename in (select t from expected_tables)
),
expected_triggers (tablename, name) as (
  values ('tasks', 'tasks_create_entity'), ('tasks', 'tasks_prevent_cycle'),
         ('tasks', 'tasks_set_updated_at'), ('tasks', 'tasks_delete_entity'),
         ('companies', 'companies_create_entity'), ('companies', 'companies_set_updated_at'),
         ('companies', 'companies_delete_entity'),
         ('people', 'people_create_entity'), ('people', 'people_set_updated_at'),
         ('people', 'people_delete_entity'),
         ('notes', 'notes_prevent_identity_change'), ('notes', 'notes_set_updated_at'),
         ('relationships', 'relationships_apply_type'), ('relationships', 'relationships_set_updated_at'),
         ('relationship_types', 'relationship_types_protect_in_use'),
         ('relationship_types', 'relationship_types_set_updated_at'),
         ('tags', 'tags_set_updated_at'),
         ('node_positions', 'node_positions_set_updated_at')
),
actual_triggers as (
  select c.relname::text as tablename, tg.tgname::text as name, tg.tgenabled
  from pg_trigger tg
  join pg_class c on c.oid = tg.tgrelid
  where not tg.tgisinternal
    and c.relnamespace = 'public'::regnamespace
    and c.relname in (select t from expected_tables)
),
expected_enums (typname, labels) as (
  values ('entity_kind', array['task', 'company', 'person']),
         ('contact_status', array['identified', 'recommended', 'contacted', 'connected', 'met']),
         ('interest_level', array['low', 'medium', 'high']),
         ('confidence_level', array['hypothesis', 'indicated', 'confirmed']),
         ('note_kind', array['note', 'meeting'])
),
actual_enums as (
  select t.typname::text, array_agg(e.enumlabel::text order by e.enumsortorder) as labels
  from pg_type t join pg_enum e on e.enumtypid = t.oid
  where t.typnamespace = 'public'::regnamespace
  group by t.typname
),
expected_functions (proname, is_definer, is_rpc) as (
  values ('set_updated_at', false, false),
         ('create_entity_for_row', true, false),
         ('delete_entity_for_row', true, false),
         ('tasks_prevent_cycle', false, false),
         ('notes_prevent_identity_change', false, false),
         ('relationships_apply_type', false, false),
         ('relationship_types_protect_in_use', false, false),
         ('delete_task_keep_children', false, true),
         ('delete_task_subtree', false, true)
),
fn as (
  select p.oid, p.proname::text, p.prosecdef, p.proconfig, e.is_definer, e.is_rpc
  from pg_proc p
  join expected_functions e on e.proname = p.proname
  where p.pronamespace = 'public'::regnamespace
),
all_privs (priv) as (
  values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')
),
expected_constraints (name) as (
  values ('tasks_entity_fkey'), ('tasks_parent_fkey'), ('tasks_not_own_parent_check'),
         ('companies_entity_fkey'), ('people_entity_fkey'),
         ('notes_entity_fkey'), ('notes_meeting_only_for_people_check'), ('notes_meeting_fields_check'),
         ('relationships_source_fkey'), ('relationships_target_fkey'), ('relationships_source_note_fkey'),
         ('relationships_not_self_check'), ('relationships_valid_pair_check'),
         ('relationships_type_or_label_check'), ('relationship_types_valid_pair_check'),
         ('entity_tags_entity_fkey'), ('entity_tags_tag_fkey'), ('entity_tags_kind_check'),
         ('node_positions_entity_fkey')
),
checks (sort, check_name, ok, details) as (
  select 1, 'PostgreSQL 15 or newer',
         current_setting('server_version_num')::int >= 150000,
         current_setting('server_version')

  union all
  select 2, 'All 10 tables exist',
         (select count(*) from tbl) = 10,
         coalesce((select 'missing: ' || string_agg(t, ', ') from expected_tables
                   where t not in (select relname from tbl)), '10 of 10')

  union all
  select 3, 'Row Level Security enabled on all 10 tables',
         (select count(*) from tbl where relrowsecurity) = 10,
         coalesce((select 'RLS off: ' || string_agg(relname, ', ') from tbl where not relrowsecurity),
                  'enabled everywhere')

  union all
  select 4, 'Exactly the 13 expected policies',
         not exists (select tablename, policyname from expected_policies
                     except select tablename, policyname from actual_policies)
         and not exists (select tablename, policyname from actual_policies
                         except select tablename, policyname from expected_policies),
         (select count(*) || ' policies found' from actual_policies)

  union all
  select 5, 'Policies apply only to role "authenticated"',
         not exists (select 1 from actual_policies where roles <> array['authenticated']::name[]),
         coalesce((select 'other roles on: ' || string_agg(policyname, ', ') from actual_policies
                   where roles <> array['authenticated']::name[]), 'ok')

  union all
  select 6, 'anon has NO privileges on any table',
         not exists (select 1 from tbl cross join all_privs
                     where has_table_privilege('anon', tbl.oid, all_privs.priv)),
         coalesce((select string_agg(tbl.relname || ':' || all_privs.priv, ', ')
                   from tbl cross join all_privs
                   where has_table_privilege('anon', tbl.oid, all_privs.priv)), 'none')

  union all
  select 7, 'authenticated: entities is read-only',
         (select has_table_privilege('authenticated', oid, 'SELECT')
                 and not has_table_privilege('authenticated', oid, 'INSERT')
                 and not has_table_privilege('authenticated', oid, 'UPDATE')
                 and not has_table_privilege('authenticated', oid, 'DELETE')
          from tbl where relname = 'entities'),
         'SELECT only'

  union all
  select 8, 'authenticated: SELECT/INSERT/UPDATE/DELETE on the other 9 tables',
         not exists (select 1 from tbl cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) p (priv)
                     where tbl.relname <> 'entities'
                       and not has_table_privilege('authenticated', tbl.oid, p.priv)),
         coalesce((select 'missing: ' || string_agg(tbl.relname || ':' || p.priv, ', ')
                   from tbl cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) p (priv)
                   where tbl.relname <> 'entities'
                     and not has_table_privilege('authenticated', tbl.oid, p.priv)), 'ok')

  union all
  select 9, 'authenticated: no TRUNCATE / REFERENCES / TRIGGER (TRUNCATE bypasses RLS)',
         not exists (select 1 from tbl cross join (values ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p (priv)
                     where has_table_privilege('authenticated', tbl.oid, p.priv)),
         coalesce((select string_agg(tbl.relname || ':' || p.priv, ', ')
                   from tbl cross join (values ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p (priv)
                   where has_table_privilege('authenticated', tbl.oid, p.priv)), 'none')

  union all
  select 10, 'Enum types have the expected values in order',
         not exists (select 1 from expected_enums e
                     left join actual_enums a using (typname)
                     where a.labels is distinct from e.labels),
         coalesce((select 'mismatch: ' || string_agg(e.typname, ', ') from expected_enums e
                   left join actual_enums a using (typname)
                   where a.labels is distinct from e.labels), '5 of 5')

  union all
  select 11, 'All 9 functions exist with a fixed search_path',
         (select count(*) from fn) = 9
         and not exists (select 1 from fn
                         where not coalesce(exists (select 1 from unnest(proconfig) c
                                                    where c like 'search_path=%'), false)),
         (select count(*) || ' of 9 found' from fn)

  union all
  select 12, 'Only the two entity-registry trigger functions are SECURITY DEFINER',
         not exists (select 1 from fn where prosecdef <> is_definer),
         coalesce((select 'unexpected: ' || string_agg(proname, ', ') from fn where prosecdef <> is_definer),
                  'create_entity_for_row, delete_entity_for_row')

  union all
  select 13, 'Delete functions: authenticated may execute, anon may not',
         not exists (select 1 from fn where is_rpc
                     and (not has_function_privilege('authenticated', oid, 'EXECUTE')
                          or has_function_privilege('anon', oid, 'EXECUTE'))),
         'delete_task_keep_children, delete_task_subtree'

  union all
  select 14, 'Trigger functions not executable by anon or authenticated',
         not exists (select 1 from fn where not is_rpc
                     and (has_function_privilege('anon', oid, 'EXECUTE')
                          or has_function_privilege('authenticated', oid, 'EXECUTE'))),
         coalesce((select 'executable: ' || string_agg(proname, ', ') from fn where not is_rpc
                   and (has_function_privilege('anon', oid, 'EXECUTE')
                        or has_function_privilege('authenticated', oid, 'EXECUTE'))), 'ok')

  union all
  select 15, 'All 18 triggers present and enabled',
         not exists (select tablename, name from expected_triggers
                     except select tablename, name from actual_triggers where tgenabled = 'O'),
         coalesce((select 'missing/disabled: ' || string_agg(name, ', ') from expected_triggers e
                   where not exists (select 1 from actual_triggers a
                                     where a.tablename = e.tablename and a.name = e.name and a.tgenabled = 'O')),
                  (select count(*) || ' triggers' from actual_triggers))

  union all
  select 16, 'Key integrity constraints present',
         not exists (select name from expected_constraints
                     except select conname::text from pg_constraint
                     where connamespace = 'public'::regnamespace),
         coalesce((select 'missing: ' || string_agg(name, ', ') from expected_constraints
                   where name not in (select conname from pg_constraint
                                      where connamespace = 'public'::regnamespace)), '19 of 19')

  union all
  select 17, 'Meeting-note reference must belong to the source person',
         coalesce((select pg_get_constraintdef(oid) ~
                     '^FOREIGN KEY \(source_note_id, source_id, source_note_kind, owner_id\) REFERENCES (public\.)?notes\(id, entity_id, kind, owner_id\) ON DELETE SET NULL \(source_note_id\)'
                   from pg_constraint where conname = 'relationships_source_note_fkey'
                     and connamespace = 'public'::regnamespace), false),
         coalesce((select pg_get_constraintdef(oid) from pg_constraint
                   where conname = 'relationships_source_note_fkey'
                     and connamespace = 'public'::regnamespace), 'missing')

  union all
  select 18, 'Plain delete of a task with subtasks is blocked (parent FK is NO ACTION)',
         coalesce((select confdeltype = 'a' from pg_constraint
                   where conname = 'tasks_parent_fkey' and connamespace = 'public'::regnamespace), false),
         'ON DELETE NO ACTION'

  union all
  select 19, 'Seven built-in relationship types seeded',
         (select array_agg(key order by key) from public.relationship_types where owner_id is null)
           = array['has_expertise_in', 'introduced_me_to', 'knows', 'potential_application',
                   'recommended', 'worked_with', 'works_at'],
         (select count(*) || ' built-in types' from public.relationship_types where owner_id is null)
)
select check_name, case when ok then 'PASS' else 'FAIL' end as status, details
from checks
order by sort;
