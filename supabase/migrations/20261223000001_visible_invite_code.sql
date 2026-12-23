-- The owner can see the current invite code again, on any device, until it expires.
-- The code is now kept next to its hash. Only the owner reads it: the policy
-- shared_invites_owner_read already hides the whole row from members and everyone else.
-- Codes created before this have no text and stay hidden until they expire or are replaced.
alter table public.shared_invites add column code text;
grant select (code) on public.shared_invites to authenticated;

-- Same as before (valid for 7 days, replaces the previous code), but it also keeps the code.
create or replace function public.create_invite(p_workspace uuid)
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
  insert into public.shared_invites as s (workspace_id, code_hash, code, expires_at) values (w.id, public.invite_hash(new_code), new_code, until)
  on conflict (workspace_id) do update set code_hash = excluded.code_hash, code = excluded.code, expires_at = excluded.expires_at;
  return query select new_code, until;
end;
$$;
