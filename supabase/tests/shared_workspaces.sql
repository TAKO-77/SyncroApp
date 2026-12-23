-- Access rules of shared workspaces: owner, member, stranger and removed member.
-- Everything runs in one transaction that is rolled back, so nothing is kept.
-- A failed check stops the script with its message.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000000a', 'owner@syncro.test'),
  ('00000000-0000-4000-8000-00000000000b', 'member@syncro.test'),
  ('00000000-0000-4000-8000-00000000000c', 'stranger@syncro.test');
insert into public.profiles (user_id, name, photo) values
  ('00000000-0000-4000-8000-00000000000a', 'Owner', null),
  ('00000000-0000-4000-8000-00000000000b', 'Member', null)
on conflict (user_id) do update set name = excluded.name;
insert into public.workspaces (user_id, id, name) values
  ('00000000-0000-4000-8000-00000000000a', 'w1', 'Casa'), ('00000000-0000-4000-8000-00000000000a', 'w2', 'Privado');
insert into public.tasks (user_id, id, title, workspace_id, parent_id, position) values
  ('00000000-0000-4000-8000-00000000000a', 't1', 'Compras', 'w1', null, 0),
  ('00000000-0000-4000-8000-00000000000a', 't2', 'Leite', 'w1', 't1', 1),
  ('00000000-0000-4000-8000-00000000000a', 't3', 'Segredo', 'w2', null, 2);
insert into public.workspace_notes (user_id, id, workspace_id, text) values
  ('00000000-0000-4000-8000-00000000000a', 'n1', 'w1', 'Nota');

-- Signed out: nothing.
set local role anon;
do $$ begin
  begin perform 1 from public.shared_tasks; raise exception 'FAIL: anon reads shared_tasks'; exception when insufficient_privilege then null; end;
  begin perform public.preview_invite('x'); raise exception 'FAIL: anon calls preview_invite'; exception when insufficient_privilege then null; end;
  begin perform public.join_workspace('x'); raise exception 'FAIL: anon calls join_workspace'; exception when insufficient_privilege then null; end;
end $$;

-- Owner shares w1.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
do $$
declare ws uuid; again uuid; c text;
begin
  ws := public.begin_share('w1');
  again := public.begin_share('w1');
  assert ws = again, 'a second begin_share continues the first';
  begin perform public.begin_share('nope'); raise exception 'FAIL: shared a missing workspace'; exception when raise_exception then assert sqlerrm = 'workspace_missing', sqlerrm; end;
  begin perform public.create_invite(ws); raise exception 'FAIL: invite before sharing ended'; exception when raise_exception then assert sqlerrm = 'workspace_missing', sqlerrm; end;
  assert (select count(*) from public.tasks where workspace_id = 'w1' and not deleted) = 2, 'nothing moves before finish_share';
  perform public.finish_share(ws);
  perform public.finish_share(ws);
  assert (select count(*) from public.shared_tasks where workspace_id = ws) = 2, 'tasks moved';
  assert (select parent_id from public.shared_tasks where workspace_id = ws and id = 't2') = 't1', 'subtask kept';
  assert (select text from public.shared_notes where workspace_id = ws) = 'Nota', 'note moved';
  assert (select count(*) from public.tasks where not deleted) = 1, 'only the private task stays private';
  assert (select deleted from public.workspaces where id = 'w1'), 'private workspace removed';
  select code into c from public.create_invite(ws);
  assert c ~ '^[2-9A-HJ-NP-Z]{10}$', 'code format: ' || c;
  perform set_config('test.ws', ws::text, true), set_config('test.code', c, true);
  begin perform code_hash from public.shared_invites; raise exception 'FAIL: hash is readable'; exception when insufficient_privilege then null; end;
  assert (select code from public.shared_invites where workspace_id = ws) = c, 'owner sees the code';
  assert (select expires_at from public.shared_invites where workspace_id = ws) = now() + interval '7 days', 'valid for 7 days';
  select code into c from public.create_invite(ws);
  assert c <> current_setting('test.code') and (select code from public.shared_invites where workspace_id = ws) = c, 'a new code replaces the old one';
  assert not exists (select 1 from public.preview_invite(current_setting('test.code'))), 'replaced code still works';
  perform set_config('test.code', c, true);
  begin perform public.leave_workspace(ws); raise exception 'FAIL: owner left'; exception when raise_exception then assert sqlerrm = 'owner_cannot_leave', sqlerrm; end;
  begin perform public.discard_shared_workspace(ws); raise exception 'FAIL: discarded an active workspace'; exception when raise_exception then assert sqlerrm = 'workspace_active', sqlerrm; end;
