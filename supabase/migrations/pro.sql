-- Save My Movie Pro: plan, AI scan counts, free-Pro grants and usage events.
--
-- Applied to the live project on Dec 28, 2026 (Harpreet's go-ahead), as
-- migration "pro", before deploying the functions.
-- Safe to run twice: everything is "if not exists" / "or replace".
--
-- What it adds
--   pro_settings  one row of numbers Harpreet can change any time in the
--                 Table Editor (free scans, Pro cap, video limits,
--                 watchlist size, early-price window, go-live date).
--   pro_users     one row per account: when the app first opened (starts
--                 the 3-month early price) and whether the account has Pro
--                 (bought, kept up to date by the revenuecat-webhook
--                 function, or given free from the admin screen).
--   scan_usage    one row per video a user added movies from in a month
--                 (paste, share or Discover Save all). Counted against
--                 7 free / 30 Pro AI scans. A video that finds no movies
--                 is never recorded. The same video twice in one month
--                 counts once.
--   pro_grants    free Pro given by email from the admin screen.
--   app_events    first open, days opened, paywall shown / result, AI
--                 scans done / failed, how a video was added. Anonymous
--                 user id only; no third-party analytics.
--
-- Months reset on the 1st, Toronto time. A user's first month is
-- prorated (prorate_first_month): someone who signs up on the
-- 16th of a 31-day month gets ceil(7 × 16/31) = 4 free scans that month.
--
-- Test accounts: rows from automated test runs belong to users whose
-- raw_user_meta_data has test_run=true; leave them out of any counts:
--   join auth.users u on u.id = e.user_id
--   where coalesce(u.raw_user_meta_data->>'test_run','') <> 'true'

-- First day of the current month, Toronto time (scans reset on the 1st).
create or replace function public.pro_month_start(p_at timestamptz default now())
returns date
language sql
stable
as $$
  select date_trunc('month', p_at at time zone 'America/Toronto')::date;
$$;

-- ------------------------------------------------------------------
-- Settings (one row, id = 1)
-- ------------------------------------------------------------------
create table if not exists public.pro_settings (
  id int primary key default 1 check (id = 1),
  free_scans_per_month int not null default 7,
  pro_scans_per_month int not null default 30,
  free_max_video_seconds int not null default 300,
  pro_max_video_seconds int not null default 600,
  free_watchlist_max int not null default 25,
  -- Early price ($2.99 / $26.99) for this many days after each user's
  -- first open. Users from before go-live count from pro_live_at.
  offer_days int not null default 90,
  -- The day Pro goes live in the App Store build. Set it on release day:
  --   update pro_settings set pro_live_at = now();
  pro_live_at timestamptz,
  prorate_first_month boolean not null default true,
  -- Days before the early price ends that the reminder push goes out.
  offer_reminder_days int not null default 7,
  -- Set by the one-time "Pro is here" push so it can't go out twice.
  launch_push_sent_at timestamptz,
  updated_at timestamptz not null default now()
);
insert into public.pro_settings (id) values (1) on conflict (id) do nothing;

alter table public.pro_settings enable row level security;
drop policy if exists "anyone reads pro settings" on public.pro_settings;
create policy "anyone reads pro settings"
  on public.pro_settings for select using (true);

-- ------------------------------------------------------------------
-- Per-account plan
-- ------------------------------------------------------------------
create table if not exists public.pro_users (
  user_id uuid primary key references auth.users (id) on delete cascade,
  -- First time the app (Pro build or later) opened for this account.
  first_open_at timestamptz not null default now(),
  is_pro boolean not null default false,
  -- 'purchase' (App Store / Google Play via RevenueCat) or 'grant'.
  pro_source text check (pro_source in ('purchase', 'grant')),
  pro_product text,
  -- null with is_pro = true means no end date (free forever).
  pro_expires_at timestamptz,
  pro_updated_at timestamptz,
  offer_reminder_sent_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.pro_users enable row level security;
drop policy if exists "own pro row" on public.pro_users;
create policy "own pro row"
  on public.pro_users for select using (auth.uid() = user_id);
-- No insert/update policy: only the functions below and the service role write.

-- ------------------------------------------------------------------
-- AI scans
-- ------------------------------------------------------------------
create table if not exists public.scan_usage (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  youtube_id text not null,
  month date not null default public.pro_month_start(now()),
  via text not null check (via in ('paste', 'share', 'save_all', 'queue')),
  created_at timestamptz not null default now(),
  unique (user_id, youtube_id, month)
);
create index if not exists scan_usage_user_month_idx on public.scan_usage (user_id, month);
alter table public.scan_usage enable row level security;
drop policy if exists "own scans" on public.scan_usage;
create policy "own scans"
  on public.scan_usage for select using (auth.uid() = user_id);

-- ------------------------------------------------------------------
-- Free Pro given from the admin screen
-- ------------------------------------------------------------------
create table if not exists public.pro_grants (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  user_id uuid references auth.users (id) on delete set null,
  duration text not null check (duration in ('month', 'year', 'forever')),
  granted_at timestamptz not null default now(),
  -- Set when the grant reaches an account (now, or when that email first
  -- signs in). ends_at is null for forever.
  applied_at timestamptz,
  ends_at timestamptz,
  revoked_at timestamptz,
  note text
);
create index if not exists pro_grants_email_idx on public.pro_grants (lower(email));
alter table public.pro_grants enable row level security;
drop policy if exists "admin reads grants" on public.pro_grants;
create policy "admin reads grants"
  on public.pro_grants for select using (public.is_buzz_admin());

-- ------------------------------------------------------------------
-- Usage events (approved Dec 27)
-- ------------------------------------------------------------------
create table if not exists public.app_events (
  id bigserial primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  event text not null check (event in (
    'first_open', 'app_open', 'paywall_shown', 'paywall_result',
    'scan_done', 'scan_failed', 'video_added'
  )),
  -- paywall_shown: where from; paywall_result: closed / bought;
  -- video_added: share / paste / save_all; scan_failed: the reason.
  detail text check (detail is null or length(detail) <= 40),
  day date not null default (now() at time zone 'America/Toronto')::date,
  created_at timestamptz not null default now()
);
create index if not exists app_events_event_day_idx on public.app_events (event, day);
-- One first_open per account, one app_open per account per day.
create unique index if not exists app_events_once_idx
  on public.app_events (user_id, event, day) where event = 'app_open';
create unique index if not exists app_events_first_open_idx
  on public.app_events (user_id) where event = 'first_open';
alter table public.app_events enable row level security;
drop policy if exists "insert own events" on public.app_events;
create policy "insert own events"
  on public.app_events for insert with check (auth.uid() = user_id);
-- No select policy: users can't read events back; Harpreet reads them in
-- the dashboard.

-- ------------------------------------------------------------------
-- Helpers
-- ------------------------------------------------------------------
-- The plan for one user, as the app and process-queue need it.
-- Service role only (process-queue); the app calls pro_status() below.
create or replace function public.pro_plan_for(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  s public.pro_settings;
  u public.pro_users;
  month_start date := public.pro_month_start(now());
  next_month date := (month_start + interval '1 month')::date;
  days_in_month int := next_month - month_start;
  first_day date;
  signed_up timestamptz;
  is_pro boolean;
  used int;
  lim int;
  offer_start timestamptz;
  offer_ends timestamptz;
  watch_count int;
begin
  select * into s from public.pro_settings where id = 1;
  select * into u from public.pro_users where user_id = p_user;

  is_pro := coalesce(u.is_pro, false)
    and (u.pro_expires_at is null or u.pro_expires_at > now());

  select count(*) into used
    from public.scan_usage
    where user_id = p_user and month = month_start;

  if is_pro then
    lim := s.pro_scans_per_month;
  else
    lim := s.free_scans_per_month;
    -- Prorate from the day the account was made (Dec 26: "Prorate when the
    -- user signs up"), not from the first open of 1.7.0, and never for
    -- accounts made before Pro went live (Dec 29 review).
    select created_at into signed_up from auth.users where id = p_user;
    first_day := (coalesce(signed_up, now()) at time zone 'America/Toronto')::date;
    if s.prorate_first_month and first_day >= month_start and first_day < next_month
       and (s.pro_live_at is null or signed_up >= s.pro_live_at) then
      lim := greatest(1, ceil(s.free_scans_per_month::numeric
        * (next_month - first_day) / days_in_month)::int);
    end if;
  end if;

  offer_start := greatest(coalesce(u.first_open_at, now()), coalesce(s.pro_live_at, coalesce(u.first_open_at, now())));
  offer_ends := offer_start + make_interval(days => s.offer_days);

  select count(*) into watch_count
    from public.user_movies
    where user_id = p_user and status = 'watchlist';

  return jsonb_build_object(
    'plan', case when is_pro then 'pro' else 'free' end,
    'pro_source', case when is_pro then u.pro_source else null end,
    'pro_product', case when is_pro then u.pro_product else null end,
    'pro_expires_at', case when is_pro then u.pro_expires_at else null end,
    'scans_used', used,
    'scans_limit', lim,
    'scans_reset_at', (next_month::timestamp at time zone 'America/Toronto'),
    'max_video_seconds', case when is_pro then s.pro_max_video_seconds else s.free_max_video_seconds end,
    'free_max_video_seconds', s.free_max_video_seconds,
    'pro_max_video_seconds', s.pro_max_video_seconds,
    'watchlist_max', case when is_pro then null else s.free_watchlist_max end,
    'free_scans_per_month', s.free_scans_per_month,
    'pro_scans_per_month', s.pro_scans_per_month,
    'free_watchlist_max', s.free_watchlist_max,
    'server_watchlist_count', watch_count,
    'offer_ends_at', offer_ends,
    'early_price', now() < offer_ends,
    'first_open_at', u.first_open_at
  );
end;
$$;
revoke all on function public.pro_plan_for(uuid) from public, anon, authenticated;

-- The caller's plan. Creates their pro_users row on the first call, which
-- starts their 3-month early-price window.
create or replace function public.pro_status()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    return null;
  end if;
  insert into public.pro_users (user_id) values (uid)
    on conflict (user_id) do nothing;
  return public.pro_plan_for(uid);
end;
$$;
revoke all on function public.pro_status() from public, anon;
grant execute on function public.pro_status() to authenticated;

-- Before an AI scan: may the caller scan this video now?
-- A video already counted this month is always allowed (no new count).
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
  select exists (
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

-- After a video found movies: count it (once per video per month).
create or replace function public.record_scan(p_youtube_id text, p_via text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    return null;
  end if;
  if p_via not in ('paste', 'share', 'save_all') then
    raise exception 'bad via';
  end if;
  if p_youtube_id !~ '^[A-Za-z0-9_-]{11}$' then
    raise exception 'bad video id';
  end if;
  insert into public.pro_users (user_id) values (uid)
    on conflict (user_id) do nothing;
  insert into public.scan_usage (user_id, youtube_id, month, via)
    values (uid, p_youtube_id, public.pro_month_start(now()), p_via)
    on conflict (user_id, youtube_id, month) do nothing;
  return public.pro_plan_for(uid);
end;
$$;
revoke all on function public.record_scan(text, text) from public, anon;
grant execute on function public.record_scan(text, text) to authenticated;

-- (Dec 28: search by name dropped from the admin screen, Harpreet.)
drop function if exists public.pro_admin_find_users(text);

-- Exact email lookup for a free-Pro grant (service role only).
create or replace function public.pro_admin_user_by_email(p_email text)
returns uuid
language sql
stable
security definer
set search_path = public, auth
as $$
  select u.id from auth.users u
  where lower(u.email) = lower(trim(p_email))
    and coalesce(u.is_anonymous, false) = false
  order by u.created_at
  limit 1;
$$;
revoke all on function public.pro_admin_user_by_email(text) from public, anon, authenticated;

-- Daily reminder candidates: free users whose early price ends within
-- offer_reminder_days, not yet reminded, with a push token.
create or replace function public.pro_offer_reminder_targets()
returns table (user_id uuid, offer_ends_at timestamptz, token text)
language sql
stable
security definer
set search_path = public
as $$
  with s as (select * from public.pro_settings where id = 1),
  u as (
    select p.user_id,
           greatest(p.first_open_at, coalesce(s.pro_live_at, p.first_open_at))
             + make_interval(days => s.offer_days) as offer_ends_at,
           s.offer_reminder_days
    from public.pro_users p, s
    where p.offer_reminder_sent_at is null
      and not (p.is_pro and (p.pro_expires_at is null or p.pro_expires_at > now()))
  )
  select u.user_id, u.offer_ends_at, t.token
  from u
  join public.push_tokens t on t.user_id = u.user_id
  where u.offer_ends_at > now()
    and u.offer_ends_at <= now() + make_interval(days => u.offer_reminder_days);
$$;
revoke all on function public.pro_offer_reminder_targets() from public, anon, authenticated;

-- ------------------------------------------------------------------
-- Daily offer reminder push, 15:00 UTC (10 AM Toronto in winter).
-- Uses the same cron secret header as Buzz Around.
-- ------------------------------------------------------------------
select cron.unschedule('pro-offer-reminder-daily')
  where exists (select 1 from cron.job where jobname = 'pro-offer-reminder-daily');
select cron.schedule(
  'pro-offer-reminder-daily',
  '0 15 * * *',
  $$
  select net.http_post(
    url := 'https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/pro',
    headers := public.buzz_cron_headers(),
    body := '{"action":"offer_reminders"}'::jsonb
  );
  $$
);

-- ------------------------------------------------------------------
-- Launch day (Dec 29, Harpreet: no button; send it once when the Pro
-- version is live). Hourly from 9 AM to 8 PM Toronto (14:20–01:20 UTC in
-- winter), the pro function checks the App Store listing; the first time
-- it shows 1.7.0 it sets pro_live_at and sends the "Pro is here" push to
-- every saved device, once. launch_push_sent_at stops it for good.
-- ------------------------------------------------------------------
select cron.unschedule('pro-launch-check-hourly')
  where exists (select 1 from cron.job where jobname = 'pro-launch-check-hourly');
select cron.schedule(
  'pro-launch-check-hourly',
  '20 14-23,0-1 * * *',
  $$
  select net.http_post(
    url := 'https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/pro',
    headers := public.buzz_cron_headers(),
    body := '{"action":"launch_check"}'::jsonb
  )
  where not exists (select 1 from public.pro_settings where id = 1 and launch_push_sent_at is not null);
  $$
);
