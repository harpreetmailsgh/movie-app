-- Save My Movie: Buzz Around (Discover tab) tables, row rules, daily score
-- and the weekly / daily pg_cron schedules.
-- Run this in Supabase Dashboard → SQL Editor → New Query → Run.
--
-- MANUAL STEPS (Harpreet):
-- 1. Set the YouTube key as a function secret (Dashboard → Edge Functions
--    → Secrets): YOUTUBE_API_KEY = your YouTube Data API v3 key.
--    TMDB_API_KEY and GEMINI_API_KEY are already set for process-queue /
--    gemini-titles and are reused.
-- Everything else needs no key typed anywhere:
-- 2. Deploy the function with JWT checking off:
--      supabase functions deploy buzz-around --no-verify-jwt
-- 3. Run this SQL. It makes the cron secret inside Vault by itself.
-- 4. Fill every genre once (launch step), from the SQL editor:
--      select net.http_post(
--        url := 'https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/buzz-around',
--        headers := public.buzz_cron_headers(),
--        body := '{"action":"weekly","genre":"horror"}'::jsonb,
--        timeout_milliseconds := 150000);
--    once per genre, then look through:
--      select genre, title, channel_name from buzz_videos;
-- User pushes stay off until the secret BUZZ_USER_PUSH=on is set.
-- If `create extension` errors, enable pg_cron and pg_net in
-- Dashboard → Database → Extensions, then re-run from the cron lines.

-- ------------------------------------------------------------------
-- Admin: who may add handpicked videos. Checked by the row rules below
-- and by the buzz-around function. Only the email in the signed-in
-- user's token counts (anonymous users have none).
-- ------------------------------------------------------------------
create table if not exists public.buzz_admins (
  email text primary key
);
alter table public.buzz_admins enable row level security; -- server-only

insert into public.buzz_admins (email) values ('aitbconsulting@gmail.com')
  on conflict do nothing;

create or replace function public.is_buzz_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.buzz_admins a
    where lower(a.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  )
  -- An anonymous session can never be admin, whatever its claims say.
  and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false;
$$;

-- The admin account's user ids, for the weekly summary push (server only).
create or replace function public.buzz_admin_user_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public, auth
as $$
  select u.id from auth.users u
  join public.buzz_admins a on lower(a.email) = lower(u.email);
$$;
revoke all on function public.buzz_admin_user_ids() from public, anon, authenticated;

-- ------------------------------------------------------------------
-- Videos shown in Buzz Around.
-- ------------------------------------------------------------------
create table if not exists public.buzz_videos (
  id uuid primary key default gen_random_uuid(),
  youtube_id text not null check (youtube_id ~ '^[A-Za-z0-9_-]{11}$'),
  youtube_url text not null,
  format text not null check (format in ('short', 'long')),
  genre text not null check (genre in ('horror', 'comedy', 'action', 'romance', 'psych_thriller', 'scifi', 'time_travel',
                    'mystery', 'family', 'suspense')),
  title text not null,
  channel_id text,
  channel_name text not null default '',
  channel_url text not null default '',
  -- The channel's small round logo from YouTube (empty when unknown).
  channel_logo_url text not null default '',
  thumbnail_url text not null default '',
  youtube_posted_at timestamptz,
  youtube_views bigint not null default 0,
  added_at timestamptz not null default now(),
  -- Stored movie list for "Save all movies to my watchlist" (array of
  -- { title, year, mediaType, genres, overview, posterPath, tmdbID,
  --   originalLanguage }).
  movies jsonb not null default '[]'::jsonb,
  saves integer not null default 0,
  plays integer not null default 0,
  score double precision not null default 0,
  active boolean not null default true,
  handpicked boolean not null default false,
  expires_at timestamptz,
  retired_at timestamptz,
  unique (youtube_id, genre)
);
alter table public.buzz_videos add column if not exists channel_logo_url text not null default '';
-- Time travel (Dec 16), Mystery, Family and Suspense (Dec 17): widen the genre check on an existing table too.
alter table public.buzz_videos drop constraint if exists buzz_videos_genre_check;
alter table public.buzz_videos add constraint buzz_videos_genre_check
  check (genre in ('horror', 'comedy', 'action', 'romance', 'psych_thriller', 'scifi', 'time_travel',
                    'mystery', 'family', 'suspense'));
