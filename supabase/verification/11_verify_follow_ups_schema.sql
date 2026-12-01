-- READ-ONLY schema verification. Run in the Supabase SQL Editor AFTER applying
-- 20261130120000_follow_ups.sql. It only reads system catalogs; it changes
-- nothing. Run 01_verify_schema.sql afterwards as well: it must still report
-- 19 PASS (the original schema is unchanged).
--
-- Returns one row per check (21). Every row should say PASS.
--
-- Function privileges (checks 18-20) are read from the ACLs directly; a NULL
-- ACL is treated as PostgreSQL's default (EXECUTE for PUBLIC). Expected on
-- the hosted project: create_follow_ups -> authenticated plus the owner and
-- Supabase's administrative roles (postgres, service_role, supabase_admin);
-- the trigger function -> only the owner and those administrative roles.

with
tbl as (
  select c.oid, c.relrowsecurity
  from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname = 'follow_ups'
),
expected_columns (name, type, not_null) as (
  values ('id', 'uuid', true), ('owner_id', 'uuid', true), ('entity_id', 'uuid', true),
         ('entity_kind', 'entity_kind', true), ('title', 'text', true), ('description', 'text', false),
         ('due_date', 'date', false), ('is_completed', 'bool', true), ('completed_at', 'timestamptz', false),
         ('meeting_note_id', 'uuid', false), ('meeting_person_id', 'uuid', false),
         ('meeting_note_kind', 'note_kind', true), ('created_at', 'timestamptz', true),
         ('updated_at', 'timestamptz', true)
),
actual_columns as (
  select a.attname::text as name, t.typname::text as type, a.attnotnull as not_null,
         pg_get_expr(d.adbin, d.adrelid) as default_expr
  from pg_attribute a
  join tbl on tbl.oid = a.attrelid
  join pg_type t on t.oid = a.atttypid
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where a.attnum > 0 and not a.attisdropped
),
expected_constraints (name) as (
  values ('follow_ups_pkey'), ('follow_ups_entity_fkey'), ('follow_ups_meeting_fkey'),
         ('follow_ups_title_check'), ('follow_ups_description_check'), ('follow_ups_due_date_check'),
         ('follow_ups_meeting_note_kind_check'), ('follow_ups_meeting_pair_check'),
         ('follow_ups_completion_check')
),
con as (
  select conname::text as name, contype, pg_get_constraintdef(oid) as def
  from pg_constraint where conrelid = (select oid from tbl)
),
idx as (
  select ic.relname::text as name, i.indisunique
  from pg_index i join pg_class ic on ic.oid = i.indexrelid
  where i.indrelid = (select oid from tbl)
),
pol as (
  select policyname::text, cmd::text, roles, qual, with_check
  from pg_policies where schemaname = 'public' and tablename = 'follow_ups'
),
trg as (
  select tg.tgname::text as name, tg.tgenabled, pg_get_triggerdef(tg.oid) as def
  from pg_trigger tg where tg.tgrelid = (select oid from tbl) and not tg.tgisinternal
),
fn as (
  select p.oid, p.proname::text, p.prosecdef, p.proconfig, p.proowner,
         -- A NULL ACL means PostgreSQL's default: EXECUTE for PUBLIC and the owner.
         coalesce(p.proacl, acldefault('f', p.proowner)) as acl
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.proname in ('follow_ups_manage_completion', 'create_follow_ups')
),
-- Every role holding a direct EXECUTE grant on either function (grantee 0 = PUBLIC).
fn_exec as (
  select fn.proname, fn.proowner, a.grantee,
         case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end as grantee_name
  from fn, aclexplode(fn.acl) a
  where a.privilege_type = 'EXECUTE'
),
-- Roles allowed to hold EXECUTE besides the function owner: Supabase's own
-- administrative roles (granted by its default privileges), plus
-- authenticated for create_follow_ups only.
fn_admin_roles (name) as (
  values ('postgres'), ('service_role'), ('supabase_admin')
),
all_privs (priv) as (
  values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')
),
original_tables (t) as (
  values ('entities'), ('tasks'), ('companies'), ('people'), ('notes'),
         ('relationship_types'), ('relationships'), ('tags'), ('entity_tags'), ('node_positions')
),
checks (sort, check_name, ok, details) as (
  select 1, 'PostgreSQL 15 or newer',
         current_setting('server_version_num')::int >= 150000,
         current_setting('server_version')

  union all
  select 2, 'Table follow_ups exists',
         exists (select 1 from tbl), coalesce((select 'found' from tbl), 'missing')

  union all
  select 3, 'Exactly the 14 expected columns, types and NOT NULL',
         exists (select 1 from tbl)
         and not exists (select name, type, not_null from expected_columns
                         except select name, type, not_null from actual_columns)
         and not exists (select name, type, not_null from actual_columns
                         except select name, type, not_null from expected_columns),
         coalesce((select 'differs: ' || string_agg(name, ', ') from (
                     (select name from expected_columns except
                      select e.name from expected_columns e join actual_columns a using (name, type, not_null))
                     union
                     (select name from actual_columns where name not in (select name from expected_columns))) d),
                  (select count(*) || ' columns' from actual_columns))

  union all
  select 4, 'Defaults: id random, owner = auth.uid(), open, meeting kind, timestamps now()',
         coalesce((select bool_and(case name
                     when 'id' then default_expr = 'gen_random_uuid()'
                     when 'owner_id' then default_expr = 'auth.uid()'
                     when 'is_completed' then default_expr = 'false'
                     when 'meeting_note_kind' then default_expr like '''meeting''::%'
                     when 'created_at' then default_expr = 'now()'
                     when 'updated_at' then default_expr = 'now()'
                     else default_expr is null end)
                   from actual_columns), false),
         coalesce((select string_agg(name || '=' || default_expr, ', ' order by name)
                   from actual_columns where default_expr is not null), 'no defaults')

  union all
  select 5, 'Row Level Security enabled',
         coalesce((select relrowsecurity from tbl), false), 'follow_ups'

  union all
  select 6, 'Exactly one policy: follow_ups_owner_all, ALL, role authenticated',
         (select count(*) from pol) = 1
         and exists (select 1 from pol where policyname = 'follow_ups_owner_all' and cmd = 'ALL'
                     and roles = array['authenticated']::name[]),
         (select count(*) || ' policies' from pol)

  union all
  select 7, 'Policy limits reads and writes to owner_id = auth.uid()',
         exists (select 1 from pol
                 where replace(qual, ' ', '') ~ 'owner_id=\(?SELECTauth\.uid\(\)'
                   and replace(with_check, ' ', '') ~ 'owner_id=\(?SELECTauth\.uid\(\)'),
         coalesce((select 'using ' || qual || ' / check ' || with_check from pol), 'missing')

  union all
  select 8, 'anon has NO privileges on follow_ups',
         exists (select 1 from tbl)
         and not exists (select 1 from tbl cross join all_privs
                         where has_table_privilege('anon', tbl.oid, all_privs.priv)),
         coalesce((select string_agg(all_privs.priv, ', ') from tbl cross join all_privs
                   where has_table_privilege('anon', tbl.oid, all_privs.priv)), 'none')

  union all
  select 9, 'authenticated: SELECT/INSERT/UPDATE/DELETE',
         exists (select 1 from tbl)
         and not exists (select 1 from tbl cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) p (priv)
                         where not has_table_privilege('authenticated', tbl.oid, p.priv)),
         'ok if PASS'

  union all
  select 10, 'authenticated: no TRUNCATE / REFERENCES / TRIGGER (TRUNCATE bypasses RLS)',
         exists (select 1 from tbl)
         and not exists (select 1 from tbl cross join (values ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p (priv)
                         where has_table_privilege('authenticated', tbl.oid, p.priv)),
         coalesce((select string_agg(p.priv, ', ') from tbl cross join (values ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p (priv)
                   where has_table_privilege('authenticated', tbl.oid, p.priv)), 'none')

  union all
  select 11, 'All 9 constraints present',
         not exists (select name from expected_constraints except select name from con),
         coalesce((select 'missing: ' || string_agg(name, ', ') from expected_constraints
                   where name not in (select name from con)), '9 of 9')

  union all
  select 12, 'Linked entry: same owner and kind via entities, deleted with the entry',
         coalesce((select def ~ '^FOREIGN KEY \(entity_id, entity_kind, owner_id\) REFERENCES (public\.)?entities\(id, kind, owner_id\) ON DELETE CASCADE$'
                   from con where name = 'follow_ups_entity_fkey'), false),
         coalesce((select def from con where name = 'follow_ups_entity_fkey'), 'missing')

  union all
  select 13, 'Meeting: a meeting note of that person and owner; deletion clears only the reference',
         coalesce((select def ~ '^FOREIGN KEY \(meeting_note_id, meeting_person_id, meeting_note_kind, owner_id\) REFERENCES (public\.)?notes\(id, entity_id, kind, owner_id\) ON DELETE SET NULL \(meeting_note_id, meeting_person_id\)$'
                   from con where name = 'follow_ups_meeting_fkey'), false),
         coalesce((select def from con where name = 'follow_ups_meeting_fkey'), 'missing')

  union all
  select 14, 'Rules: title 1–200, description ≤ 10000, due date 2000–2099, completion consistent',
         coalesce((select bool_and(case name
                     when 'follow_ups_title_check' then def like '%btrim(title)%' and def like '%1%' and def like '%200%'
                     when 'follow_ups_description_check' then def like '%10000%'
                     when 'follow_ups_due_date_check' then def like '%2000-01-01%' and def like '%2099-12-31%'
                     when 'follow_ups_completion_check' then replace(def, ' ', '') like '%is_completed=(completed_atISNOTNULL)%'
                     when 'follow_ups_meeting_pair_check' then def like '%meeting_note_id IS NULL%' and def like '%meeting_person_id IS NULL%'
                     when 'follow_ups_meeting_note_kind_check' then def like '%meeting%'
                     else true end)
                   from con where contype = 'c'), false),
         (select count(*) || ' check constraints' from con where contype = 'c')

  union all
  select 15, 'Indexes: owner, entry, meeting; no unique index besides the primary key',
         (select count(*) from idx where name in ('follow_ups_owner_id_idx', 'follow_ups_entity_idx', 'follow_ups_meeting_note_id_idx')) = 3
         and not exists (select 1 from idx where indisunique and name <> 'follow_ups_pkey'),
         (select string_agg(name, ', ' order by name) from idx)

  union all
  select 16, 'Triggers: completion (before insert or update) and updated_at, both enabled',
         exists (select 1 from trg where name = 'follow_ups_manage_completion' and tgenabled = 'O'
                 and def ~ 'BEFORE INSERT OR UPDATE ON (public\.)?follow_ups FOR EACH ROW EXECUTE FUNCTION (public\.)?follow_ups_manage_completion\(\)')
         and exists (select 1 from trg where name = 'follow_ups_set_updated_at' and tgenabled = 'O'
                     and def ~ 'BEFORE UPDATE ON (public\.)?follow_ups FOR EACH ROW EXECUTE FUNCTION (public\.)?set_updated_at\(\)')
         and (select count(*) from trg) = 2,
         coalesce((select string_agg(name || case when tgenabled = 'O' then '' else ' (disabled)' end, ', ' order by name) from trg), 'none')

  union all
  select 17, 'Both functions exist, fixed search_path, SECURITY INVOKER',
         (select count(*) from fn) = 2
         and not exists (select 1 from fn
                         where prosecdef
                            or not coalesce(exists (select 1 from unnest(proconfig) c where c like 'search_path=%'), false)),
         (select count(*) || ' of 2 found' from fn)

  union all
  select 18, 'create_follow_ups: authenticated may execute; PUBLIC and anon may not',
         exists (select 1 from fn where proname = 'create_follow_ups'
                 and has_function_privilege('authenticated', oid, 'EXECUTE')
                 and not has_function_privilege('anon', oid, 'EXECUTE'))
         and exists (select 1 from fn_exec where proname = 'create_follow_ups' and grantee_name = 'authenticated')
         and not exists (select 1 from fn_exec where proname = 'create_follow_ups'
                         and grantee_name in ('PUBLIC', 'anon')),
         coalesce((select 'EXECUTE granted to: ' || string_agg(grantee_name, ', ' order by grantee_name)
                   from fn_exec where proname = 'create_follow_ups'), 'function missing')

  union all
  select 19, 'follow_ups_manage_completion: no EXECUTE for PUBLIC, anon or authenticated',
         exists (select 1 from fn where proname = 'follow_ups_manage_completion'
                 and not has_function_privilege('authenticated', oid, 'EXECUTE')
                 and not has_function_privilege('anon', oid, 'EXECUTE'))
         and not exists (select 1 from fn_exec where proname = 'follow_ups_manage_completion'
                         and grantee_name in ('PUBLIC', 'anon', 'authenticated')),
         coalesce((select 'EXECUTE granted to: ' || string_agg(grantee_name, ', ' order by grantee_name)
                   from fn_exec where proname = 'follow_ups_manage_completion'), 'function missing')

  union all
  select 20, 'No unexpected role may execute either function',
         (select count(*) from fn) = 2
         and not exists (
           select 1 from fn_exec e
           where e.grantee <> e.proowner
             and e.grantee_name not in (select name from fn_admin_roles)
             and not (e.proname = 'create_follow_ups' and e.grantee_name = 'authenticated')),
         coalesce((select 'unexpected: ' || string_agg(e.proname || ' -> ' || e.grantee_name, ', ' order by e.proname, e.grantee_name)
                   from fn_exec e
                   where e.grantee <> e.proowner
                     and e.grantee_name not in (select name from fn_admin_roles)
                     and not (e.proname = 'create_follow_ups' and e.grantee_name = 'authenticated')),
                  'allowed besides the owner: postgres, service_role, supabase_admin; authenticated for create_follow_ups')

  union all
  select 21, 'Original schema still present: 10 tables with RLS, notes meeting key',
         (select count(*) from pg_class c join original_tables o on o.t = c.relname
          where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relrowsecurity) = 10
         and exists (select 1 from pg_constraint where connamespace = 'public'::regnamespace
                     and conname = 'notes_id_entity_kind_owner_key'),
         'run 01_verify_schema.sql too (expects 19 PASS)'
)
select check_name, case when ok then 'PASS' else 'FAIL' end as status, details
from checks
order by sort;
