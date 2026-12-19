-- 0006: tables only the server uses (reviews and rate limits). RLS on with no
-- policies, and no grants to browser roles: only the secret key reaches them.
begin;
insert into private.schema_migrations (version) values ('0006');

create table public.reviews (
  id         bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  name       text not null default '' check (char_length(name) <= 60),
  rating     smallint not null check (rating between 1 and 5),
  text       text not null check (char_length(text) between 10 and 600),
  place      text not null default '' check (char_length(place) <= 80),
  approved   boolean not null default false
);
alter table public.reviews enable row level security;
revoke all on public.reviews from public, anon, authenticated;

create table public.rate_events (
  id   bigint generated always as identity primary key,
  kind text not null check (char_length(kind) <= 40),
  who  text not null check (char_length(who) <= 128),   -- a keyed hash, never the IP address
  at   timestamptz not null default now()
);
create index rate_events_lookup on public.rate_events (kind, who, at);
alter table public.rate_events enable row level security;
revoke all on public.rate_events from public, anon, authenticated;

-- The server key gets exactly what reviews.py and limits.py do, column by column:
--   reviews:     add a review; list approved reviews. The key cannot write
--                "approved" (or "created_at"), so every new review takes the
--                column default, false. Approving happens in the dashboard (as
--                postgres), never through the key.
--   rate_events: count recent tries; record a try; delete rows older than two days.
revoke all on public.reviews, public.rate_events from service_role;
grant insert (name, rating, text, place)                       on public.reviews to service_role;
grant select (name, rating, text, place, approved, created_at) on public.reviews to service_role;
grant insert (kind, who)     on public.rate_events to service_role;
grant select (kind, who, at) on public.rate_events to service_role;
grant delete                 on public.rate_events to service_role;

commit;
