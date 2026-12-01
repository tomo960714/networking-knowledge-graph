-- READ-ONLY pre-check. Run in the Supabase SQL Editor BEFORE applying
-- 20261128120000_initial_schema.sql. It changes nothing.
--
-- The list below must contain every object the migration names explicitly;
-- tests/db/precheck.test.ts fails if it drifts from the migration file.
--
-- Not listed: primary-key and unique indexes whose names Postgres generates
-- itself (e.g. tasks_pkey). Postgres picks a free name for those
-- automatically, so they cannot cause a collision.

-- 1. PostgreSQL version: must be 15 or newer.
select current_setting('server_version_num')::int >= 150000 as postgres_15_or_newer,
       version() as postgres_version;

-- 2. Name collisions in schema public. Expected result: NO ROWS.
--    Any row would make the migration fail (safely: it would roll back entirely).
with planned (object_type, name) as (
  values
    -- tables (a table also creates a row type of the same name)
    ('table', 'entities'), ('table', 'tasks'), ('table', 'companies'), ('table', 'people'),
    ('table', 'notes'), ('table', 'relationship_types'), ('table', 'relationships'),
    ('table', 'tags'), ('table', 'entity_tags'), ('table', 'node_positions'),
    -- enum types
    ('type', 'entity_kind'), ('type', 'contact_status'), ('type', 'interest_level'),
    ('type', 'confidence_level'), ('type', 'note_kind'),
    -- explicitly named indexes
    ('index', 'entities_owner_id_idx'), ('index', 'tasks_owner_id_idx'),
    ('index', 'tasks_parent_id_idx'), ('index', 'companies_owner_id_idx'),
    ('index', 'people_owner_id_idx'), ('index', 'notes_owner_id_idx'),
    ('index', 'notes_entity_idx'), ('index', 'relationship_types_owner_name_key'),
    ('index', 'relationships_owner_id_idx'), ('index', 'relationships_source_id_idx'),
    ('index', 'relationships_target_id_idx'), ('index', 'relationships_type_id_idx'),
    ('index', 'relationships_source_note_id_idx'), ('index', 'tags_owner_name_key'),
    ('index', 'entity_tags_owner_id_idx'), ('index', 'entity_tags_tag_id_idx'),
    ('index', 'node_positions_owner_id_idx'),
    -- indexes created by explicitly named UNIQUE / PRIMARY KEY constraints
    ('index', 'entities_id_kind_owner_key'), ('index', 'tasks_id_owner_key'),
    ('index', 'notes_id_entity_kind_owner_key'), ('index', 'tags_id_owner_key'),
    ('index', 'entity_tags_pkey'),
    -- functions (flagged on any same-named function, regardless of arguments)
    ('function', 'set_updated_at'), ('function', 'create_entity_for_row'),
    ('function', 'delete_entity_for_row'), ('function', 'tasks_prevent_cycle'),
    ('function', 'notes_prevent_identity_change'), ('function', 'relationships_apply_type'),
    ('function', 'relationship_types_protect_in_use'),
    ('function', 'delete_task_keep_children'), ('function', 'delete_task_subtree')
)
select p.object_type, p.name,
       coalesce(c.relkind::text, t.typtype::text, 'function') as existing_kind
from planned p
left join pg_class c
  on p.object_type in ('table', 'index', 'type')
 and c.relnamespace = 'public'::regnamespace and c.relname = p.name
left join pg_type t
  on p.object_type in ('table', 'type')
 and t.typnamespace = 'public'::regnamespace and t.typname = p.name
where c.oid is not null
   or t.oid is not null
   or (p.object_type = 'function' and exists (
         select 1 from pg_proc f
         where f.pronamespace = 'public'::regnamespace and f.proname = p.name))
order by 1, 2;

-- 3. Supabase prerequisites: all three should be true.
select exists (select 1 from pg_roles where rolname = 'anon')          as has_anon_role,
       exists (select 1 from pg_roles where rolname = 'authenticated') as has_authenticated_role,
       to_regprocedure('auth.uid()') is not null                       as has_auth_uid;
