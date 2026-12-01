-- =============================================================================
-- Networking Knowledge Graph — initial schema
--
-- Creates only new objects in the public schema. Drops, truncates or alters
-- nothing that existed before. Runs in one transaction: it applies fully or
-- not at all.
--
-- Requires PostgreSQL 15+ (NULLS NOT DISTINCT, ON DELETE SET NULL (column)).
-- Supabase provides: schema auth, auth.users, auth.uid(), roles anon and
-- authenticated.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- Enumerations
-- -----------------------------------------------------------------------------

create type public.entity_kind as enum ('task', 'company', 'person');
create type public.contact_status as enum (
  'identified', 'recommended', 'contacted', 'connected', 'met'
);
create type public.interest_level as enum ('low', 'medium', 'high');
create type public.confidence_level as enum ('hypothesis', 'indicated', 'confirmed');
create type public.note_kind as enum ('note', 'meeting');

-- -----------------------------------------------------------------------------
-- Shared helper: maintain updated_at
-- -----------------------------------------------------------------------------

create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- entities: registry of every task, company and person.
-- Rows are created and deleted only by triggers on the detail tables.
-- Every reference to an entity uses (id, kind, owner_id), so the database
-- guarantees both the referenced kind and that the owner matches.
-- -----------------------------------------------------------------------------

create table public.entities (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references auth.users (id) on delete cascade,
  kind       public.entity_kind not null,
  created_at timestamptz not null default now(),
  constraint entities_id_kind_owner_key unique (id, kind, owner_id)
);

create index entities_owner_id_idx on public.entities (owner_id);

-- Inserts the matching entities row before a detail row is inserted.
-- SECURITY DEFINER because clients have no INSERT privilege on entities.
create function public.create_entity_for_row()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.owner_id is distinct from auth.uid() then
    raise exception 'owner_id must be the authenticated user'
      using errcode = '42501';
  end if;
  insert into public.entities (id, kind, owner_id)
  values (new.id, new.kind, new.owner_id);
  return new;
end;
$$;

-- Removes the entities row after a detail row is deleted; this cascades to
-- the entry's relationships, notes, tag links and node position.
create function public.delete_entity_for_row()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.entities where id = old.id;
  return old;
end;
$$;

-- -----------------------------------------------------------------------------
-- tasks: capabilities and their applications, single-parent hierarchy
-- -----------------------------------------------------------------------------

create table public.tasks (
  id              uuid primary key default gen_random_uuid(),
  kind            public.entity_kind not null default 'task'
                    constraint tasks_kind_check check (kind = 'task'),
  owner_id        uuid not null default auth.uid(),
  name            text not null
                    constraint tasks_name_check check (char_length(btrim(name)) between 1 and 200),
  description     text constraint tasks_description_check check (char_length(description) <= 10000),
  potential_value text constraint tasks_potential_value_check check (char_length(potential_value) <= 10000),
  parent_id       uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint tasks_entity_fkey foreign key (id, kind, owner_id)
    references public.entities (id, kind, owner_id) on delete cascade,
  constraint tasks_id_owner_key unique (id, owner_id),
  -- NO ACTION: a task with children cannot be deleted by a plain DELETE.
  -- Use delete_task_keep_children() or delete_task_subtree().
  constraint tasks_parent_fkey foreign key (parent_id, owner_id)
    references public.tasks (id, owner_id),
  constraint tasks_not_own_parent_check check (parent_id is null or parent_id <> id)
);

create index tasks_owner_id_idx on public.tasks (owner_id);
create index tasks_parent_id_idx on public.tasks (parent_id);

-- Rejects a parent that is the task itself or one of its descendants.
create function public.tasks_prevent_cycle()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.parent_id is null then
    return new;
  end if;

  if exists (
    with recursive ancestors (id) as (
      select new.parent_id
      union
      select t.parent_id
      from public.tasks t
      join ancestors a on t.id = a.id
      where t.parent_id is not null
    )
    select 1 from ancestors where id = new.id
  ) then
    raise exception 'Task hierarchy cycle: a task cannot be placed under itself or one of its subtasks'
      using errcode = '23514', constraint = 'tasks_no_cycle';
  end if;

  return new;
end;
$$;

create trigger tasks_create_entity before insert on public.tasks
  for each row execute function public.create_entity_for_row();
