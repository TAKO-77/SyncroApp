-- Workspaces shared between accounts: tasks, subtasks, notes and note images.
-- Shared content has its own tables instead of wider policies on `tasks`, `workspaces` and
-- `workspace_notes`: installed versions read those without filtering by account, so they would
-- take another account's rows as their own. Versions that don't know these tables never see them.

-- 'pending': being created from a private workspace, whose images are still being copied.
-- 'closed': no longer shared; only its images are left for the owner to remove.
create table public.shared_workspaces (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  status text not null default 'pending' check (status in ('pending', 'active', 'closed')),
  -- The owner's private workspace this one is created from.
  source_id text check (source_id is null or char_length(source_id) <= 100),
  updated_at timestamptz not null default clock_timestamp()
);
create index shared_workspaces_owner on public.shared_workspaces (owner_id);
create unique index shared_workspaces_pending_source on public.shared_workspaces (owner_id, source_id) where status = 'pending';

-- The owner is a member too.
create table public.shared_members (
  workspace_id uuid not null references public.shared_workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  joined_at timestamptz not null default clock_timestamp(),
  primary key (workspace_id, user_id)
);
create index shared_members_user on public.shared_members (user_id);

-- One code per workspace. Only its hash is kept, so the code is shown once.
create table public.shared_invites (
  workspace_id uuid primary key references public.shared_workspaces (id) on delete cascade,
  code_hash bytea not null unique,
  expires_at timestamptz not null
);

