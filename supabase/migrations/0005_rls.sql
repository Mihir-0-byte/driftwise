-- 0005: Row Level Security. Starts from no access, then grants the minimum.
-- Every policy is for signed-in users only and compares the row's owner with the
-- signed-in user. No policy has an "or not signed in" branch.
begin;
insert into private.schema_migrations (version) values ('0005');

-- Already on since 0001 to 0004; repeated so this file is complete on its own.
alter table public.profiles     enable row level security;
alter table public.trips        enable row level security;
alter table public.favorites    enable row level security;
alter table public.trip_ai_runs enable row level security;

-- Nothing for anyone, then add back exactly what is needed.
-- (Already done in 0001 to 0004; repeated so this file is complete on its own.)
revoke all on public.profiles, public.trips, public.favorites, public.trip_ai_runs from public, anon, authenticated, service_role;

-- Profiles: read your own; change only your name and home currency.
grant select on public.profiles to authenticated;
grant update (display_name, home_currency) on public.profiles to authenticated;

-- Trips: only these columns can be written. user_id, version, created_at and
-- updated_at are never writable from a request (the triggers set them).
grant select, delete on public.trips to authenticated;
grant insert (client_id, name, destination, country, start_date, end_date, travellers, budget, currency, data)
  on public.trips to authenticated;
grant update (name, destination, country, start_date, end_date, travellers, budget, currency, data)
  on public.trips to authenticated;

-- Favourites: read, add (destination only; the owner is always you) and remove.
grant select, delete on public.favorites to authenticated;
grant insert (destination_id) on public.favorites to authenticated;

-- AI runs: read only.
grant select on public.trip_ai_runs to authenticated;

-- The server's secret key (service_role) gets NO rights on these four tables.
-- Flask reads and writes a person's profile, trips and favourites with that
-- person's own sign-in token, so RLS always applies. Deleting an account goes
-- through Supabase Auth's admin API, and the cascade runs as the table owner.

create policy profiles_select on public.profiles for select to authenticated
  using ((select auth.uid()) = id);
create policy profiles_update on public.profiles for update to authenticated
  using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

create policy trips_select on public.trips for select to authenticated
  using ((select auth.uid()) = user_id);
create policy trips_insert on public.trips for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy trips_update on public.trips for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy trips_delete on public.trips for delete to authenticated
  using ((select auth.uid()) = user_id);

create policy favorites_select on public.favorites for select to authenticated
  using ((select auth.uid()) = user_id);
create policy favorites_insert on public.favorites for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy favorites_delete on public.favorites for delete to authenticated
  using ((select auth.uid()) = user_id);

create policy trip_ai_runs_select on public.trip_ai_runs for select to authenticated
  using ((select auth.uid()) = user_id);

commit;