create trigger tasks_prevent_cycle before insert or update of parent_id on public.tasks
  for each row execute function public.tasks_prevent_cycle();
create trigger tasks_set_updated_at before update on public.tasks
  for each row execute function public.set_updated_at();
create trigger tasks_delete_entity after delete on public.tasks
  for each row execute function public.delete_entity_for_row();

-- -----------------------------------------------------------------------------
-- companies
-- -----------------------------------------------------------------------------

create table public.companies (
  id             uuid primary key default gen_random_uuid(),
  kind           public.entity_kind not null default 'company'
                   constraint companies_kind_check check (kind = 'company'),
  owner_id       uuid not null default auth.uid(),
  name           text not null
                   constraint companies_name_check check (char_length(btrim(name)) between 1 and 200),
  description    text constraint companies_description_check check (char_length(description) <= 10000),
  industry       text constraint companies_industry_check check (char_length(industry) <= 200),
  location       text constraint companies_location_check check (char_length(location) <= 200),
  website        text constraint companies_website_check
                   check (char_length(website) <= 2048 and website ~* '^https?://[^[:space:]]+$'),
  interest_level public.interest_level,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint companies_entity_fkey foreign key (id, kind, owner_id)
    references public.entities (id, kind, owner_id) on delete cascade
);

create index companies_owner_id_idx on public.companies (owner_id);

create trigger companies_create_entity before insert on public.companies
  for each row execute function public.create_entity_for_row();
create trigger companies_set_updated_at before update on public.companies
  for each row execute function public.set_updated_at();
create trigger companies_delete_entity after delete on public.companies
  for each row execute function public.delete_entity_for_row();

-- -----------------------------------------------------------------------------
-- people
-- -----------------------------------------------------------------------------

create table public.people (
  id                    uuid primary key default gen_random_uuid(),
  kind                  public.entity_kind not null default 'person'
                          constraint people_kind_check check (kind = 'person'),
  owner_id              uuid not null default auth.uid(),
  name                  text not null
                          constraint people_name_check check (char_length(btrim(name)) between 1 and 200),
  job_title             text constraint people_job_title_check check (char_length(job_title) <= 200),
  linkedin_url          text constraint people_linkedin_url_check
                          check (char_length(linkedin_url) <= 2048 and linkedin_url ~* '^https?://[^[:space:]]+$'),
  contact_status        public.contact_status not null default 'identified',
  is_career_inspiration boolean not null default false,
  is_networking_contact boolean not null default false,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint people_entity_fkey foreign key (id, kind, owner_id)
    references public.entities (id, kind, owner_id) on delete cascade
);

create index people_owner_id_idx on public.people (owner_id);

create trigger people_create_entity before insert on public.people
  for each row execute function public.create_entity_for_row();
create trigger people_set_updated_at before update on public.people
  for each row execute function public.set_updated_at();
create trigger people_delete_entity after delete on public.people
  for each row execute function public.delete_entity_for_row();

-- -----------------------------------------------------------------------------
-- notes: dated notes for any entity; structured meeting notes for people.
-- kind and the owning entity are immutable after creation.
-- -----------------------------------------------------------------------------

create table public.notes (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null default auth.uid(),
  entity_id       uuid not null,
  entity_kind     public.entity_kind not null,
  kind            public.note_kind not null default 'note',
  note_date       date not null default current_date,
  body            text constraint notes_body_check check (char_length(body) <= 20000),
  topics          text constraint notes_topics_check check (char_length(topics) <= 20000),
  recommendations text constraint notes_recommendations_check check (char_length(recommendations) <= 20000),
  takeaways       text constraint notes_takeaways_check check (char_length(takeaways) <= 20000),
  next_steps      text constraint notes_next_steps_check check (char_length(next_steps) <= 20000),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint notes_entity_fkey foreign key (entity_id, entity_kind, owner_id)
    references public.entities (id, kind, owner_id) on delete cascade,
  -- Target for relationships_source_note_fkey (note id + owning entry + kind + owner).
  constraint notes_id_entity_kind_owner_key unique (id, entity_id, kind, owner_id),
  constraint notes_meeting_only_for_people_check
    check (kind = 'note' or entity_kind = 'person'),
  constraint notes_meeting_fields_check
    check (kind = 'meeting'
           or (topics is null and recommendations is null
               and takeaways is null and next_steps is null))
);