end $$;

-- A stranger who knows the workspace id gets nothing.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000c","role":"authenticated"}', true);
do $$
declare ws uuid := current_setting('test.ws')::uuid; n integer; call text;
begin
  assert not exists (select 1 from public.shared_workspaces), 'stranger sees workspaces';
  assert not exists (select 1 from public.shared_tasks), 'stranger sees tasks';
  assert not exists (select 1 from public.shared_notes), 'stranger sees notes';
  assert not exists (select code from public.shared_invites), 'stranger sees invites';
  assert not exists (select 1 from public.list_shared_members()), 'stranger sees members';
  assert not exists (select 1 from public.tasks), 'stranger sees private tasks';
  update public.shared_tasks set title = 'x' where workspace_id = ws; get diagnostics n = row_count;
  assert n = 0, 'stranger edits tasks';
  begin insert into public.shared_tasks (workspace_id, id, title) values (ws, 'x', 'x'); raise exception 'FAIL: stranger adds tasks'; exception when insufficient_privilege then null; end;
  begin insert into public.shared_notes (workspace_id, id, text) values (ws, 'x', 'x'); raise exception 'FAIL: stranger adds notes'; exception when insufficient_privilege then null; end;
  begin insert into public.shared_members (workspace_id, user_id) values (ws, auth.uid()); raise exception 'FAIL: stranger adds a member'; exception when insufficient_privilege then null; end;
  begin insert into storage.objects (bucket_id, name) values ('shared-note-images', ws || '/x.jpg'); raise exception 'FAIL: stranger adds images'; exception when insufficient_privilege then null; end;
  foreach call in array array['finish_share($1)', 'unshare_workspace($1)', 'discard_shared_workspace($1)', 'rename_shared_workspace($1, ''x'')', 'create_invite($1)', 'revoke_invite($1)', 'remove_member($1, auth.uid())'] loop
    begin execute 'select public.' || call using ws; raise exception 'FAIL: stranger calls %', call; exception when insufficient_privilege then null; end;
  end loop;
  assert not exists (select 1 from public.preview_invite('2222222222')), 'wrong code previews';
  begin perform public.join_workspace('2222222222'); raise exception 'FAIL: joined with a wrong code'; exception when raise_exception then assert sqlerrm = 'invite_invalid', sqlerrm; end;
  begin perform public.join_workspace(null); raise exception 'FAIL: joined without a code'; exception when raise_exception then assert sqlerrm = 'invite_invalid', sqlerrm; end;
end $$;

