-- ============================================================================
-- GainQuest — Friends & Leaderboard backend (Supabase / Postgres)
--
-- Run once in Supabase: Dashboard → SQL Editor → New query → paste all → Run.
-- Safe to run again: everything uses "if not exists" / "or replace".
--
-- What lives here (and nothing else): a username per account, friendships, and one
-- small score row per user per day. Food logs, sets and photos never leave the phone.
-- ============================================================================

-- ── Profiles: one per account, the unique username others search for ─────────
create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  username     text not null,
  avatar_color text not null default '#3B82F6',
  created_at   timestamptz not null default now(),
  constraint avatar_color_format check (avatar_color ~ '^#[0-9A-Fa-f]{6}$'),
  -- 3-20 characters, lowercase letters, numbers and _ (the app lowercases before saving)
  constraint username_format check (username ~ '^[a-z0-9_]{3,20}$')
);
-- No two accounts can share a username (also when two people try at the same moment)
create unique index if not exists profiles_username_key on public.profiles (username);

-- Names that can't be used: offensive words and look-alikes of the app / staff.
-- Add more any time with: insert into public.blocked_words values ('word');
create table if not exists public.blocked_words (word text primary key);
insert into public.blocked_words (word) values
  ('admin'), ('gainquest'), ('support'), ('moderator'), ('official'),
  -- Matched anywhere in the name, so no short words that hide inside normal ones
  -- ("rape" -> grape, "sex" -> essex). Reports/blocks catch the rest.
  ('fuck'), ('shit'), ('bitch'), ('cunt'), ('pussy'), ('nigger'), ('nigga'),
  ('faggot'), ('slut'), ('whore'), ('rapist'), ('nazi'), ('porn'),
  ('chutiya'), ('madarchod'), ('behenchod'), ('bhenchod'), ('bsdk'), ('gandu'), ('randi'), ('lund')
on conflict do nothing;

create or replace function public.username_allowed(name text)
returns boolean language sql stable security definer set search_path = public as $$
  select name ~ '^[a-z0-9_]{3,20}$'
     and not exists (
       select 1 from public.blocked_words b
       where replace(name, '_', '') like '%' || b.word || '%'
     );
$$;

create or replace function public.profiles_check_username()
returns trigger language plpgsql as $$
begin
  new.username := lower(new.username);
  if not public.username_allowed(new.username) then
    raise exception 'username_not_allowed' using errcode = '22023';
  end if;
  return new;
end $$;
drop trigger if exists profiles_check_username on public.profiles;
create trigger profiles_check_username before insert or update of username on public.profiles
  for each row execute function public.profiles_check_username();

-- Live "✓ available / ✗ taken" check while typing
create or replace function public.username_available(name text)
returns boolean language sql stable security definer set search_path = public as $$
  select public.username_allowed(lower(name))
     and not exists (select 1 from public.profiles where username = lower(name));
$$;

-- ── Friendships: request → accept (or decline / remove) ──────────────────────
create table if not exists public.friendships (
  requester_id uuid not null references public.profiles (id) on delete cascade,
  addressee_id uuid not null references public.profiles (id) on delete cascade,
  status       text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at   timestamptz not null default now(),
  primary key (requester_id, addressee_id),
  check (requester_id <> addressee_id)
);
-- Only one friendship per pair, whoever asked first
create unique index if not exists friendships_pair_key on public.friendships
  (least(requester_id, addressee_id), greatest(requester_id, addressee_id));

create or replace function public.are_friends(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.friendships f
    where f.status = 'accepted'
      and ((f.requester_id = a and f.addressee_id = b) or (f.requester_id = b and f.addressee_id = a))
  );
$$;

-- ── Daily scores: one small summary row per user per day ─────────────────────
create table if not exists public.daily_scores (
  user_id       uuid not null references public.profiles (id) on delete cascade,
  day           date not null,
  workout       boolean not null default false,
  protein_hit   boolean not null default false,
  water_hit     boolean not null default false,
  steps         integer not null default 0,
  pr_count      integer not null default 0,
  active_streak boolean not null default false,
  points        integer not null default 0,   -- set by the trigger below, never by the app
  updated_at    timestamptz not null default now(),
  primary key (user_id, day)
);

-- Points are worked out HERE, so the app can't send made-up points and the formula can
-- change without an app update. Old days can't be rewritten (only today and the 7 days before,
-- so steps from days the app wasn't opened still reach a running challenge).
create or replace function public.daily_scores_compute()
returns trigger language plpgsql as $$
declare
  today date := (now() at time zone 'Asia/Kolkata')::date;
  p int := 0;
begin
  if new.day > today + 1 or new.day < today - 7 then
    raise exception 'day_out_of_range' using errcode = '22023';
  end if;
  new.steps    := greatest(0, least(new.steps, 100000));
  new.pr_count := greatest(0, least(new.pr_count, 50));
  if new.workout       then p := p + 10; end if;
  if new.protein_hit   then p := p + 5;  end if;
  if new.water_hit     then p := p + 3;  end if;
  if new.pr_count > 0  then p := p + 15; end if;  -- one PR bonus per day at most
  if new.active_streak then p := p + 2;  end if;
  if new.steps >= 8000  then p := p + 5; end if;
  if new.steps >= 12000 then p := p + 3; end if;
  new.points     := least(p, 40);                 -- daily cap
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists daily_scores_compute on public.daily_scores;
create trigger daily_scores_compute before insert or update on public.daily_scores
  for each row execute function public.daily_scores_compute();