-- Spoken language from YouTube (e.g. 'en'); the app shows English only for now.
alter table public.buzz_videos add column if not exists language text not null default '';

create index if not exists buzz_videos_feed_idx
  on public.buzz_videos (genre, active, handpicked, score desc);

alter table public.buzz_videos enable row level security;

-- Everyone (anonymous included) reads only what is live.
drop policy if exists "read live buzz videos" on public.buzz_videos;
create policy "read live buzz videos"
  on public.buzz_videos for select
  using (active and (expires_at is null or expires_at > now()));

-- Admin sees everything (to untick / re-add).
drop policy if exists "admin reads all buzz videos" on public.buzz_videos;
create policy "admin reads all buzz videos"
  on public.buzz_videos for select
  using (public.is_buzz_admin());

-- Only the admin writes, and anything the admin inserts by hand is
-- handpicked with a 10-day expiry (the weekly job uses the service role,
-- which bypasses these rules).
drop policy if exists "admin inserts handpicked" on public.buzz_videos;
create policy "admin inserts handpicked"
  on public.buzz_videos for insert
  with check (public.is_buzz_admin() and handpicked and expires_at is not null);

drop policy if exists "admin updates buzz videos" on public.buzz_videos;
create policy "admin updates buzz videos"
  on public.buzz_videos for update
  using (public.is_buzz_admin())
  with check (public.is_buzz_admin());

drop policy if exists "admin deletes buzz videos" on public.buzz_videos;
create policy "admin deletes buzz videos"
  on public.buzz_videos for delete
  using (public.is_buzz_admin());

-- ------------------------------------------------------------------
-- Channels the weekly job must skip.
-- ------------------------------------------------------------------
create table if not exists public.blocked_channels (
  channel_id text primary key,
  channel_name text not null default '',
  reason text not null default '',
  created_at timestamptz not null default now()
);
alter table public.blocked_channels enable row level security;

drop policy if exists "admin manages blocked channels" on public.blocked_channels;
create policy "admin manages blocked channels"
  on public.blocked_channels for all
  using (public.is_buzz_admin())
  with check (public.is_buzz_admin());

-- ------------------------------------------------------------------
-- Saves and plays, for the buzz score. One row per user, video, kind and
-- day, so repeated taps by one person count once a day.
-- ------------------------------------------------------------------
create table if not exists public.buzz_events (
  id bigint generated always as identity primary key,
  video_id uuid not null references public.buzz_videos (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('save', 'play')),
  day date not null default current_date,
  created_at timestamptz not null default now(),
  unique (video_id, user_id, kind, day)
);
create index if not exists buzz_events_recent_idx on public.buzz_events (video_id, kind, created_at);
alter table public.buzz_events enable row level security; -- written only via record_buzz_event