-- A member joins with the code, typed in lower case with a dash.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
do $$
declare ws uuid := current_setting('test.ws')::uuid; c text := current_setting('test.code'); typed text; n integer; stamp timestamptz;
begin
  typed := lower(left(c, 5)) || '-' || right(c, 5);
  assert (select workspace_name || '/' || owner_name || '/' || already_member from public.preview_invite(typed)) = 'Casa/Owner/false', 'preview';
  assert not exists (select 1 from public.shared_tasks), 'a preview gives no access';
  assert public.join_workspace(typed) = ws and public.join_workspace(typed) = ws, 'join, twice';
  assert (select string_agg(name, ',') from public.list_shared_members()) = 'Owner,Member', 'member names';
  assert not exists (select 1 from public.profiles where user_id <> auth.uid()), 'member reads another profile';
  assert not exists (select 1 from public.tasks), 'member sees private tasks of the owner';
  assert not exists (select code from public.shared_invites), 'member sees the invite';

  select updated_at into stamp from public.shared_tasks where id = 't1';
  update public.shared_tasks set title = 'Compras da semana' where workspace_id = ws and id = 't1'; get diagnostics n = row_count;
  assert n = 1 and (select updated_at from public.shared_tasks where id = 't1') > stamp, 'member edits a task';
  insert into public.shared_tasks (workspace_id, id, title, notify) values (ws, 't4', 'Pão', array[auth.uid()]);
  assert (select created_by from public.shared_tasks where id = 't4') = auth.uid(), 'author';
  update public.shared_notes set text = 'Nota nova' where workspace_id = ws and id = 'n1';
  insert into storage.objects (bucket_id, name) values ('shared-note-images', ws || '/x.jpg');
  begin insert into storage.objects (bucket_id, name) values ('note-images', '00000000-0000-4000-8000-00000000000a/x.jpg'); raise exception 'FAIL: member writes private images'; exception when insufficient_privilege then null; end;

  begin update public.shared_tasks set created_by = null where id = 't4'; raise exception 'FAIL: author changed'; exception when insufficient_privilege then null; end;
  begin update public.shared_tasks set workspace_id = gen_random_uuid() where id = 't4'; raise exception 'FAIL: task moved by key'; exception when insufficient_privilege then null; end;
  begin insert into public.shared_tasks (workspace_id, id, title, created_by) values (ws, 't5', 'x', null); raise exception 'FAIL: forged author'; exception when insufficient_privilege then null; end;
  begin delete from public.shared_tasks where id = 't4'; raise exception 'FAIL: hard delete'; exception when insufficient_privilege then null; end;
  begin update public.shared_workspaces set owner_id = auth.uid(); raise exception 'FAIL: took ownership'; exception when insufficient_privilege then null; end;
  begin perform 1 from public.shared_members; raise exception 'FAIL: reads shared_members'; exception when insufficient_privilege then null; end;
  -- Checked by privilege: lock_owned_workspace refuses a non-owner with the same error code.
  assert not has_function_privilege('public.lock_owned_workspace(uuid)', 'execute') and not has_function_privilege('public.invite_hash(text)', 'execute'), 'internal functions are callable';
  begin perform public.create_invite(ws); raise exception 'FAIL: member invites'; exception when insufficient_privilege then null; end;
  begin perform public.unshare_workspace(ws); raise exception 'FAIL: member stops sharing'; exception when insufficient_privilege then null; end;
  begin perform public.remove_member(ws, '00000000-0000-4000-8000-00000000000a'); raise exception 'FAIL: member removes the owner'; exception when insufficient_privilege then null; end;
end $$;