create index notes_owner_id_idx on public.notes (owner_id);
create index notes_entity_idx on public.notes (entity_id, note_date desc);

create function public.notes_prevent_identity_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.kind is distinct from old.kind
     or new.entity_id is distinct from old.entity_id
     or new.entity_kind is distinct from old.entity_kind then
    raise exception 'A note''s type and owning entry cannot be changed'
      using errcode = '23514', constraint = 'notes_identity_immutable';
  end if;
  return new;
end;
$$;

create trigger notes_prevent_identity_change before update on public.notes
  for each row execute function public.notes_prevent_identity_change();
create trigger notes_set_updated_at before update on public.notes
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- relationship_types: built-in suggestions (owner_id null) and custom types
-- -----------------------------------------------------------------------------

create table public.relationship_types (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid default auth.uid() references auth.users (id) on delete cascade,
  key         text unique,
  name        text not null
                constraint relationship_types_name_check check (char_length(btrim(name)) between 1 and 100),
  is_directed boolean not null default true,
  source_kind public.entity_kind,
  target_kind public.entity_kind,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint relationship_types_key_builtin_check check (key is null or owner_id is null),
  constraint relationship_types_kinds_together_check
    check ((source_kind is null) = (target_kind is null)),
  constraint relationship_types_valid_pair_check
    check (source_kind is null
           or not (source_kind = target_kind and source_kind <> 'person'))
);

create unique index relationship_types_owner_name_key
  on public.relationship_types (owner_id, lower(btrim(name))) nulls not distinct;

-- -----------------------------------------------------------------------------
-- relationships: Task–Company, Task–Person, Person–Company, Person–Person
-- (either direction). Multiple relationships per pair are allowed.
-- -----------------------------------------------------------------------------

create table public.relationships (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null default auth.uid(),
  source_id        uuid not null,
  source_kind      public.entity_kind not null,
  target_id        uuid not null,
  target_kind      public.entity_kind not null,
  type_id          uuid references public.relationship_types (id) on delete restrict,
  custom_label     text constraint relationships_custom_label_check
                     check (char_length(btrim(custom_label)) between 1 and 100),
  is_directed      boolean not null default true,
  description      text constraint relationships_description_check check (char_length(description) <= 10000),
  confidence       public.confidence_level not null default 'hypothesis',
  source_note_id   uuid,
  -- Constant column so the composite foreign key below accepts only meeting notes.
  source_note_kind public.note_kind not null default 'meeting'
                     constraint relationships_source_note_kind_check check (source_note_kind = 'meeting'),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint relationships_source_fkey foreign key (source_id, source_kind, owner_id)
    references public.entities (id, kind, owner_id) on delete cascade,
  constraint relationships_target_fkey foreign key (target_id, target_kind, owner_id)
    references public.entities (id, kind, owner_id) on delete cascade,
  -- The originating note must be a meeting note OF THE SOURCE ENTRY (e.g. the
  -- person who made the recommendation or introduction), owned by the same user.
  -- Not checked while source_note_id is null. Deleting the note clears only
  -- source_note_id; the relationship stays.
  constraint relationships_source_note_fkey
    foreign key (source_note_id, source_id, source_note_kind, owner_id)
    references public.notes (id, entity_id, kind, owner_id) on delete set null (source_note_id),
  constraint relationships_not_self_check check (source_id <> target_id),
  constraint relationships_valid_pair_check
    check (not (source_kind = target_kind and source_kind <> 'person')),
  constraint relationships_type_or_label_check
    check (type_id is not null or custom_label is not null)
);

create index relationships_owner_id_idx on public.relationships (owner_id);
create index relationships_source_id_idx on public.relationships (source_id);
create index relationships_target_id_idx on public.relationships (target_id);
create index relationships_type_id_idx on public.relationships (type_id);
create index relationships_source_note_id_idx on public.relationships (source_note_id);