-- Same checks as `tasks`. `position` is fractional so that moving one task changes only its row.
create table public.shared_tasks (
  workspace_id uuid not null references public.shared_workspaces (id) on delete cascade,
  id text not null check (char_length(id) between 1 and 100),
  title text not null check (char_length(title) between 1 and 120),
  due date check (due between '0001-01-01' and '9999-12-31'),
  due_time text check (due_time is null or due_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  priority text not null default 'media' check (priority in ('urgente', 'alta', 'media', 'baixa')),
  done boolean not null default false,
  done_at date check (done_at between '0001-01-01' and '9999-12-31'),
  effort text check (effort is null or effort in ('rel', 'lig', 'cui', 'exi', 'pro')),
  parent_id text check (parent_id is null or (parent_id <> id and char_length(parent_id) <= 100)),
  notes text not null default '' check (char_length(notes) <= 10000),
  position double precision not null default 0 check (position > '-Infinity' and position < 'Infinity'),
  -- Members notified of the time limit; null means all of them, including those who join later.
  notify uuid[] check (notify is null or (array_ndims(notify) = 1 and cardinality(notify) between 1 and 8)),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  deleted boolean not null default false,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (workspace_id, id)
);
create index shared_tasks_changes on public.shared_tasks (workspace_id, updated_at);

create table public.shared_notes (
  workspace_id uuid not null references public.shared_workspaces (id) on delete cascade,
  id text not null check (char_length(id) between 1 and 100),
  text text not null default '' check (char_length(text) <= 5000),
  position double precision not null default 0 check (position > '-Infinity' and position < 'Infinity'),
  deleted boolean not null default false,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (workspace_id, id)
);
create index shared_notes_changes on public.shared_notes (workspace_id, updated_at);

create trigger shared_workspaces_touch before insert or update on public.shared_workspaces for each row execute function public.touch_updated_at();
create trigger shared_tasks_touch before insert or update on public.shared_tasks for each row execute function public.touch_updated_at();
create trigger shared_notes_touch before insert or update on public.shared_notes for each row execute function public.touch_updated_at();

-- Access ---------------------------------------------------------------------------------------

-- The caller's workspaces. It runs as its owner because a policy on `shared_members` that read
-- `shared_members` would call itself.
create function public.my_shared_workspaces(p_active_only boolean default true)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.workspace_id
  from public.shared_members m
  join public.shared_workspaces w on w.id = m.workspace_id
  where m.user_id = auth.uid() and (w.status = 'active' or not p_active_only);
$$;

alter table public.shared_workspaces enable row level security;
alter table public.shared_members enable row level security;
alter table public.shared_invites enable row level security;
alter table public.shared_tasks enable row level security;
alter table public.shared_notes enable row level security;

create policy shared_workspaces_read on public.shared_workspaces for select to authenticated
  using (id in (select public.my_shared_workspaces(false)));
create policy shared_invites_owner_read on public.shared_invites for select to authenticated
  using (exists (select 1 from public.shared_workspaces w where w.id = workspace_id and w.owner_id = (select auth.uid())));

create policy shared_tasks_read on public.shared_tasks for select to authenticated
  using (workspace_id in (select public.my_shared_workspaces()));
create policy shared_tasks_add on public.shared_tasks for insert to authenticated
  with check (workspace_id in (select public.my_shared_workspaces()));
create policy shared_tasks_edit on public.shared_tasks for update to authenticated
  using (workspace_id in (select public.my_shared_workspaces())) with check (workspace_id in (select public.my_shared_workspaces()));

create policy shared_notes_read on public.shared_notes for select to authenticated
  using (workspace_id in (select public.my_shared_workspaces()));
create policy shared_notes_add on public.shared_notes for insert to authenticated
  with check (workspace_id in (select public.my_shared_workspaces()));
create policy shared_notes_edit on public.shared_notes for update to authenticated
  using (workspace_id in (select public.my_shared_workspaces())) with check (workspace_id in (select public.my_shared_workspaces()));

-- Column grants keep keys, author and time out of reach. Rows are removed with `deleted`, and
-- workspaces, members and invites change only through the functions below.
revoke all on public.shared_workspaces, public.shared_members, public.shared_invites, public.shared_tasks, public.shared_notes from public, anon, authenticated;
grant select on public.shared_workspaces, public.shared_tasks, public.shared_notes to authenticated;
grant select (workspace_id, expires_at) on public.shared_invites to authenticated;
grant insert (workspace_id, id, title, due, due_time, priority, done, done_at, effort, parent_id, notes, position, notify, deleted) on public.shared_tasks to authenticated;
grant update (title, due, due_time, priority, done, done_at, effort, parent_id, notes, position, notify, deleted) on public.shared_tasks to authenticated;
grant insert (workspace_id, id, text, position, deleted) on public.shared_notes to authenticated;
grant update (text, position, deleted) on public.shared_notes to authenticated;
grant select, insert, update, delete on public.shared_workspaces, public.shared_members, public.shared_invites, public.shared_tasks, public.shared_notes to service_role;

-- Row limits for each workspace. Only rows in use count: deleted ones are kept 30 days, so that the
-- deletion reaches every device, and then removed. Restoring a deleted row counts as adding one.
create function public.enforce_shared_row_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  live_max integer := tg_argv[0]::integer;
  found boolean := false;
  n integer;
begin
  if new.deleted then
    return new;
  end if;
  if tg_op = 'INSERT' then
    execute format('select exists (select 1 from %I.%I where workspace_id = $1 and id = $2)', tg_table_schema, tg_table_name)
      into found using new.workspace_id, new.id;
  end if;
  if not found then
    execute format('select count(*) from (select 1 from %I.%I where workspace_id = $1 and not deleted limit $2) s', tg_table_schema, tg_table_name)
      into n using new.workspace_id, live_max;
    if n >= live_max then
      raise exception 'row limit reached for %', tg_table_name using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
create trigger row_limit before insert on public.shared_tasks for each row execute function public.enforce_shared_row_limit('2000');
create trigger row_limit before insert on public.shared_notes for each row execute function public.enforce_shared_row_limit('500');
create trigger row_limit_restore before update on public.shared_tasks for each row when (old.deleted and not new.deleted) execute function public.enforce_shared_row_limit('2000');
create trigger row_limit_restore before update on public.shared_notes for each row when (old.deleted and not new.deleted) execute function public.enforce_shared_row_limit('500');

-- The app downloads a workspace again when its last sync is older than this.
select cron.schedule('purge-shared-deleted', '30 3 * * *', $$
  delete from public.shared_tasks where deleted and updated_at < now() - interval '30 days';
  delete from public.shared_notes where deleted and updated_at < now() - interval '30 days';
$$);

-- A row added while the owner stops sharing would land in the closed workspace and be lost. This
-- waits for that transaction and then refuses the row. It runs as its owner to lock the workspace.
create function public.refuse_closed_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select status from public.shared_workspaces where id = new.workspace_id for share) = 'closed' then
    raise exception 'workspace_closed' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger refuse_closed before insert on public.shared_tasks for each row execute function public.refuse_closed_workspace();