-- Only notes in use count towards the limit of 500 (one exists already).
do $$
declare ws uuid := current_setting('test.ws')::uuid;
begin
  insert into public.shared_notes (workspace_id, id, deleted) select ws, 'gone' || i, true from generate_series(1, 600) i;
  insert into public.shared_notes (workspace_id, id) select ws, 'live' || i from generate_series(1, 499) i;
  begin insert into public.shared_notes (workspace_id, id) values (ws, 'over'); raise exception 'FAIL: note 501 added'; exception when check_violation then null; end;
  begin update public.shared_notes set deleted = false where workspace_id = ws and id = 'gone1'; raise exception 'FAIL: note 501 restored'; exception when check_violation then null; end;
  update public.shared_notes set deleted = true where workspace_id = ws and id = 'live1';
  update public.shared_notes set deleted = false where workspace_id = ws and id = 'gone1';
  update public.shared_notes set deleted = true where workspace_id = ws and id <> 'n1';
  -- Deleted rows have a limit too, keep no text, and belong to whoever brings them back.
  insert into public.shared_notes (workspace_id, id, deleted) select ws, 'more' || i, true from generate_series(1, 2500) i;
  assert (select count(*) from public.shared_notes) <= 2500, 'endless deleted notes';
  assert exists (select 1 from public.shared_notes where id = 'n1' and not deleted), 'a note in use was removed';
  insert into public.shared_notes (workspace_id, id, text, deleted) values (ws, 'hidden', 'x', true);
  assert (select text from public.shared_notes where id = 'hidden') = '', 'deleted note keeps its text';
  begin insert into public.shared_notes (workspace_id, id, text) select ws, 'long' || i, repeat('x', 5000) from generate_series(1, 201) i; raise exception 'FAIL: too much text'; exception when check_violation then assert sqlerrm = 'workspace_text_limit', sqlerrm; end;
  begin insert into public.shared_notes (workspace_id, id, text) select ws, 'long' || i, repeat(chr(1), 5000) from generate_series(1, 40) i; raise exception 'FAIL: too much text once saved'; exception when check_violation then assert sqlerrm = 'workspace_text_limit', sqlerrm; end;
  begin insert into public.shared_notes (workspace_id, id) values (ws, 'a"b'); raise exception 'FAIL: odd id'; exception when check_violation then null; end;
  begin insert into storage.objects (bucket_id, name) values ('shared-note-images', ws || '/x/y.jpg'); raise exception 'FAIL: image in a folder below'; exception when insufficient_privilege then null; end;
end $$;

-- Over the limit from before it existed: it can shrink but not grow.
reset role;
alter table public.shared_notes disable trigger text_limit_insert;
insert into public.shared_notes (workspace_id, id, text) select current_setting('test.ws')::uuid, 'old' || i, repeat('x', 5000) from generate_series(1, 210) i;
alter table public.shared_notes enable trigger text_limit_insert;
set local role authenticated;
do $$
begin
  update public.shared_notes set text = 'x' where id = 'old1';
  update public.shared_tasks set done = true where id = 't4';
  begin update public.shared_notes set text = repeat('x', 5) where id = 'old1'; raise exception 'FAIL: grew over the limit'; exception when check_violation then null; end;
  update public.shared_notes set deleted = true where id like 'old%';
end $$;

-- An expired code, and the limit of 8 members.
reset role;
update public.shared_invites set expires_at = now() - interval '1 second' where workspace_id = current_setting('test.ws')::uuid;
insert into auth.users (id, email) select ('00000000-0000-4000-8000-0000000001' || lpad(i::text, 2, '0'))::uuid, 'extra' || i || '@syncro.test' from generate_series(1, 6) i;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000c","role":"authenticated"}', true);
do $$ begin
  assert not exists (select 1 from public.preview_invite(current_setting('test.code'))), 'expired code previews';
  begin perform public.join_workspace(current_setting('test.code')); raise exception 'FAIL: joined with an expired code'; exception when raise_exception then assert sqlerrm = 'invite_invalid', sqlerrm; end;
end $$;
reset role;
update public.shared_invites set expires_at = now() + interval '1 day' where workspace_id = current_setting('test.ws')::uuid;
insert into public.shared_members (workspace_id, user_id) select current_setting('test.ws')::uuid, id from auth.users where email like 'extra%@syncro.test';
set local role authenticated;
do $$ begin
  begin perform public.join_workspace(current_setting('test.code')); raise exception 'FAIL: a ninth member joined'; exception when raise_exception then assert sqlerrm = 'workspace_full', sqlerrm; end;
end $$;