-- Validates the relationship type (visible to this owner, matching kinds)
-- and copies its direction onto the relationship.
create function public.relationships_apply_type()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  t public.relationship_types%rowtype;
begin
  if new.type_id is null then
    return new;
  end if;

  select * into t from public.relationship_types where id = new.type_id;
  if not found or (t.owner_id is not null and t.owner_id <> new.owner_id) then
    raise exception 'Unknown relationship type'
      using errcode = '23503', constraint = 'relationships_type_id_fkey';
  end if;

  if t.source_kind is not null and not (
       (new.source_kind = t.source_kind and new.target_kind = t.target_kind)
       or (not t.is_directed
           and new.source_kind = t.target_kind and new.target_kind = t.source_kind)
     ) then
    raise exception 'Relationship type "%" does not apply to % → %',
      t.name, new.source_kind, new.target_kind
      using errcode = '23514', constraint = 'relationships_type_kinds';
  end if;

  new.is_directed := t.is_directed;
  return new;
end;
$$;

create trigger relationships_apply_type
  before insert or update of type_id, source_kind, target_kind, is_directed
  on public.relationships
  for each row execute function public.relationships_apply_type();
create trigger relationships_set_updated_at before update on public.relationships
  for each row execute function public.set_updated_at();

-- A custom type's kinds and direction cannot change while relationships use it.
create function public.relationship_types_protect_in_use()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.source_kind is distinct from old.source_kind
      or new.target_kind is distinct from old.target_kind
      or new.is_directed is distinct from old.is_directed)
     and exists (select 1 from public.relationships where type_id = old.id) then
    raise exception 'This relationship type is in use; its entry kinds and direction cannot change'
      using errcode = '23514', constraint = 'relationship_types_in_use';
  end if;
  return new;
end;
$$;

create trigger relationship_types_protect_in_use before update on public.relationship_types
  for each row execute function public.relationship_types_protect_in_use();
create trigger relationship_types_set_updated_at before update on public.relationship_types
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- tags (companies and people only)
-- -----------------------------------------------------------------------------

create table public.tags (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name       text not null
               constraint tags_name_check check (char_length(btrim(name)) between 1 and 50),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tags_id_owner_key unique (id, owner_id)
);

create unique index tags_owner_name_key on public.tags (owner_id, lower(btrim(name)));

create trigger tags_set_updated_at before update on public.tags
  for each row execute function public.set_updated_at();

create table public.entity_tags (
  owner_id    uuid not null default auth.uid(),
  entity_id   uuid not null,
  entity_kind public.entity_kind not null
                constraint entity_tags_kind_check check (entity_kind in ('company', 'person')),
  tag_id      uuid not null,
  created_at  timestamptz not null default now(),
  constraint entity_tags_pkey primary key (entity_id, tag_id),
  constraint entity_tags_entity_fkey foreign key (entity_id, entity_kind, owner_id)
    references public.entities (id, kind, owner_id) on delete cascade,
  constraint entity_tags_tag_fkey foreign key (tag_id, owner_id)
    references public.tags (id, owner_id) on delete cascade
);

create index entity_tags_owner_id_idx on public.entity_tags (owner_id);
create index entity_tags_tag_id_idx on public.entity_tags (tag_id);

-- -----------------------------------------------------------------------------
-- node_positions: graph presentation state, one global layout
-- -----------------------------------------------------------------------------

create table public.node_positions (
  entity_id   uuid primary key,
  entity_kind public.entity_kind not null,
  owner_id    uuid not null default auth.uid(),
  -- Range checks also reject NaN and ±Infinity.
  x           double precision not null
                constraint node_positions_x_check check (x > -1e9 and x < 1e9),
  y           double precision not null
                constraint node_positions_y_check check (y > -1e9 and y < 1e9),
  updated_at  timestamptz not null default now(),
  constraint node_positions_entity_fkey foreign key (entity_id, entity_kind, owner_id)
    references public.entities (id, kind, owner_id) on delete cascade
);

create index node_positions_owner_id_idx on public.node_positions (owner_id);

create trigger node_positions_set_updated_at before update on public.node_positions
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- Task deletion (SECURITY INVOKER: Row Level Security applies)
-- -----------------------------------------------------------------------------

