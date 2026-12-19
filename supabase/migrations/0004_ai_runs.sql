-- 0004: a record of each AI planning run, written only by the server.
-- People can read their own runs; nobody can write them from a browser.
-- No server code writes runs yet, so the server key gets no rights here; the
-- migration that adds the AI feature will grant exactly the insert it needs.
begin;
insert into private.schema_migrations (version) values ('0004');

-- Lets an AI run point at a trip AND its owner together (see below).
alter table public.trips add constraint trips_id_user_unique unique (id, user_id);

create table public.trip_ai_runs (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  trip_id    uuid,
  kind       text not null check (kind in ('autoplan', 'ask', 'enrich')),
  model      text check (char_length(model) <= 120),
  status     text not null default 'done' check (status in ('done', 'failed')),
  input      jsonb check (input is null or octet_length(input::text) <= 100000),
  output     jsonb check (output is null or octet_length(output::text) <= 500000),
  created_at timestamptz not null default now(),
  -- A run can only point at a trip owned by the same person, even if the server has a bug.
  foreign key (trip_id, user_id) references public.trips (id, user_id) on delete cascade
);
create index trip_ai_runs_user on public.trip_ai_runs (user_id, created_at desc);
create index trip_ai_runs_trip on public.trip_ai_runs (trip_id, user_id);
-- Locked from the moment it exists; 0005 adds the policy and grants.
alter table public.trip_ai_runs enable row level security;
revoke all on public.trip_ai_runs from public, anon, authenticated, service_role;

commit;
