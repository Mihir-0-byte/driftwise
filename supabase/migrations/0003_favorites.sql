-- 0003: the Explore hearts, per account. destination_id is the destination's id
-- in the app (for example "kyoto").
begin;
insert into private.schema_migrations (version) values ('0003');

create table public.favorites (
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  destination_id text not null check (destination_id ~ '^[a-z0-9-]{1,64}$'),
  created_at     timestamptz not null default now(),
  primary key (user_id, destination_id)
);
-- Locked from the moment it exists; 0005 adds the policies and grants.
alter table public.favorites enable row level security;
revoke all on public.favorites from public, anon, authenticated, service_role;

-- At most 500 favourites per account, with the same per-account lock as trips.
create function private.favorites_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('favorites:' || new.user_id::text, 0));
  if (select count(*) from public.favorites where user_id = new.user_id) >= 500 then
    raise exception 'favourite limit reached' using errcode = 'P0001';
  end if;
  new.created_at := now();
  return new;
end $$;
create trigger favorites_insert before insert on public.favorites
  for each row execute function private.favorites_before_insert();

revoke all on function private.favorites_before_insert() from public, anon, authenticated, service_role;

commit;