create trigger refuse_closed before insert on public.shared_notes for each row execute function public.refuse_closed_workspace();

-- Management -----------------------------------------------------------------------------------
-- Errors the app translates are raised with a fixed word as the message.

-- Locks a workspace the caller owns, so two changes to its members or invite can't overlap.
create function public.lock_owned_workspace(p_workspace uuid)
returns public.shared_workspaces
language plpgsql
security definer
set search_path = ''
as $$
declare
  w public.shared_workspaces;
begin
  select * into w from public.shared_workspaces where id = p_workspace and owner_id = auth.uid() for update;
  if not found then
    raise exception 'not_owner' using errcode = '42501';
  end if;
  return w;
end;
$$;

-- First step of sharing: an empty workspace, so its images can be copied before anything moves.
-- Calling it again for the same private workspace continues an attempt that stopped halfway.
create function public.begin_share(p_source text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  source_name text;
  result uuid;
begin
  if me is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  -- One at a time per account, so the limit below holds.
  perform pg_advisory_xact_lock(hashtextextended('syncro-share:' || me::text, 0));
  select name into source_name from public.workspaces where user_id = me and id = p_source and id <> 'geral' and not deleted;
  if not found then
    raise exception 'workspace_missing' using errcode = 'P0001';
  end if;
  select id into result from public.shared_workspaces where owner_id = me and source_id = p_source and status = 'pending';
  if found then
    return result;
  end if;
  if (select count(*) from public.shared_workspaces where owner_id = me) >= 20 then
    raise exception 'too_many_workspaces' using errcode = 'P0001';
  end if;
  insert into public.shared_workspaces (owner_id, name, source_id) values (me, source_name, p_source) returning id into result;
  insert into public.shared_members (workspace_id, user_id) values (result, me);
  return result;
end;
$$;

-- Second step: moves the content in one transaction. The private rows become soft deletes.
create function public.finish_share(p_workspace uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  w public.shared_workspaces := public.lock_owned_workspace(p_workspace);
begin
  if w.status = 'active' then
    return;
  end if;
  if w.status <> 'pending' then
    raise exception 'workspace_missing' using errcode = 'P0001';
  end if;
  perform 1 from public.workspaces where user_id = me and id = w.source_id and not deleted for update;
  if not found then
    raise exception 'workspace_missing' using errcode = 'P0001';
  end if;

  with moved as (
    update public.tasks set deleted = true where user_id = me and workspace_id = w.source_id and not deleted
    returning id, title, due, due_time, priority, done, done_at, effort, parent_id, notes, position
  )
  insert into public.shared_tasks (workspace_id, id, title, due, due_time, priority, done, done_at, effort, parent_id, notes, position, created_by)
  select w.id, id, title, due, due_time, priority, done, done_at, effort, parent_id, notes, position, me from moved;

  with moved as (
    update public.workspace_notes set deleted = true where user_id = me and workspace_id = w.source_id and not deleted
    returning id, text, position
  )
  insert into public.shared_notes (workspace_id, id, text, position)
  select w.id, id, text, position from moved;

  update public.shared_workspaces set status = 'active', source_id = null,
    name = (select name from public.workspaces where user_id = me and id = w.source_id)
  where id = w.id;
  update public.workspaces set deleted = true where user_id = me and id = w.source_id;
end;
$$;

-- Gives the content back to the owner as a new private workspace and returns its id. The workspace
-- stays 'closed', visible only to the owner, until its images are removed (discard_shared_workspace).
create function public.unshare_workspace(p_workspace uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  w public.shared_workspaces := public.lock_owned_workspace(p_workspace);
  result text := 'w' || replace(gen_random_uuid()::text, '-', '');
  last_position integer;
  taken text;
  fresh text;
  missing integer;
begin
  if w.status <> 'active' then
    raise exception 'workspace_missing' using errcode = 'P0001';
  end if;
  -- First, so no member adds anything while the content moves.
  update public.shared_workspaces set status = 'closed' where id = w.id;
  delete from public.shared_invites where workspace_id = w.id;
  delete from public.shared_members where workspace_id = w.id and user_id <> me;

  select coalesce(max(position), 0) into last_position from public.workspaces where user_id = me and not deleted;
  insert into public.workspaces (user_id, id, name, position) values (me, result, w.name, last_position + 1);

  -- The soft-deleted originals still hold their ids and are reused. A private row in use (restored by
  -- an old device or a backup) is never replaced: the shared row gets a new id instead.
  for taken in
    select s.id from public.shared_tasks s join public.tasks t on t.user_id = me and t.id = s.id and not t.deleted
    where s.workspace_id = w.id and not s.deleted
  loop
    fresh := 't' || replace(gen_random_uuid()::text, '-', '');
    update public.shared_tasks set id = fresh where workspace_id = w.id and id = taken;
    update public.shared_tasks set parent_id = fresh where workspace_id = w.id and parent_id = taken;
  end loop;
  for taken in
    select s.id from public.shared_notes s join public.workspace_notes n on n.user_id = me and n.id = s.id and not n.deleted
    where s.workspace_id = w.id and not s.deleted
  loop
    update public.shared_notes set id = 'n' || replace(gen_random_uuid()::text, '-', '') where workspace_id = w.id and id = taken;
  end loop;

  -- Each move deletes and copies in one statement, so an edit being saved is either copied or refused.
  begin
    select coalesce(max(position), 0) into last_position from public.tasks where user_id = me and not deleted;
    with s as (
      delete from public.shared_tasks where workspace_id = w.id returning *
    ), copied as (
      insert into public.tasks as t (user_id, id, title, due, due_time, priority, done, done_at, effort, workspace_id, parent_id, notes, position)
      select me, s.id, s.title, s.due, s.due_time, s.priority, s.done, s.done_at, s.effort, result, s.parent_id, s.notes,
        last_position + row_number() over (order by s.position, s.id)
      from s where not s.deleted
      on conflict (user_id, id) do update set title = excluded.title, due = excluded.due, due_time = excluded.due_time,
        priority = excluded.priority, done = excluded.done, done_at = excluded.done_at, effort = excluded.effort,
        workspace_id = excluded.workspace_id, parent_id = excluded.parent_id, notes = excluded.notes,
        position = excluded.position, deleted = false
      where t.deleted
      returning 1
    )
    select (select count(*) from s where not s.deleted) - (select count(*) from copied) into missing;
    if missing <> 0 then
      raise exception 'try_again' using errcode = 'P0001';
    end if;

    with s as (
      delete from public.shared_notes where workspace_id = w.id returning *
    ), copied as (
      insert into public.workspace_notes as n (user_id, id, workspace_id, text, position)
      select me, s.id, result, s.text, row_number() over (order by s.position, s.id)
      from s where not s.deleted
      on conflict (user_id, id) do update set workspace_id = excluded.workspace_id, text = excluded.text,
        position = excluded.position, deleted = false
      where n.deleted
      returning 1
    )
    select (select count(*) from s where not s.deleted) - (select count(*) from copied) into missing;
    if missing <> 0 then
      raise exception 'try_again' using errcode = 'P0001';
    end if;
  exception when check_violation then
    -- The owner's private row limits: nothing changes, and the workspace stays shared.
    raise exception 'private_limit' using errcode = 'P0001';
  end;
  return result;
end;
$$;

-- Removes what is left of a workspace that never finished being shared or is no longer shared.
create function public.discard_shared_workspace(p_workspace uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  w public.shared_workspaces := public.lock_owned_workspace(p_workspace);
begin
  if w.status = 'active' then
    raise exception 'workspace_active' using errcode = 'P0001';
  end if;
  -- Without the workspace nobody could reach its images to remove them.
  if exists (select 1 from storage.objects where bucket_id = 'shared-note-images' and (storage.foldername(name))[1] = w.id::text) then
    raise exception 'images_left' using errcode = 'P0001';
  end if;
  delete from public.shared_workspaces where id = w.id;
end;
$$;

create function public.rename_shared_workspace(p_workspace uuid, p_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.lock_owned_workspace(p_workspace);
  update public.shared_workspaces set name = btrim(p_name) where id = p_workspace;
end;
$$;

-- Codes are typed by hand: case, spaces and dashes don't matter.
create function public.invite_hash(p_code text)
returns bytea
language sql
immutable
set search_path = ''
as $$
  select sha256(convert_to(regexp_replace(upper(coalesce(p_code, '')), '[^0-9A-Z]', '', 'g'), 'UTF8'));
$$;

-- Creates a code valid for 7 days, replacing the previous one.
create function public.create_invite(p_workspace uuid)
returns table (code text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  w public.shared_workspaces := public.lock_owned_workspace(p_workspace);
  -- 32 symbols, without I, O, 0 and 1.
  alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  -- Random except for the version and variant bits in bytes 6 and 8, which are not used.
  random_bytes bytea := uuid_send(gen_random_uuid());
  new_code text := '';
  until timestamptz := now() + interval '7 days';
  i integer;
begin
  if w.status <> 'active' then
    raise exception 'workspace_missing' using errcode = 'P0001';
  end if;
  foreach i in array array[0, 1, 2, 3, 4, 5, 9, 10, 11, 12] loop
    new_code := new_code || substr(alphabet, (get_byte(random_bytes, i) & 31) + 1, 1);
  end loop;
  insert into public.shared_invites as s (workspace_id, code_hash, expires_at) values (w.id, public.invite_hash(new_code), until)
  on conflict (workspace_id) do update set code_hash = excluded.code_hash, expires_at = excluded.expires_at;
  return query select new_code, until;
end;
$$;

create function public.revoke_invite(p_workspace uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.lock_owned_workspace(p_workspace);
  delete from public.shared_invites where workspace_id = p_workspace;
end;
$$;

-- What someone with a code sees before joining. No row when the code is wrong or has expired.
create function public.preview_invite(p_code text)
returns table (workspace_name text, owner_name text, already_member boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select w.name, coalesce(p.name, ''),
    exists (select 1 from public.shared_members m where m.workspace_id = w.id and m.user_id = auth.uid())
  from public.shared_invites i
  join public.shared_workspaces w on w.id = i.workspace_id and w.status = 'active'
  left join public.profiles p on p.user_id = w.owner_id
  where auth.uid() is not null and i.code_hash = public.invite_hash(p_code) and i.expires_at > now();
$$;

create function public.join_workspace(p_code text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  target uuid;
begin
  if me is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('syncro-share:' || me::text, 0));
  select workspace_id into target from public.shared_invites where code_hash = public.invite_hash(p_code);
  -- Locks the workspace first, then reads the code again: it may have been revoked meanwhile.
  perform 1 from public.shared_workspaces where id = target and status = 'active' for update;
  if not found or not exists (
    select 1 from public.shared_invites where workspace_id = target and code_hash = public.invite_hash(p_code) and expires_at > now()
  ) then
    raise exception 'invite_invalid' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.shared_members where workspace_id = target and user_id = me) then
    return target;
  end if;
  if (select count(*) from public.shared_members where workspace_id = target) >= 8 then
    raise exception 'workspace_full' using errcode = 'P0001';
  end if;
  if (select count(*) from public.shared_members where user_id = me) >= 50 then
    raise exception 'too_many_workspaces' using errcode = 'P0001';
  end if;
  insert into public.shared_members (workspace_id, user_id) values (target, me);
  return target;
end;
$$;

create function public.leave_workspace(p_workspace uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.shared_workspaces where id = p_workspace and owner_id = auth.uid()) then
    raise exception 'owner_cannot_leave' using errcode = 'P0001';
  end if;
  delete from public.shared_members where workspace_id = p_workspace and user_id = auth.uid();
end;
$$;

-- Also cancels the code, or the person removed could join again with it.
create function public.remove_member(p_workspace uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.lock_owned_workspace(p_workspace);
  if p_user = auth.uid() then
    raise exception 'owner_cannot_leave' using errcode = 'P0001';
  end if;
  delete from public.shared_invites where workspace_id = p_workspace;
  delete from public.shared_members where workspace_id = p_workspace and user_id = p_user;
end;
$$;

-- Members of every active workspace of the caller. Only the name leaves the profile.
create function public.list_shared_members()
returns table (workspace_id uuid, user_id uuid, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select m.workspace_id, m.user_id, coalesce(p.name, '')
  from public.shared_members m
  left join public.profiles p on p.user_id = m.user_id
  where m.workspace_id in (select public.my_shared_workspaces())
  order by m.workspace_id, m.joined_at, m.user_id;
$$;

-- Note images ----------------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('shared-note-images', 'shared-note-images', false, 2097152, array['image/jpeg'])
on conflict (id) do nothing;

-- Files are under '<workspace id>/'. Pending and closed workspaces count: their images are being copied or removed.
create policy shared_note_images_read on storage.objects for select to authenticated
  using (bucket_id = 'shared-note-images' and (storage.foldername(name))[1] in (select w::text from public.my_shared_workspaces(false) w));
create policy shared_note_images_add on storage.objects for insert to authenticated
  with check (bucket_id = 'shared-note-images' and (storage.foldername(name))[1] in (select w::text from public.my_shared_workspaces(false) w));
create policy shared_note_images_remove on storage.objects for delete to authenticated
  using (bucket_id = 'shared-note-images' and (storage.foldername(name))[1] in (select w::text from public.my_shared_workspaces(false) w));

-- Live updates ---------------------------------------------------------------------------------
-- The message only says that something changed; the app then reads the rows under the policies above.
-- Realtime checks access when a channel is joined, so someone removed meanwhile never gets content.

create policy shared_workspaces_listen on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and (
      (select realtime.topic()) = 'user:' || (select auth.uid())::text
      or (select realtime.topic()) in (select 'workspace:' || w::text from public.my_shared_workspaces() w)
    )
  );

create function public.announce_shared_content()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target uuid;
begin
  for target in select distinct workspace_id from changed loop
    perform realtime.send('{}'::jsonb, 'changed', 'workspace:' || target::text, true);
  end loop;
  return null;
end;
$$;
create trigger announce_insert after insert on public.shared_tasks referencing new table as changed for each statement execute function public.announce_shared_content();
create trigger announce_update after update on public.shared_tasks referencing new table as changed for each statement execute function public.announce_shared_content();
create trigger announce_insert after insert on public.shared_notes referencing new table as changed for each statement execute function public.announce_shared_content();
create trigger announce_update after update on public.shared_notes referencing new table as changed for each statement execute function public.announce_shared_content();

-- Joining and leaving reach the person's own channel too: they may not be listening to the workspace.
create function public.announce_shared_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  m public.shared_members := case when tg_op = 'DELETE' then old else new end;
begin
  perform realtime.send('{}'::jsonb, 'changed', 'user:' || m.user_id::text, true);
  perform realtime.send('{}'::jsonb, 'changed', 'workspace:' || m.workspace_id::text, true);
  return null;
end;
$$;
create trigger announce_member after insert or delete on public.shared_members for each row execute function public.announce_shared_member();

create function public.announce_shared_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform realtime.send('{}'::jsonb, 'changed', 'workspace:' || new.id::text, true);
  -- The owner's other devices don't listen to a workspace until it is active.
  perform realtime.send('{}'::jsonb, 'changed', 'user:' || new.owner_id::text, true);
  return null;
end;
$$;
create trigger announce_workspace after update on public.shared_workspaces for each row execute function public.announce_shared_workspace();

-- Who can call what ----------------------------------------------------------------------------

revoke all on function
  public.my_shared_workspaces(boolean), public.lock_owned_workspace(uuid), public.begin_share(text), public.finish_share(uuid),
  public.unshare_workspace(uuid), public.discard_shared_workspace(uuid), public.rename_shared_workspace(uuid, text),
  public.invite_hash(text), public.create_invite(uuid), public.revoke_invite(uuid), public.preview_invite(text),
  public.join_workspace(text), public.leave_workspace(uuid), public.remove_member(uuid, uuid), public.list_shared_members(),
  public.enforce_shared_row_limit(), public.refuse_closed_workspace(), public.announce_shared_content(), public.announce_shared_member(), public.announce_shared_workspace()
from public, anon, authenticated;

-- The policies call my_shared_workspaces as the signed-in user; it only ever answers about the caller.
grant execute on function
  public.my_shared_workspaces(boolean), public.begin_share(text), public.finish_share(uuid), public.unshare_workspace(uuid),
  public.discard_shared_workspace(uuid), public.rename_shared_workspace(uuid, text), public.create_invite(uuid),
  public.revoke_invite(uuid), public.preview_invite(text), public.join_workspace(text), public.leave_workspace(uuid),
  public.remove_member(uuid, uuid), public.list_shared_members()
to authenticated;
