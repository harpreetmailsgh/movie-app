-- iPhone or Android for every user of 1.7.0 and later (Dec 30, Harpreet:
-- "Add that's data point to supabase as well weather the phone is android
-- or ios"). Safe to run twice.
--
-- It lives on pro_users, one row per account, made the first time the
-- account opens 1.7.0 or later. A pro_users row is also how process-queue
-- tells 1.7.0 accounts from App Store 1.6.33 ones (no row = no limits), so
-- nothing here may create a row for an account that hasn't opened 1.7.0:
-- only the app's own call below does, and the backfill only updates.

alter table public.pro_users add column if not exists platform text;
alter table public.pro_users drop constraint if exists pro_users_platform_check;
alter table public.pro_users add constraint pro_users_platform_check
  check (platform in ('ios', 'android'));
comment on column public.pro_users.platform is
  'ios or android: the phone this account last opened the app on (1.7.0+).';

-- The app calls this once per launch. Someone with two phones keeps the
-- one they opened last.
create or replace function public.set_platform(p_platform text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    return;
  end if;
  if p_platform is null or p_platform not in ('ios', 'android') then
    raise exception 'bad platform';
  end if;
  insert into public.pro_users (user_id, platform) values (uid, p_platform)
    on conflict (user_id) do update set platform = excluded.platform
    where pro_users.platform is distinct from excluded.platform;
end;
$$;
revoke all on function public.set_platform(text) from public, anon;
grant execute on function public.set_platform(text) to authenticated;

-- Fill in accounts we already know from their notification token.
update public.pro_users u
  set platform = t.platform
  from (
    select distinct on (user_id) user_id, platform
    from public.push_tokens
    where platform in ('ios', 'android')
    order by user_id, updated_at desc nulls last
  ) t
  where t.user_id = u.user_id and u.platform is null;
