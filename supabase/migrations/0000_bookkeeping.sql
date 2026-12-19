-- 0000: a private schema for helper functions, and a record of applied migrations.
-- The Data API only exposes the schemas listed in its settings (public by default),
-- and no browser role gets USAGE here, so nothing in "private" is reachable from a browser.
begin;

create schema private;   -- fails loudly if it already exists
revoke all on schema private from public, anon, authenticated, service_role;

create table private.schema_migrations (
  version    text primary key,
  applied_at timestamptz not null default now()
);
revoke all on private.schema_migrations from public, anon, authenticated, service_role;

-- Each migration inserts its own row first: running one twice fails here and rolls back.
insert into private.schema_migrations (version) values ('0000');

commit;
