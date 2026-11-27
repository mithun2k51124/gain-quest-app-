-- ============================================================================
-- GainQuest — Step challenges between friends (run AFTER schema.sql)
--
-- Run in Supabase: Dashboard → SQL Editor → New query → paste all → Run.
-- Safe to run again.
--
-- Two kinds:
--   'most'   — whoever walks the most steps between start_day and end_day wins
--   'target' — first to reach `target` steps (counted from start_day) wins; ends on end_day
-- Steps come from daily_scores.steps, which each phone uploads for its own days.
-- The app only talks to these tables through the functions below (no direct access).
-- ============================================================================

create table if not exists public.challenges (
  id         uuid primary key default gen_random_uuid(),
  creator_id uuid not null references public.profiles (id) on delete cascade,
  kind       text not null check (kind in ('most', 'target')),
  target     integer,
  start_day  date not null,
  end_day    date not null,
  created_at timestamptz not null default now(),
  check (end_day >= start_day and end_day - start_day < 31),
  check ((kind = 'most' and target is null) or (kind = 'target' and target between 1000 and 1000000))
);

create table if not exists public.challenge_members (
  challenge_id uuid not null references public.challenges (id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  status       text not null default 'invited' check (status in ('invited', 'joined')),
  total        integer not null default 0,     -- steps in the challenge so far (set by the server)
  reached_at   timestamptz,                    -- 'target' challenges: when this person got there
  primary key (challenge_id, user_id)
);
create index if not exists challenge_members_user on public.challenge_members (user_id);

-- No policies = no direct reads/writes from the app; everything goes through the functions
alter table public.challenges        enable row level security;
alter table public.challenge_members enable row level security;

-- Recount one person's steps in one challenge
create or replace function public.challenge_recount(cid uuid, uid uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  c public.challenges;
  t int;
begin
  select * into c from public.challenges where id = cid;
  if c.id is null then return; end if;
  select coalesce(sum(steps), 0) into t from public.daily_scores
   where user_id = uid and day between c.start_day and c.end_day;
  update public.challenge_members m
     set total = t,
         reached_at = case
           when c.kind = 'target' and m.reached_at is null and t >= c.target then now()
           else m.reached_at end
   where m.challenge_id = cid and m.user_id = uid and m.status = 'joined';
end $$;
revoke all on function public.challenge_recount(uuid, uuid) from public, anon, authenticated;

-- Whenever a phone uploads steps, update that person's running challenges
create or replace function public.daily_scores_to_challenges()
returns trigger language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in
    select m.challenge_id from public.challenge_members m
    join public.challenges c on c.id = m.challenge_id
    where m.user_id = new.user_id and m.status = 'joined'
      and new.day between c.start_day and c.end_day
  loop
    perform public.challenge_recount(r.challenge_id, new.user_id);
  end loop;
  return null;
end $$;
drop trigger if exists daily_scores_to_challenges on public.daily_scores;
create trigger daily_scores_to_challenges after insert or update of steps on public.daily_scores
  for each row execute function public.daily_scores_to_challenges();

-- Create a challenge and invite friends (1-15 of them). Returns the new challenge id.
create or replace function public.create_challenge(
  p_kind text, p_target integer, p_start date, p_days integer, p_friends uuid[])
returns uuid language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  today date := (now() at time zone 'Asia/Kolkata')::date;
  f uuid;
  cid uuid;
  n int := coalesce(array_length(p_friends, 1), 0);
begin
  if me is null then raise exception 'not_signed_in'; end if;
  if not exists (select 1 from public.profiles where id = me) then raise exception 'no_profile'; end if;
  if p_days is null or p_days < 1 or p_days > 30 then raise exception 'bad_days' using errcode = '22023'; end if;
  if p_start is null or p_start < today - 1 or p_start > today + 7 then raise exception 'bad_start' using errcode = '22023'; end if;
  if n < 1 or n > 15 then raise exception 'bad_friends' using errcode = '22023'; end if;
  foreach f in array p_friends loop
    if f = me or not public.are_friends(me, f) then raise exception 'not_friends' using errcode = '22023'; end if;
  end loop;

  insert into public.challenges (creator_id, kind, target, start_day, end_day)
  values (me, p_kind, case when p_kind = 'target' then p_target end, p_start, p_start + (p_days - 1))
  returning id into cid;

  insert into public.challenge_members (challenge_id, user_id, status) values (cid, me, 'joined');
  insert into public.challenge_members (challenge_id, user_id, status)
    select distinct cid, x, 'invited' from unnest(p_friends) as x
  on conflict do nothing;
  perform public.challenge_recount(cid, me);
  return cid;
end $$;

-- Accept or decline an invite
create or replace function public.respond_challenge(cid uuid, accept boolean)
returns boolean language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not_signed_in'; end if;
  if not exists (select 1 from public.challenge_members
                 where challenge_id = cid and user_id = me and status = 'invited') then
    return false;
  end if;
  if accept then
    update public.challenge_members set status = 'joined' where challenge_id = cid and user_id = me;
    perform public.challenge_recount(cid, me);
  else
    delete from public.challenge_members where challenge_id = cid and user_id = me;
  end if;
  return true;
end $$;

-- Leave a challenge. If the creator leaves, the challenge is cancelled for everyone.
create or replace function public.leave_challenge(cid uuid)
returns text language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not_signed_in'; end if;
  if exists (select 1 from public.challenges where id = cid and creator_id = me) then
    delete from public.challenges where id = cid;
    return 'cancelled';
  end if;
  delete from public.challenge_members where challenge_id = cid and user_id = me;
  return 'left';
end $$;

-- My challenges (running, upcoming, invites, and ones that ended in the last 14 days)
create or replace function public.get_my_challenges()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by x->>'end_day' desc, x->>'created_at' desc), '[]'::jsonb)
  from (
    select jsonb_build_object(
      'id', c.id, 'kind', c.kind, 'target', c.target,
      'start_day', c.start_day, 'end_day', c.end_day, 'created_at', c.created_at,
      'creator', (select username from public.profiles where id = c.creator_id),
      'is_creator', c.creator_id = auth.uid(),
      'my_status', me.status,
      'members', (
        select jsonb_agg(jsonb_build_object(
                 'user_id', p.id, 'username', p.username, 'avatar_color', p.avatar_color,
                 'status', m.status, 'total', m.total, 'reached_at', m.reached_at,
                 'is_me', p.id = auth.uid())
               order by m.status = 'joined' desc, m.reached_at asc nulls last, m.total desc, p.username)
        from public.challenge_members m join public.profiles p on p.id = m.user_id
        where m.challenge_id = c.id)
    ) as x
    from public.challenges c
    join public.challenge_members me on me.challenge_id = c.id and me.user_id = auth.uid()
    where c.end_day >= (now() at time zone 'Asia/Kolkata')::date - 14
  ) s;
$$;

revoke all on function public.create_challenge(text, integer, date, integer, uuid[]) from public, anon;
revoke all on function public.respond_challenge(uuid, boolean) from public, anon;
revoke all on function public.leave_challenge(uuid)            from public, anon;
revoke all on function public.get_my_challenges()              from public, anon;
grant execute on function public.create_challenge(text, integer, date, integer, uuid[]) to authenticated;
grant execute on function public.respond_challenge(uuid, boolean) to authenticated;
grant execute on function public.leave_challenge(uuid)            to authenticated;
grant execute on function public.get_my_challenges()              to authenticated;