create or replace function public.record_buzz_event(p_video_id uuid, p_kind text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or p_kind not in ('save', 'play') then
    return;
  end if;
  insert into public.buzz_events (video_id, user_id, kind)
    values (p_video_id, auth.uid(), p_kind)
    on conflict do nothing;
  if found then
    if p_kind = 'save' then
      update public.buzz_videos set saves = saves + 1 where id = p_video_id;
    else
      update public.buzz_videos set plays = plays + 1 where id = p_video_id;
    end if;
  end if;
end;
$$;
revoke all on function public.record_buzz_event(uuid, text) from public;
-- Signed-in users only (guest sign-ins count); signed out it did nothing anyway.
revoke all on function public.record_buzz_event(uuid, text) from anon;
grant execute on function public.record_buzz_event(uuid, text) to authenticated;

-- ------------------------------------------------------------------
-- Weekly run log (one row per genre per run), read by the summary push.
-- ------------------------------------------------------------------
create table if not exists public.buzz_runs (
  id bigint generated always as identity primary key,
  ran_at timestamptz not null default now(),
  genre text not null,
  added integer not null default 0,
  removed integer not null default 0,
  failed integer not null default 0,
  note text not null default '',
  summarized_at timestamptz
);
alter table public.buzz_runs enable row level security; -- server-only

-- One row per push to all users (weekly job or a handpicked notify).
-- The function reads it for the daily limit: at most one per Toronto day.
create table if not exists public.buzz_pushes (
  id bigint generated always as identity primary key,
  sent_at timestamptz not null default now(),
  kind text not null check (kind in ('weekly', 'handpicked')),
  video_id uuid references public.buzz_videos (id) on delete set null,
  tokens int not null default 0,
  sent int not null default 0
);
create index if not exists buzz_pushes_sent_at on public.buzz_pushes (sent_at desc);
alter table public.buzz_pushes enable row level security; -- server-only

-- ------------------------------------------------------------------
-- Daily score (plan section 2) + handpicked expiry (section 4a).
--   saves in last 14 days x 3 + plays in last 14 days x 1
--   + 5 if added in the last 7 days (New boost)
--   + until a video has any saves or plays: log10(YouTube views per day)
--     capped at 5, so its YouTube popularity decides where it starts.
-- ------------------------------------------------------------------
create or replace function public.refresh_buzz_scores()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Handpicked videos leave on day 10.
  update public.buzz_videos
     set active = false, retired_at = now()
   where handpicked and active and expires_at is not null and expires_at <= now();

  with recent as (
    select video_id,
           count(*) filter (where kind = 'save') as s,
           count(*) filter (where kind = 'play') as p
      from public.buzz_events
     where created_at > now() - interval '14 days'
     group by video_id
  )
  update public.buzz_videos v
     set score =
           3 * coalesce(r.s, 0) + coalesce(r.p, 0)
           + case when v.added_at > now() - interval '7 days' then 5 else 0 end
           + case when coalesce(r.s, 0) + coalesce(r.p, 0) = 0 then
               least(5, log(greatest(1::double precision,
                 v.youtube_views::double precision
                 / greatest(1, extract(epoch from (now() - coalesce(v.youtube_posted_at, v.added_at))) / 86400)
               )))
             else 0 end
    from (select id from public.buzz_videos where active) a
    left join recent r on r.video_id = a.id
   where v.id = a.id;
end;
$$;
-- Only the daily schedule runs it, never the app.
revoke all on function public.refresh_buzz_scores() from public, anon, authenticated;

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Daily at 08:00 UTC (3 AM Toronto in winter): score + expiry, in SQL only.
select cron.schedule('buzz-score-daily', '0 8 * * *', $$ select public.refresh_buzz_scores(); $$);

-- The secret that lets only these schedules start the weekly job. It is
-- made here, inside the database's Vault, from random bytes: nobody types,
-- sees or copies it. The cron jobs read it from Vault; the function checks
-- it with buzz_cron_ok() (service role only).
create extension if not exists pgcrypto with schema extensions;
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'buzz_cron_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'buzz_cron_secret',
      'x-buzz-cron header for the buzz-around weekly job');
  end if;
end $$;

create or replace function public.buzz_cron_headers()
returns jsonb
language sql
stable
security definer
set search_path = public, vault
as $$
  select jsonb_build_object(
    'Content-Type', 'application/json',
    'x-buzz-cron', (select decrypted_secret from vault.decrypted_secrets where name = 'buzz_cron_secret')
  );
$$;
revoke all on function public.buzz_cron_headers() from public, anon, authenticated;

create or replace function public.buzz_cron_ok(p_secret text)
returns boolean
language sql
stable
security definer
set search_path = public, vault
as $$
  select coalesce(p_secret, '') <> '' and exists (
    select 1 from vault.decrypted_secrets
    where name = 'buzz_cron_secret' and decrypted_secret = p_secret
  );
$$;
revoke all on function public.buzz_cron_ok(text) from public, anon, authenticated;
grant execute on function public.buzz_cron_ok(text) to service_role;