-- Moves the task's immediate children to its parent (or to top level),
-- then deletes the task with its relationships, notes and position.
create function public.delete_task_keep_children(p_task_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_parent_id uuid;
begin
  select parent_id into v_parent_id
  from public.tasks where id = p_task_id
  for update;

  if not found then
    raise exception 'Task not found' using errcode = 'P0002';
  end if;

  update public.tasks set parent_id = v_parent_id where parent_id = p_task_id;
  delete from public.tasks where id = p_task_id;
end;
$$;

-- Deletes the task and all its descendants with their relationships,
-- notes and positions. Returns the number of deleted tasks.
create function public.delete_task_subtree(p_task_id uuid)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_count integer;
begin
  with recursive subtree (id) as (
    select id from public.tasks where id = p_task_id
    union
    select t.id from public.tasks t join subtree s on t.parent_id = s.id
  )
  delete from public.tasks where id in (select id from subtree);

  get diagnostics v_count = row_count;
  if v_count = 0 then
    raise exception 'Task not found' using errcode = 'P0002';
  end if;
  return v_count;
end;
$$;

-- -----------------------------------------------------------------------------
-- Built-in relationship types
-- -----------------------------------------------------------------------------

insert into public.relationship_types (owner_id, key, name, is_directed, source_kind, target_kind) values
  (null, 'potential_application', 'Potential application', true,  'task',   'company'),
  (null, 'has_expertise_in',      'Has expertise in',      true,  'person', 'task'),
  (null, 'works_at',              'Works at',              true,  'person', 'company'),
  (null, 'recommended',           'Recommended',           true,  'person', 'person'),
  (null, 'introduced_me_to',      'Introduced me to',      true,  'person', 'person'),
  (null, 'knows',                 'Knows',                 false, 'person', 'person'),
  (null, 'worked_with',           'Worked with',           false, 'person', 'person');

-- -----------------------------------------------------------------------------
-- Row Level Security: every row belongs to its authenticated owner.
-- No policies exist for anon, so anonymous requests see and change nothing.
-- -----------------------------------------------------------------------------

alter table public.entities           enable row level security;
alter table public.tasks              enable row level security;
alter table public.companies          enable row level security;
alter table public.people             enable row level security;
alter table public.notes              enable row level security;
alter table public.relationship_types enable row level security;
alter table public.relationships      enable row level security;
alter table public.tags               enable row level security;
alter table public.entity_tags        enable row level security;
alter table public.node_positions     enable row level security;

create policy entities_owner_select on public.entities
  for select to authenticated
  using (owner_id = (select auth.uid()));

create policy tasks_owner_all on public.tasks
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy companies_owner_all on public.companies
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy people_owner_all on public.people
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy notes_owner_all on public.notes
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy relationships_owner_all on public.relationships
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy tags_owner_all on public.tags
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy entity_tags_owner_all on public.entity_tags
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy node_positions_owner_all on public.node_positions
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- Built-in types are readable by any signed-in user; only own types are writable.
create policy relationship_types_select on public.relationship_types
  for select to authenticated
  using (owner_id is null or owner_id = (select auth.uid()));

create policy relationship_types_owner_insert on public.relationship_types
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy relationship_types_owner_update on public.relationship_types
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy relationship_types_owner_delete on public.relationship_types
  for delete to authenticated
  using (owner_id = (select auth.uid()));

-- -----------------------------------------------------------------------------
-- Privileges (defense in depth on top of RLS).
-- Supabase grants ALL on new public tables to anon and authenticated by
-- default; that includes TRUNCATE, which bypasses RLS. Reset to the minimum.
-- -----------------------------------------------------------------------------

revoke all on table
  public.entities, public.tasks, public.companies, public.people, public.notes,
  public.relationship_types, public.relationships, public.tags,
  public.entity_tags, public.node_positions
from anon, authenticated;

grant select on table public.entities to authenticated;

grant select, insert, update, delete on table
  public.tasks, public.companies, public.people, public.notes,
  public.relationship_types, public.relationships, public.tags,
  public.entity_tags, public.node_positions
to authenticated;

revoke execute on function
  public.set_updated_at(),
  public.create_entity_for_row(),
  public.delete_entity_for_row(),
  public.tasks_prevent_cycle(),
  public.notes_prevent_identity_change(),
  public.relationships_apply_type(),
  public.relationship_types_protect_in_use(),
  public.delete_task_keep_children(uuid),
  public.delete_task_subtree(uuid)
from public, anon, authenticated;

grant execute on function
  public.delete_task_keep_children(uuid),
  public.delete_task_subtree(uuid)
to authenticated;

commit;
