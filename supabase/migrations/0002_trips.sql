-- 0002: saved trips. The whole itinerary is one JSON document (as the planner saves it
-- today), plus summary columns, plus a version number for conflict protection.
begin;
insert into private.schema_migrations (version) values ('0002');

create table public.trips (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  client_id   text not null check (client_id ~ '^[A-Za-z0-9_-]{1,64}$'),   -- the planner's own trip id
  name        text not null check (char_length(name) between 1 and 120),
  destination text not null default '' check (char_length(destination) <= 120),
  country     text not null default '' check (char_length(country) <= 80),
  start_date  date,
  end_date    date check (end_date is null or start_date is null or end_date >= start_date),
  travellers  smallint check (travellers between 1 and 99),
  budget      numeric(14,2) check (budget >= 0),
  currency    text check (currency ~ '^[A-Z]{3}$'),
  -- Flask limits a trip to 400,000 bytes of compact JSON. Postgres prints jsonb with
  -- extra spaces, so the database's own backstop is set higher, at 500,000.
  data        jsonb not null check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 500000),
  version     integer not null default 1 check (version >= 1),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (user_id, client_id)
);
create index trips_user_updated on public.trips (user_id, updated_at desc);
-- Locked from the moment it exists; 0005 adds the policies and grants.
alter table public.trips enable row level security;
revoke all on public.trips from public, anon, authenticated, service_role;

-- New trips always start at version 1 with server times, whatever was sent.
-- At most 200 trips per account. The per-account lock is held until the
-- transaction ends, so two parallel saves can't both slip past 200.
create function private.trips_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('trips:' || new.user_id::text, 0));
  if (select count(*) from public.trips where user_id = new.user_id) >= 200 then
    raise exception 'trip limit reached' using errcode = 'P0001';
  end if;
  new.version    := 1;
  new.created_at := now();
  new.updated_at := now();
  return new;
end $$;
create trigger trips_insert before insert on public.trips
  for each row execute function private.trips_before_insert();

-- Every save raises the version by one. Flask saves with "where version = <the
-- version the browser had>": if another device saved first, 0 rows change and
-- Flask answers 409. Ownership, ids and creation time can never change.
create function private.trips_before_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.id         := old.id;
  new.user_id    := old.user_id;
  new.client_id  := old.client_id;
  new.created_at := old.created_at;
  new.version    := old.version + 1;
  new.updated_at := now();
  return new;
end $$;
create trigger trips_update before update on public.trips
  for each row execute function private.trips_before_update();

revoke all on function private.trips_before_insert(), private.trips_before_update() from public, anon, authenticated, service_role;

commit;