-- The owner removes the member, which also cancels the code.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
do $$
declare ws uuid := current_setting('test.ws')::uuid;
begin
  assert (select title from public.shared_tasks where id = 't1') = 'Compras da semana', 'owner sees the edit';
  perform public.rename_shared_workspace(ws, ' Casa nova ');
  assert (select name from public.shared_workspaces where id = ws) = 'Casa nova', 'renamed';
  perform public.remove_member(ws, '00000000-0000-4000-8000-00000000000b');
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000b","role":"authenticated"}', true);
do $$
declare ws uuid := current_setting('test.ws')::uuid; n integer;
begin
  assert not exists (select 1 from public.shared_tasks) and not exists (select 1 from public.shared_notes) and not exists (select 1 from public.shared_workspaces), 'removed member still reads';
  update public.shared_tasks set title = 'x' where workspace_id = ws; get diagnostics n = row_count;
  assert n = 0, 'removed member still edits';
  assert not exists (select 1 from storage.objects where bucket_id = 'shared-note-images'), 'removed member still sees images';
  begin perform public.join_workspace(current_setting('test.code')); raise exception 'FAIL: removed member came back'; exception when raise_exception then assert sqlerrm = 'invite_invalid', sqlerrm; end;
end $$;

-- The owner stops sharing: everything comes back as a private workspace.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}', true);
do $$
declare ws uuid := current_setting('test.ws')::uuid; private_id text;
begin
  update public.shared_tasks set deleted = true where id = 't4';
  update public.shared_tasks set deleted = false where id = 't4';
  assert (select created_by from public.shared_tasks where id = 't4') = auth.uid(), 'whoever brings a task back is its author';
  update public.shared_tasks set deleted = true where id = 't4';
  begin update public.shared_tasks set due = 'infinity' where id = 't1'; raise exception 'FAIL: endless date'; exception when check_violation then null; end;
  begin update public.shared_tasks set position = 'NaN' where id = 't1'; raise exception 'FAIL: position is not a number'; exception when check_violation then null; end;
  -- An old device of the owner restores the private copies of t1 and n1 with its own edit.
  update public.tasks set deleted = false, workspace_id = 'geral', title = 'Cópia antiga' where id = 't1';
  update public.workspace_notes set deleted = false, workspace_id = 'w2', text = 'Nota antiga' where id = 'n1';
  private_id := public.unshare_workspace(ws);
  assert (select name from public.workspaces where id = private_id and not deleted) = 'Casa nova', 'private workspace';
  assert (select string_agg(title, ',' order by position) from public.tasks where workspace_id = private_id and not deleted) = 'Compras da semana,Leite', 'tasks came back';
  assert (select p.title from public.tasks c join public.tasks p on p.user_id = c.user_id and p.id = c.parent_id where c.id = 't2') = 'Compras da semana', 'subtask follows the new id';
  assert (select title from public.tasks where id = 't1') = 'Cópia antiga', 'private task in use was replaced';
  assert (select text from public.workspace_notes where id = 'n1') = 'Nota antiga', 'private note in use was replaced';
  assert (select text from public.workspace_notes where workspace_id = private_id and not deleted) = 'Nota nova', 'note came back';
  assert (select title from public.tasks where id = 't3') = 'Segredo', 'other tasks untouched';
  assert not exists (select 1 from public.shared_tasks), 'no shared tasks left';
  assert (select status from public.shared_workspaces where id = ws) = 'closed', 'closed until images are removed';
  assert exists (select 1 from storage.objects where bucket_id = 'shared-note-images'), 'owner can still reach the images';
  begin insert into public.shared_tasks (workspace_id, id, title) values (ws, 'late', 'x'); raise exception 'FAIL: added to a closed workspace'; exception when insufficient_privilege then assert sqlerrm = 'workspace_closed', sqlerrm; end;
  begin perform public.discard_shared_workspace(ws); raise exception 'FAIL: images left behind'; exception when raise_exception then assert sqlerrm = 'images_left', sqlerrm; end;
end $$;
-- Files are removed through the Storage API; here the row is moved away instead.
reset role;
update storage.objects set bucket_id = 'note-images' where bucket_id = 'shared-note-images' and name = current_setting('test.ws') || '/x.jpg';
set local role authenticated;
do $$
declare ws uuid := current_setting('test.ws')::uuid;
begin
  perform public.discard_shared_workspace(ws);
  assert not exists (select 1 from public.shared_workspaces), 'nothing left';
end $$;

rollback;
