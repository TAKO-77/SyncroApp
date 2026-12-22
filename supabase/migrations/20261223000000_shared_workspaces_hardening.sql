-- Limits what one member can do to the others in a shared workspace.

-- Authors --------------------------------------------------------------------------------------
-- An item keeps its id when it leaves a shared workspace, so its former members know it. The app
-- uses the author to tell the person's own shared item from one somebody else added with that id.
alter table public.shared_notes add column created_by uuid references auth.users (id) on delete set null;
update public.shared_notes n set created_by = w.owner_id from public.shared_workspaces w where w.id = n.workspace_id;
alter table public.shared_notes alter column created_by set default auth.uid();

-- Whoever brings back a deleted row is its author from then on. A deleted row keeps no text.
create function public.settle_shared_task()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.deleted then
    new.notes := '';
  end if;
  if tg_op = 'UPDATE' and old.deleted and not new.deleted then
    new.created_by := auth.uid();
  end if;
  return new;
end;
$$;
create function public.settle_shared_note()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.deleted then
    new.text := '';
  end if;
  if tg_op = 'UPDATE' and old.deleted and not new.deleted then
    new.created_by := auth.uid();
  end if;
  return new;
end;
$$;
create trigger settle before insert or update on public.shared_tasks for each row execute function public.settle_shared_task();
create trigger settle before insert or update on public.shared_notes for each row execute function public.settle_shared_note();

-- Ids go into addresses and filters, so only plain characters are accepted.
alter table public.shared_tasks add constraint shared_tasks_id_format check (id ~ '^[A-Za-z0-9_-]+$' and (parent_id is null or parent_id ~ '^[A-Za-z0-9_-]+$'));
alter table public.shared_notes add constraint shared_notes_id_format check (id ~ '^[A-Za-z0-9_-]+$');

-- Row and text limits --------------------------------------------------------------------------
-- As before, only rows in use count towards the limit people see. Deleted rows, which wait 30 days
-- to be removed, are now limited too: past five times as many rows in total, the oldest ones go first.
-- It runs as its owner because members can't remove rows.
create or replace function public.enforce_shared_row_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  live_max integer := tg_argv[0]::integer;
  found boolean := false;
  n integer;
begin
  -- One at a time per workspace, or additions at the same moment would not see each other.
  perform pg_advisory_xact_lock(hashtextextended('syncro-workspace:' || new.workspace_id::text, 0));
  if tg_op = 'INSERT' then
    execute format('select exists (select 1 from %I.%I where workspace_id = $1 and id = $2)', tg_table_schema, tg_table_name)
      into found using new.workspace_id, new.id;
    if not found then
      execute format('select count(*) from (select 1 from %I.%I where workspace_id = $1 limit $2) s', tg_table_schema, tg_table_name)
        into n using new.workspace_id, live_max * 5;
      if n >= live_max * 5 then
        execute format('delete from %1$I.%2$I where workspace_id = $1 and id in (select id from %1$I.%2$I where workspace_id = $1 and deleted order by updated_at limit 100)', tg_table_schema, tg_table_name)
          using new.workspace_id;
      end if;
    end if;
  end if;
  if not found and not new.deleted then
    execute format('select count(*) from (select 1 from %I.%I where workspace_id = $1 and not deleted limit $2) s', tg_table_schema, tg_table_name)
      into n using new.workspace_id, live_max;
    if n >= live_max then
      raise exception 'row limit reached for %', tg_table_name using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

-- Every member keeps a copy on each device, where browsers allow about 5 million characters for everything.
-- The text is measured as it is saved there. A change that adds none is always accepted.
create function public.shared_text_size(p_row jsonb)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case when (p_row ->> 'deleted')::boolean then 0
    else coalesce(char_length((p_row -> 'title')::text), 0) + coalesce(char_length((p_row -> 'notes')::text), 0) + coalesce(char_length((p_row -> 'text')::text), 0) end;
$$;
create function public.enforce_shared_text_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target uuid;
begin
  for target in execute case when tg_op = 'INSERT' then 'select distinct workspace_id from changed order by 1' else
    'select workspace_id from (select workspace_id, public.shared_text_size(to_jsonb(c)) as size from changed c
      union all select workspace_id, -public.shared_text_size(to_jsonb(p)) from previous p) s
     group by workspace_id having sum(size) > 0 order by 1' end
  loop
    perform pg_advisory_xact_lock(hashtextextended('syncro-workspace:' || target::text, 0));
    if (select coalesce(sum(public.shared_text_size(to_jsonb(t))), 0) from public.shared_tasks t where workspace_id = target)
      + (select coalesce(sum(public.shared_text_size(to_jsonb(n))), 0) from public.shared_notes n where workspace_id = target) > 1000000 then
      raise exception 'workspace_text_limit' using errcode = '23514';
    end if;
  end loop;
  return null;
end;
$$;
create trigger text_limit_insert after insert on public.shared_tasks referencing new table as changed for each statement execute function public.enforce_shared_text_limit();
create trigger text_limit_update after update on public.shared_tasks referencing old table as previous new table as changed for each statement execute function public.enforce_shared_text_limit();
create trigger text_limit_insert after insert on public.shared_notes referencing new table as changed for each statement execute function public.enforce_shared_text_limit();
create trigger text_limit_update after update on public.shared_notes referencing old table as previous new table as changed for each statement execute function public.enforce_shared_text_limit();

-- Images ---------------------------------------------------------------------------------------
-- Only '<workspace id>/<file>.jpg': a file in a folder below would never be listed or removed.
-- It runs as its owner because a policy on storage.objects that read storage.objects would call itself.
create function public.can_add_shared_image(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_name ~ '^[0-9a-f-]{36}/[a-z0-9-]{1,60}\.jpg$'
    and split_part(p_name, '/', 1) in (select w::text from public.my_shared_workspaces(false) w)
    and (select count(*) from (
      select 1 from storage.objects where bucket_id = 'shared-note-images' and name like split_part(p_name, '/', 1) || '/%' limit 1000
    ) s) < 1000;
$$;
drop policy shared_note_images_add on storage.objects;
create policy shared_note_images_add on storage.objects for insert to authenticated
  with check (bucket_id = 'shared-note-images' and public.can_add_shared_image(name));

revoke all on function public.settle_shared_task(), public.settle_shared_note(), public.shared_text_size(jsonb), public.enforce_shared_text_limit(), public.can_add_shared_image(text) from public, anon, authenticated;
grant execute on function public.can_add_shared_image(text) to authenticated;
