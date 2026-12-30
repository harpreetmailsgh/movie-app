-- The share guide's "Try it now" Short never uses an AI scan (Dec 30,
-- Harpreet's yes). Only this one video id is free, so it can't be used to
-- get around the monthly limit. The app has the same id in
-- src/lib/shareGuide.ts (PRACTICE_YOUTUBE_ID); change both together.
-- Safe to run twice.

create or replace function public.is_practice_video(p_youtube_id text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(p_youtube_id = 'q6FOuBJ1wKI', false);
$$;
revoke all on function public.is_practice_video(text) from public, anon, authenticated;

-- Before an AI scan: may the caller scan this video now?
-- A video already counted this month is always allowed (no new count), and
-- so is the practice Short. The app lets anything "already_counted"
-- through, so the practice Short answers that way too.
create or replace function public.scan_check(p_youtube_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  plan jsonb;
  already boolean;
begin
  if uid is null then
    return jsonb_build_object('allowed', true);
  end if;
  insert into public.pro_users (user_id) values (uid)
    on conflict (user_id) do nothing;
  plan := public.pro_plan_for(uid);
  select public.is_practice_video(p_youtube_id) or exists (
    select 1 from public.scan_usage
    where user_id = uid and youtube_id = p_youtube_id
      and month = public.pro_month_start(now())
  ) into already;
  return plan || jsonb_build_object(
    'allowed', already or (plan->>'scans_used')::int < (plan->>'scans_limit')::int,
    'already_counted', already
  );
end;
$$;
revoke all on function public.scan_check(text) from public, anon;
grant execute on function public.scan_check(text) to authenticated;

-- Never count it, whoever records the scan: the app (record_scan) or
-- process-queue (videos the server finishes). Dropping the row here covers
-- both without touching either.
create or replace function public.scan_usage_skip_practice()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  return null;
end;
$$;
revoke all on function public.scan_usage_skip_practice() from public, anon, authenticated;
drop trigger if exists scan_usage_skip_practice on public.scan_usage;
create trigger scan_usage_skip_practice
  before insert on public.scan_usage
  for each row when (new.youtube_id = 'q6FOuBJ1wKI')
  execute function public.scan_usage_skip_practice();