-- Weekly on Thursday night, Toronto time (Harpreet, Dec 17): one genre per
-- call, 10 minutes apart (each call has to finish inside an Edge Function's
-- time limit), Friday 02:00-03:30 UTC = Thursday 9-10:30 PM Toronto in winter,
-- 10-11:30 PM in summer. Fresh finds are then ready before the one Friday
-- 5 PM notification (sent by trending-push, not here).
select cron.schedule('buzz-weekly-horror', '0 2 * * 5', $$
  select net.http_post(
    url := 'https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/buzz-around',
    headers := public.buzz_cron_headers(),
    body := '{"action":"weekly","genre":"horror"}'::jsonb,
    timeout_milliseconds := 150000
  );
$$);
select cron.schedule('buzz-weekly-comedy', '10 2 * * 5', $$
  select net.http_post(
    url := 'https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/buzz-around',
    headers := public.buzz_cron_headers(),
    body := '{"action":"weekly","genre":"comedy"}'::jsonb,
    timeout_milliseconds := 150000
  );
$$);
select cron.schedule('buzz-weekly-action', '20 2 * * 5', $$
  select net.http_post(
    url := 'https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/buzz-around',
    headers := public.buzz_cron_headers(),
    body := '{"action":"weekly","genre":"action"}'::jsonb,
    timeout_milliseconds := 150000
  );
$$);
select cron.schedule('buzz-weekly-romance', '30 2 * * 5', $$
  select net.http_post(
    url := 'https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/buzz-around',
    headers := public.buzz_cron_headers(),
    body := '{"action":"weekly","genre":"romance"}'::jsonb,
    timeout_milliseconds := 150000
  );
$$);
select cron.schedule('buzz-weekly-psych-thriller', '40 2 * * 5', $$
  select net.http_post(
    url := 'https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/buzz-around',
    headers := public.buzz_cron_headers(),
    body := '{"action":"weekly","genre":"psych_thriller"}'::jsonb,
    timeout_milliseconds := 150000
  );
$$);
select cron.schedule('buzz-weekly-scifi', '50 2 * * 5', $$
  select net.http_post(
    url := 'https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/buzz-around',
    headers := public.buzz_cron_headers(),
    body := '{"action":"weekly","genre":"scifi"}'::jsonb,
    timeout_milliseconds := 150000
  );
$$);
select cron.schedule('buzz-weekly-time-travel', '0 3 * * 5', $$
  select net.http_post(
    url := 'https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/buzz-around',
    headers := public.buzz_cron_headers(),
    body := '{"action":"weekly","genre":"time_travel"}'::jsonb,
    timeout_milliseconds := 150000
  );
$$);

select cron.schedule('buzz-weekly-mystery', '10 3 * * 5', $$
  select net.http_post(
    url := 'https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/buzz-around',
    headers := public.buzz_cron_headers(),
    body := '{"action":"weekly","genre":"mystery"}'::jsonb,
    timeout_milliseconds := 150000
  );
$$);
select cron.schedule('buzz-weekly-family', '20 3 * * 5', $$
  select net.http_post(
    url := 'https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/buzz-around',
    headers := public.buzz_cron_headers(),
    body := '{"action":"weekly","genre":"family"}'::jsonb,
    timeout_milliseconds := 150000
  );
$$);
select cron.schedule('buzz-weekly-suspense', '30 3 * * 5', $$
  select net.http_post(
    url := 'https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/buzz-around',
    headers := public.buzz_cron_headers(),
    body := '{"action":"weekly","genre":"suspense"}'::jsonb,
    timeout_milliseconds := 150000
  );
$$);

-- The weekly counts to the admin account only, Friday 14:00 UTC
-- (9 AM Toronto in winter, 10 AM in summer).
select cron.schedule('buzz-weekly-summary', '0 14 * * 5', $$
  select net.http_post(
    url := 'https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/buzz-around',
    headers := public.buzz_cron_headers(),
    body := '{"action":"summary"}'::jsonb
  );
$$);
