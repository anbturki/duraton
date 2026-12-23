-- Run as the superuser; the table belongs to app, the project's own login. Names are looked up
-- in pg_catalog only, so nothing another login made can stand in for a built-in function.
set search_path = pg_catalog, pg_temp;
set role app;

create table if not exists public.notes (
  id bigint generated always as identity primary key,
  owner_id text not null,
  title text not null,
  body text not null,
  words integer
);
alter table public.notes enable row level security;
grant select, insert on public.notes to authenticated;

drop policy if exists own_notes on public.notes;
create policy own_notes on public.notes to authenticated
  using (owner_id = current_setting('request.jwt.claims', true)::jsonb ->> 'sub')
  with check (owner_id = current_setting('request.jwt.claims', true)::jsonb ->> 'sub');

reset role;

do $$
begin
  if not exists (select from pg_publication_tables
      where pubname = 'pgchannel' and schemaname = 'public' and tablename = 'notes') then
    alter publication pgchannel add table public.notes;
  end if;
end
$$;

-- Each user may join one private channel: notes:<their id>.
drop policy if exists own_notes_channel on realtime.messages;
create policy own_notes_channel on realtime.messages for select to authenticated
  using (realtime.topic() = 'notes:' || (current_setting('request.jwt.claims', true)::jsonb ->> 'sub'));