-- ── Security: Row-Level Security on every table ──────────────────────────────
-- The app's public "anon" key is only safe because of these rules.
alter table public.profiles      enable row level security;
alter table public.friendships   enable row level security;
alter table public.daily_scores  enable row level security;
alter table public.blocked_words enable row level security;  -- no policies = nobody can read/write via the API

-- Profiles: any signed-in user can see usernames (to search); you can only create/edit your own
drop policy if exists "profiles read"   on public.profiles;
drop policy if exists "profiles insert" on public.profiles;
drop policy if exists "profiles update" on public.profiles;
create policy "profiles read"   on public.profiles for select to authenticated using (true);
create policy "profiles insert" on public.profiles for insert to authenticated with check (id = auth.uid());
create policy "profiles update" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Friendships: you see the ones you're in; you can only send requests as yourself;
-- only the person asked can accept; either side can decline / cancel / unfriend
drop policy if exists "friendships read"   on public.friendships;
drop policy if exists "friendships send"   on public.friendships;
drop policy if exists "friendships accept" on public.friendships;
drop policy if exists "friendships remove" on public.friendships;
create policy "friendships read" on public.friendships for select to authenticated
  using (auth.uid() in (requester_id, addressee_id));
create policy "friendships send" on public.friendships for insert to authenticated
  with check (requester_id = auth.uid() and status = 'pending');
create policy "friendships accept" on public.friendships for update to authenticated
  using (addressee_id = auth.uid()) with check (addressee_id = auth.uid() and status = 'accepted');
create policy "friendships remove" on public.friendships for delete to authenticated
  using (auth.uid() in (requester_id, addressee_id));
-- Accepting may only change the status, never who the friendship is between
revoke update on public.friendships from authenticated, anon;
grant update (status) on public.friendships to authenticated;

-- Scores: write only your own; read your own and your accepted friends'
drop policy if exists "scores read"   on public.daily_scores;
drop policy if exists "scores insert" on public.daily_scores;
drop policy if exists "scores update" on public.daily_scores;
create policy "scores read" on public.daily_scores for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
create policy "scores insert" on public.daily_scores for insert to authenticated with check (user_id = auth.uid());
create policy "scores update" on public.daily_scores for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ── App calls (RPC) ──────────────────────────────────────────────────────────

-- Search usernames (starts-with), not yourself, max 20
create or replace function public.search_profiles(q text)
returns table (id uuid, username text, avatar_color text)
language sql stable security invoker set search_path = public as $$
  select p.id, p.username, p.avatar_color
  from public.profiles p
  where length(trim(q)) >= 2
    and starts_with(p.username, lower(trim(q)))
    and p.id <> auth.uid()
  order by p.username
  limit 20;
$$;

-- Send a friend request by username. If they already asked you, this accepts theirs.
create or replace function public.send_friend_request(to_username text)
returns text language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  them uuid;
begin
  if me is null then raise exception 'not_signed_in'; end if;
  select id into them from public.profiles where username = lower(to_username);
  if them is null then return 'not_found'; end if;
  if them = me then return 'self'; end if;
  if exists (select 1 from public.friendships where requester_id = them and addressee_id = me and status = 'pending') then
    update public.friendships set status = 'accepted' where requester_id = them and addressee_id = me;
    return 'accepted';
  end if;
  if exists (select 1 from public.friendships
             where least(requester_id, addressee_id) = least(me, them)
               and greatest(requester_id, addressee_id) = greatest(me, them)) then
    return 'exists';
  end if;
  insert into public.friendships (requester_id, addressee_id) values (me, them);
  return 'sent';
end $$;

-- Leaderboard: you + accepted friends. period = 'week' (since Monday 00:00 India time) or 'all'
create or replace function public.get_leaderboard(period text default 'week')
returns table (user_id uuid, username text, avatar_color text, points bigint, is_me boolean)
language sql stable security invoker set search_path = public as $$
  -- Runs as the signed-in user, so the security rules above decide whose scores it can see
  with people as (
    select auth.uid() as id
    union
    select case when f.requester_id = auth.uid() then f.addressee_id else f.requester_id end
    from public.friendships f
    where f.status = 'accepted' and auth.uid() in (f.requester_id, f.addressee_id)
  ),
  since as (
    select case when period = 'all' then date '2000-01-01'
                else date_trunc('week', (now() at time zone 'Asia/Kolkata'))::date end as d
  )
  select p.id, pr.username, pr.avatar_color,
         coalesce(sum(s.points) filter (where s.day >= (select d from since)), 0) as points,
         p.id = auth.uid() as is_me
  from people p
  join public.profiles pr on pr.id = p.id
  left join public.daily_scores s on s.user_id = p.id
  where auth.uid() is not null
  group by p.id, pr.username, pr.avatar_color
  order by points desc, pr.username;
$$;

-- Delete my account and everything on the server about me (Play Store requirement)
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public, auth as $$
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  delete from auth.users where id = auth.uid();   -- profiles, friendships, scores cascade
end $$;

-- Only signed-in users may call these
revoke all on function public.search_profiles(text)      from public, anon;
revoke all on function public.send_friend_request(text)  from public, anon;
revoke all on function public.get_leaderboard(text)      from public, anon;
revoke all on function public.delete_my_account()        from public, anon;
revoke all on function public.username_available(text)   from public, anon;
grant execute on function public.search_profiles(text)     to authenticated;
grant execute on function public.send_friend_request(text) to authenticated;
grant execute on function public.get_leaderboard(text)     to authenticated;
grant execute on function public.delete_my_account()       to authenticated;
grant execute on function public.username_available(text)  to authenticated;
