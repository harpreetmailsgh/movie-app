-- Save My Movie: saved Gemini movie lists + main-model quota skip
-- (Harpreet's Gemini-saving rules, Dec 18-19 2026).
--
-- ALREADY APPLIED to the live project on Dec 19 2026 (migration
-- "gemini_cache_saved_lists"). This file is the record; re-running it is
-- safe except cron.schedule, which would add a second job with the same
-- name — skip that last line if the job already exists:
--   select jobname from cron.job where jobname = 'gemini-cache-cleanup-daily';
--
-- Written only by the gemini-titles edge function (service role); no
-- client access. Rows:
--   video:<youtube id>  Gemini's answer for that video, reused by every
--                       user and caller (app import, process-queue,
--                       Discover Save all) without calling Gemini.
--   state:main_quota    the main model's daily quota is used up until
--                       expires_at (midnight Pacific): scans skip it.
create table if not exists public.gemini_cache (
  key text primary key,                 -- 'video:<youtube id>' or 'state:main_quota'
  youtube_id text,
  titles text,                          -- Gemini's answer, one title per line
  hits integer not null default 0,      -- times reused without Gemini
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at timestamptz not null       -- 7 days after last use (video) / quota reset (state)
);
alter table public.gemini_cache enable row level security;
revoke all on public.gemini_cache from anon, authenticated;
create index if not exists gemini_cache_expires_at_idx on public.gemini_cache (expires_at);

-- Daily cleanup:
--  * a manual-import list goes 7 days after its last use (expires_at),
--    unless its video is still in Discover or left Discover under 7 days ago;
--  * a Discover video's list (buzz_videos.movies) is cleared 7 days after
--    the video leaves Discover (retired, or handpicked expiry passed);
--  * an ended quota skip is removed.
create or replace function public.cleanup_gemini_cache()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lists integer;
  v_states integer;
  v_discover integer;
begin
  delete from public.gemini_cache c
  where c.key like 'state:%' and c.expires_at < now();
  get diagnostics v_states = row_count;

  delete from public.gemini_cache c
  where c.key like 'video:%'
    and c.expires_at < now()
    and not exists (
      select 1 from public.buzz_videos b
      where b.youtube_id = c.youtube_id
        and (
          (b.active and (b.expires_at is null or b.expires_at > now()))           -- still in Discover
          or coalesce(b.retired_at, b.expires_at) > now() - interval '7 days'     -- left under 7 days ago
        )
    );
  get diagnostics v_lists = row_count;

  update public.buzz_videos b
  set movies = '[]'::jsonb
  where jsonb_array_length(coalesce(b.movies, '[]'::jsonb)) > 0
    and (
      (not b.active and b.retired_at < now() - interval '7 days')
      or (b.expires_at is not null and b.expires_at < now() - interval '7 days')
    );
  get diagnostics v_discover = row_count;

  return jsonb_build_object('lists_deleted', v_lists, 'states_deleted', v_states, 'discover_lists_cleared', v_discover);
end;
$$;
revoke all on function public.cleanup_gemini_cache() from public, anon, authenticated;

-- 9:30 UTC = 4:30 AM Toronto (EST).
select cron.schedule('gemini-cache-cleanup-daily', '30 9 * * *', $$ select public.cleanup_gemini_cache(); $$);
