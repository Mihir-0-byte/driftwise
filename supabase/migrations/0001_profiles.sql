-- 0001: one profile per account, created automatically when the account is created.
begin;
insert into private.schema_migrations (version) values ('0001');

create table public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  display_name  text not null default '' check (char_length(display_name) <= 60),
  avatar_url    text check (avatar_url is null or (avatar_url like 'https://%' and char_length(avatar_url) <= 500)),
  home_currency text not null default 'USD' check (home_currency ~ '^[A-Z]{3}$'),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
-- Locked from the moment it exists; 0005 adds the policies and grants.
alter table public.profiles enable row level security;
-- service_role too: this project's defaults give every role TRUNCATE, TRIGGER,
-- REFERENCES and MAINTAIN on new tables in public. The server never needs them here.
revoke all on public.profiles from public, anon, authenticated, service_role;

-- Runs as its owner so it can write profiles when Supabase Auth creates a user.
-- search_path is empty, so every name is written in full.
-- The avatar is taken only from Google sign-ins: with email sign-up the
-- metadata is typed by the person, so an address there is ignored.
create function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name, avatar_url)
  values (
    new.id,
    left(coalesce(new.raw_user_meta_data ->> 'display_name', new.raw_user_meta_data ->> 'full_name', ''), 60),
    case when new.raw_app_meta_data ->> 'provider' = 'google'
          and (new.raw_user_meta_data ->> 'avatar_url') like 'https://%'
          and char_length(new.raw_user_meta_data ->> 'avatar_url') <= 500
         then new.raw_user_meta_data ->> 'avatar_url' end
  );
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

-- Accounts that existed before this migration (on Preview: the Google test user)
-- get their profile now, with the same rules.
insert into public.profiles (id, display_name, avatar_url)
select u.id,
       left(coalesce(u.raw_user_meta_data ->> 'display_name', u.raw_user_meta_data ->> 'full_name', ''), 60),
       case when u.raw_app_meta_data ->> 'provider' = 'google'
             and (u.raw_user_meta_data ->> 'avatar_url') like 'https://%'
             and char_length(u.raw_user_meta_data ->> 'avatar_url') <= 500
            then u.raw_user_meta_data ->> 'avatar_url' end
from auth.users u
on conflict (id) do nothing;

create function private.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger profiles_touch before update on public.profiles
  for each row execute function private.touch_updated_at();

revoke all on function private.handle_new_user(), private.touch_updated_at() from public, anon, authenticated, service_role;

commit;
