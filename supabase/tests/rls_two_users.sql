-- Two-user Row Level Security test for driftwise-preview.
--
-- Run it in the SQL Editor AFTER migrations 0000 to 0006. It creates two fake
-- users (A and B, at example.invalid addresses, no passwords), acts as each of
-- them and as a signed-out visitor, and checks every way of reaching the other
-- person's data.
--
-- It ALWAYS ends with an error on purpose, so that everything it created is
-- rolled back and nothing is left in the database:
--   * "RLS TESTS PASSED: 17 of 17 ..."  means every check passed.
--   * "FAIL check N: ..."      names the first check that failed.
--   * any other error          is also a failure.

do $test$
declare
  a  constant uuid := '00000000-0000-4000-8000-00000000000a';
  b  constant uuid := '00000000-0000-4000-8000-00000000000b';
  n  integer;
  v  integer;
  u  uuid;
  t  uuid;
  s  text;
  checks integer := 0;
begin
  ---------------------------------------------------------------- setup (as the database owner)
  insert into auth.users (instance_id, id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
  values ('00000000-0000-0000-0000-000000000000', a, 'authenticated', 'authenticated', 'rls-test-a@example.invalid',
          '{"display_name":"Tester A","avatar_url":"https://example.invalid/a.png"}',
          '{"provider":"email","providers":["email"]}', now(), now()),
         ('00000000-0000-0000-0000-000000000000', b, 'authenticated', 'authenticated', 'rls-test-b@example.invalid',
          '{"full_name":"Tester B","avatar_url":"https://example.invalid/b.png"}',
          '{"provider":"google","providers":["google"]}', now(), now());

  -- 1. a profile is created automatically for each new account; the avatar is
  --    kept only for a Google account (A typed theirs at email sign-up, so it is ignored)
  select count(*) into n from public.profiles
   where (id = a and display_name = 'Tester A' and avatar_url is null)
      or (id = b and display_name = 'Tester B' and avatar_url = 'https://example.invalid/b.png');
  if n <> 2 then raise exception 'FAIL check 1: profiles were not created as expected (% of 2)', n; end if;
  checks := checks + 1;

  -- 2. RLS is on for all six tables, and every policy is for signed-in users only
  select count(*) into n from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
   where ns.nspname = 'public' and c.relrowsecurity
     and c.relname in ('profiles','trips','favorites','trip_ai_runs','reviews','rate_events');
  if n <> 6 then raise exception 'FAIL check 2: RLS is on for only % of 6 tables', n; end if;
  select count(*) into n from pg_policies where schemaname = 'public' and roles <> '{authenticated}';
  if n <> 0 then raise exception 'FAIL check 2: % policies apply to roles other than authenticated', n; end if;
  select count(*) into n from pg_policies where schemaname = 'public' and tablename in ('reviews','rate_events');
  if n <> 0 then raise exception 'FAIL check 2: server-only tables have policies'; end if;
  -- exactly the 10 expected policies, each "signed-in user = owner column"
  select count(*) into n from pg_policies where schemaname = 'public';
  if n <> 10 then raise exception 'FAIL check 2: expected 10 policies, found %', n; end if;
  select string_agg(format('%s.%s qual=%s check=%s', p.tablename, p.policyname, p.qual, p.with_check), '; ') into s
    from (values ('profiles','profiles_select','SELECT','id'), ('profiles','profiles_update','UPDATE','id'),
                 ('trips','trips_select','SELECT','user_id'), ('trips','trips_insert','INSERT','user_id'),
                 ('trips','trips_update','UPDATE','user_id'), ('trips','trips_delete','DELETE','user_id'),
                 ('favorites','favorites_select','SELECT','user_id'), ('favorites','favorites_insert','INSERT','user_id'),
                 ('favorites','favorites_delete','DELETE','user_id'), ('trip_ai_runs','trip_ai_runs_select','SELECT','user_id'))
         as e(tbl, pol, cmd, col)
    left join pg_policies p on p.schemaname = 'public' and p.tablename = e.tbl and p.policyname = e.pol
   where p.policyname is null
      or p.cmd <> e.cmd or p.permissive <> 'PERMISSIVE'
      or (e.cmd <> 'INSERT' and replace(p.qual, ' ', '') <> '((SELECTauth.uid()ASuid)=' || e.col || ')')
      or (e.cmd = 'INSERT' and p.qual is not null)
      or (e.cmd in ('INSERT','UPDATE') and replace(p.with_check, ' ', '') <> '((SELECTauth.uid()ASuid)=' || e.col || ')')
      or (e.cmd in ('SELECT','DELETE') and p.with_check is not null);
  if s is not null then raise exception 'FAIL check 2: unexpected policy definition: %', s; end if;
  -- browser roles cannot reach the private schema or its functions
  if has_schema_privilege('anon', 'private', 'USAGE') or has_schema_privilege('authenticated', 'private', 'USAGE')
  then raise exception 'FAIL check 2: a browser role can use the private schema'; end if;
  select count(*) into n from pg_proc f join pg_namespace ns on ns.oid = f.pronamespace
   where ns.nspname = 'private'
     and (has_function_privilege('anon', f.oid, 'EXECUTE') or has_function_privilege('authenticated', f.oid, 'EXECUTE'));
  if n <> 0 then raise exception 'FAIL check 2: % private functions are executable by browser roles', n; end if;
  -- ownership columns are never writable by signed-in users
  if has_column_privilege('authenticated', 'public.trips', 'user_id', 'INSERT')
     or has_column_privilege('authenticated', 'public.trips', 'user_id', 'UPDATE')
     or has_column_privilege('authenticated', 'public.trips', 'version', 'INSERT')
     or has_column_privilege('authenticated', 'public.trips', 'version', 'UPDATE')
     or has_column_privilege('authenticated', 'public.trips', 'client_id', 'UPDATE')
     or has_column_privilege('authenticated', 'public.favorites', 'user_id', 'INSERT')
     or has_column_privilege('authenticated', 'public.profiles', 'avatar_url', 'UPDATE')
     or has_column_privilege('authenticated', 'public.profiles', 'id', 'UPDATE')
     or has_any_column_privilege('authenticated', 'public.profiles', 'INSERT')
     or has_table_privilege('authenticated', 'public.profiles', 'DELETE')
  then raise exception 'FAIL check 2: a column or table privilege is wider than designed'; end if;
  -- the server key has no rights at all on the four per-person tables
  select count(*) into n
    from unnest(array['public.profiles','public.trips','public.favorites','public.trip_ai_runs']) as tb(name)
   where has_table_privilege('service_role', tb.name, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
      or has_any_column_privilege('service_role', tb.name, 'SELECT,INSERT,UPDATE,REFERENCES');
  if n <> 0 then raise exception 'FAIL check 2: the server key has rights on % per-person tables', n; end if;
  -- and exactly the designed rights on the two server tables
  if not (has_column_privilege('service_role', 'public.reviews', 'place', 'INSERT')
          and has_column_privilege('service_role', 'public.reviews', 'approved', 'SELECT')
          and has_column_privilege('service_role', 'public.reviews', 'created_at', 'SELECT')
          and has_column_privilege('service_role', 'public.rate_events', 'who', 'INSERT')
          and has_column_privilege('service_role', 'public.rate_events', 'at', 'SELECT')
          and has_table_privilege('service_role', 'public.rate_events', 'DELETE'))
     or has_column_privilege('service_role', 'public.reviews', 'id', 'SELECT')
     or has_column_privilege('service_role', 'public.reviews', 'approved', 'INSERT')
     or has_column_privilege('service_role', 'public.reviews', 'created_at', 'INSERT')
     or has_any_column_privilege('service_role', 'public.reviews', 'UPDATE')
     or has_table_privilege('service_role', 'public.reviews', 'DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
     or has_column_privilege('service_role', 'public.rate_events', 'id', 'SELECT')
     or has_column_privilege('service_role', 'public.rate_events', 'at', 'INSERT')
     or has_any_column_privilege('service_role', 'public.rate_events', 'UPDATE')
     or has_table_privilege('service_role', 'public.rate_events', 'TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
  then raise exception 'FAIL check 2: the server key''s rights on reviews or rate_events differ from the design'; end if;
  -- reviews.approved is NOT NULL DEFAULT false
  select count(*) into n from pg_attribute att join pg_attrdef d on d.adrelid = att.attrelid and d.adnum = att.attnum
   where att.attrelid = 'public.reviews'::regclass and att.attname = 'approved'
     and att.attnotnull and pg_get_expr(d.adbin, d.adrelid) = 'false';
  if n <> 1 then raise exception 'FAIL check 2: reviews.approved is not NOT NULL DEFAULT false'; end if;
  checks := checks + 1;

  ---------------------------------------------------------------- act as user A
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';

  -- 3. A can save a trip; it belongs to A and starts at version 1
  insert into public.trips (client_id, name, destination, data)
  values ('trip-a', 'Porto', 'Porto', '{"id":"trip-a","days":[]}')
  returning id, version, user_id into t, v, u;
  if v <> 1 or u <> a then raise exception 'FAIL check 3: new trip has version % and owner %', v, u; end if;
  checks := checks + 1;

  -- 4. A cannot choose the owner, the version or the creation time
  begin
    insert into public.trips (client_id, name, data, user_id) values ('x1', 'X', '{}', b);
    raise exception 'FAIL check 4: A created a trip owned by B';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.trips (client_id, name, data, version) values ('x2', 'X', '{}', 99);
    raise exception 'FAIL check 4: A chose a version number';
  exception when insufficient_privilege then null; end;
  begin
    update public.trips set user_id = b where id = t;
    raise exception 'FAIL check 4: A moved a trip to B';
  exception when insufficient_privilege then null; end;
  begin
    update public.trips set version = 1 where id = t;
    raise exception 'FAIL check 4: A reset a version number';
  exception when insufficient_privilege then null; end;
  checks := checks + 1;

  -- 5. optimistic concurrency: saving from version 1 works once, then a second
  --    save that still starts from version 1 changes nothing
  update public.trips set name = 'Porto, edited' where client_id = 'trip-a' and version = 1;
  get diagnostics n = row_count;
  select version into v from public.trips where id = t;
  if n <> 1 or v <> 2 then raise exception 'FAIL check 5: first save changed % rows, version %', n, v; end if;
  update public.trips set name = 'Porto, stale' where client_id = 'trip-a' and version = 1;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL check 5: a stale save was accepted'; end if;
  checks := checks + 1;

  -- 6. limits: duplicate trip id, oversized trip, non-object data
  begin
    insert into public.trips (client_id, name, data) values ('trip-a', 'Copy', '{}');
    raise exception 'FAIL check 6: duplicate trip id accepted';
  exception when unique_violation then null; end;
  begin
    insert into public.trips (client_id, name, data) values ('big', 'Big', jsonb_build_object('x', repeat('a', 500001)));
    raise exception 'FAIL check 6: oversized trip accepted';
  exception when check_violation then null; end;
  begin
    insert into public.trips (client_id, name, data) values ('arr', 'Arr', '[]');
    raise exception 'FAIL check 6: non-object trip data accepted';
  exception when check_violation then null; end;
  checks := checks + 1;

  -- 7. A can add a favourite (owned by A) and cannot add one for B
  insert into public.favorites (destination_id) values ('kyoto') returning user_id into u;
  if u <> a then raise exception 'FAIL check 7: favourite owned by %', u; end if;
  begin
    insert into public.favorites (user_id, destination_id) values (b, 'lisbon');
    raise exception 'FAIL check 7: A added a favourite for B';
  exception when insufficient_privilege then null; end;
  checks := checks + 1;

  -- 8. A can rename themself, but cannot change their avatar address
  update public.profiles set display_name = 'Tester A2' where id = a;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL check 8: A could not rename themself'; end if;
  begin
    update public.profiles set avatar_url = 'https://example.invalid/x.png' where id = a;
    raise exception 'FAIL check 8: A changed their avatar address';
  exception when insufficient_privilege then null; end;
  checks := checks + 1;

  -- 9. A cannot touch server-only tables or write AI runs
  begin perform count(*) from public.reviews;     raise exception 'FAIL check 9: A read reviews';     exception when insufficient_privilege then null; end;
  begin perform count(*) from public.rate_events; raise exception 'FAIL check 9: A read rate_events'; exception when insufficient_privilege then null; end;
  begin
    insert into public.trip_ai_runs (user_id, kind) values (a, 'ask');
    raise exception 'FAIL check 9: A wrote an AI run';
  exception when insufficient_privilege then null; end;
  checks := checks + 1;

  ---------------------------------------------------------------- act as user B
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';

  -- 10. B cannot see A's trip, profile or favourites
  select count(*) into n from public.trips;
  if n <> 0 then raise exception 'FAIL check 10: B sees % trips', n; end if;
  select count(*) into n from public.trips where id = t;
  if n <> 0 then raise exception 'FAIL check 10: B reads A''s trip by id'; end if;
  select count(*) into n from public.profiles;
  if n <> 1 then raise exception 'FAIL check 10: B sees % profiles', n; end if;
  select count(*) into n from public.favorites;
  if n <> 0 then raise exception 'FAIL check 10: B sees A''s favourites'; end if;
  checks := checks + 1;

  -- 11. B cannot change or delete A's things (0 rows, as if they did not exist)
  update public.trips set name = 'hacked' where id = t;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL check 11: B changed A''s trip'; end if;
  update public.trips set name = 'hacked' where client_id = 'trip-a' and version = 2;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL check 11: B changed A''s trip by version'; end if;
  delete from public.trips where id = t;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL check 11: B deleted A''s trip'; end if;
  update public.profiles set display_name = 'hacked' where id = a;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL check 11: B renamed A'; end if;
  delete from public.favorites where user_id = a;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL check 11: B deleted A''s favourite'; end if;
  checks := checks + 1;

  -- 12. B cannot create a trip in A's account, but can use the same trip id in B's own
  begin
    insert into public.trips (user_id, client_id, name, data) values (a, 'planted', 'X', '{}');
    raise exception 'FAIL check 12: B planted a trip in A''s account';
  exception when insufficient_privilege then null; end;
  insert into public.trips (client_id, name, data) values ('trip-a', 'B''s own', '{}') returning user_id into u;
  if u <> b then raise exception 'FAIL check 12: B''s trip owned by %', u; end if;
  checks := checks + 1;

  -- 13. at most 200 trips per account (B has 1; add 199, then the next one fails)
  for i in 2..200 loop
    insert into public.trips (client_id, name, data) values ('b-' || i, 'Trip ' || i, '{}');
  end loop;
  begin
    insert into public.trips (client_id, name, data) values ('b-201', 'One too many', '{}');
    raise exception 'FAIL check 13: trip 201 was accepted';
  exception when raise_exception then
    get stacked diagnostics s = message_text;
    if s <> 'trip limit reached' then raise; end if;
  end;
  checks := checks + 1;

  ---------------------------------------------------------------- act as a signed-out visitor
  execute 'reset role';
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  execute 'set local role anon';

  -- 14. a signed-out visitor can read or write nothing
  begin perform count(*) from public.profiles;     raise exception 'FAIL check 14: anon read profiles';     exception when insufficient_privilege then null; end;
  begin perform count(*) from public.trips;        raise exception 'FAIL check 14: anon read trips';        exception when insufficient_privilege then null; end;
  begin perform count(*) from public.favorites;    raise exception 'FAIL check 14: anon read favorites';    exception when insufficient_privilege then null; end;
  begin perform count(*) from public.trip_ai_runs; raise exception 'FAIL check 14: anon read AI runs';     exception when insufficient_privilege then null; end;
  begin perform count(*) from public.reviews;      raise exception 'FAIL check 14: anon read reviews';      exception when insufficient_privilege then null; end;
  begin perform count(*) from public.rate_events;  raise exception 'FAIL check 14: anon read rate_events';  exception when insufficient_privilege then null; end;
  begin
    insert into public.trips (client_id, name, data) values ('anon', 'X', '{}');
    raise exception 'FAIL check 14: anon saved a trip';
  exception when insufficient_privilege then null; end;
  checks := checks + 1;

  ---------------------------------------------------------------- act as the server key
  execute 'reset role';
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  execute 'set local role service_role';

  -- 17. the server key can do exactly what reviews.py and limits.py need, and nothing else
  --     a review added without "approved" is stored unapproved
  insert into public.reviews (name, rating, text, place) values ('RLS test', 5, 'rls-test-review-marker', '');
  select count(*) into n from public.reviews where text = 'rls-test-review-marker' and approved = false;
  if n <> 1 then raise exception 'FAIL check 17: a new review was not stored unapproved'; end if;
  --     it cannot submit a review that is already approved, backdate one, or approve one later
  begin
    insert into public.reviews (name, rating, text, place, approved) values ('X', 5, 'rls-test-approved', '', true);
    raise exception 'FAIL check 17: the server key inserted an approved review';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.reviews (rating, text, created_at) values (5, 'rls-test-backdated', now() - interval '1 year');
    raise exception 'FAIL check 17: the server key chose a review date';
  exception when insufficient_privilege then null; end;
  begin
    update public.reviews set approved = true where text = 'rls-test-review-marker';
    raise exception 'FAIL check 17: the server key approved a review';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.reviews where text = 'rls-test-review-marker';
    raise exception 'FAIL check 17: the server key deleted a review';
  exception when insufficient_privilege then null; end;
  begin
    perform id from public.reviews limit 1;
    raise exception 'FAIL check 17: the server key read review ids';
  exception when insufficient_privilege then null; end;
  --     rate limits: record, count and clean up; no choosing the time, no edits
  insert into public.rate_events (kind, who) values ('rls-test', 'rls-test-who');
  select count(*) into n from public.rate_events where kind = 'rls-test' and who = 'rls-test-who' and at >= now() - interval '1 minute';
  if n <> 1 then raise exception 'FAIL check 17: the server key could not record and count a try'; end if;
  begin
    insert into public.rate_events (kind, who, at) values ('rls-test', 'x', now() - interval '1 day');
    raise exception 'FAIL check 17: the server key chose a rate-limit time';
  exception when insufficient_privilege then null; end;
  begin
    update public.rate_events set who = 'changed' where kind = 'rls-test';
    raise exception 'FAIL check 17: the server key edited a rate-limit row';
  exception when insufficient_privilege then null; end;
  delete from public.rate_events where kind = 'rls-test' and at < now() + interval '1 minute';
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL check 17: the server key could not clean up rate-limit rows'; end if;
  --     no access at all to per-person data
  begin perform count(*) from public.profiles;     raise exception 'FAIL check 17: server key read profiles';  exception when insufficient_privilege then null; end;
  begin perform count(*) from public.trips;        raise exception 'FAIL check 17: server key read trips';     exception when insufficient_privilege then null; end;
  begin perform count(*) from public.favorites;    raise exception 'FAIL check 17: server key read favorites'; exception when insufficient_privilege then null; end;
  begin perform count(*) from public.trip_ai_runs; raise exception 'FAIL check 17: server key read AI runs';  exception when insufficient_privilege then null; end;
  begin
    delete from public.trips where user_id = b;
    raise exception 'FAIL check 17: the server key deleted trips';
  exception when insufficient_privilege then null; end;
  checks := checks + 1;

  ---------------------------------------------------------------- back as the database owner
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);

  -- 15. A's data is exactly as A left it
  select version into v from public.trips where id = t and name = 'Porto, edited';
  if v is distinct from 2 then raise exception 'FAIL check 15: A''s trip was changed by someone else'; end if;
  select count(*) into n from public.favorites where user_id = a;
  if n <> 1 then raise exception 'FAIL check 15: A''s favourite is missing'; end if;
  -- even the database owner cannot record an AI run for B against A's trip
  begin
    insert into public.trip_ai_runs (user_id, trip_id, kind) values (b, t, 'ask');
    raise exception 'FAIL check 15: an AI run linked B to A''s trip';
  exception when foreign_key_violation then null; end;
  insert into public.trip_ai_runs (user_id, trip_id, kind) values (a, t, 'ask');
  checks := checks + 1;

  -- 16. deleting account A removes all of A's data and none of B's
  delete from auth.users where id = a;
  select (select count(*) from public.profiles  where id = a)
       + (select count(*) from public.trips     where user_id = a)
       + (select count(*) from public.favorites where user_id = a)
       + (select count(*) from public.trip_ai_runs where user_id = a) into n;
  if n <> 0 then raise exception 'FAIL check 16: % rows of A''s data survived account deletion', n; end if;
  select count(*) into n from public.trips where user_id = b;
  if n <> 200 then raise exception 'FAIL check 16: B has % trips after A was deleted', n; end if;
  checks := checks + 1;

  raise exception 'RLS TESTS PASSED: % of 17 checks. Everything this test created has been rolled back.', checks;
end
$test$;
