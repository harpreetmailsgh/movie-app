-- Save My Movie: one weekly notification for Trending + Fresh finds.
-- Harpreet's decisions (Dec 17):
--  * One notification a week, Friday 5 PM Toronto, year round.
--  * It covers both new Trending titles and new Fresh finds videos; Fresh
--    finds never sends a push of its own. Nothing new -> no notification.
--  * Titles rotate: 5 per case, the next one each week, kept in
--    push_titles so they can be changed later without an app update.
-- Run AFTER trending_push.sql and buzz_around.sql, and only once the app
-- version with Discover is in the stores (the notification opens Discover).
-- Then deploy the new trending-push function.

create table if not exists public.push_titles (
  scenario text not null check (scenario in ('both', 'trending', 'fresh')),
  position integer not null check (position > 0),
  title text not null check (length(title) between 1 and 80),
  active boolean not null default true,
  primary key (scenario, position)
);
alter table public.push_titles enable row level security; -- server-only

create table if not exists public.push_title_rotation (
  scenario text primary key check (scenario in ('both', 'trending', 'fresh')),
  last_position integer not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.push_title_rotation enable row level security; -- server-only

insert into public.push_titles (scenario, position, title) values
  ('both', 1, '🍿 Get set for your weekend movies'),
  ('both', 2, '🎬 Your weekend lineup just dropped'),
  ('both', 3, '🛋 Couch plans? We''ve got you'),
  ('both', 4, '🔥 Hot this week, ready for your weekend'),
  ('both', 5, '🍿 Friday night is sorted'),
  ('trending', 1, '👀 See what everyone''s watching'),
  ('trending', 2, '🔥 This week''s most-watched just landed'),
  ('trending', 3, '📈 Trending now, before your weekend'),
  ('trending', 4, '🎬 The talk of the week'),
  ('trending', 5, '🍿 Don''t miss what''s hot this weekend'),
  ('fresh', 1, '✨ Fresh picks for your weekend'),
  ('fresh', 2, '🎥 New movie lists just in'),
  ('fresh', 3, '🍿 Need ideas for movie night?'),
  ('fresh', 4, '📺 Creators picked your weekend movies'),
  ('fresh', 5, '✨ Something new to watch this weekend')
on conflict (scenario, position) do nothing;

-- The next title for a case, and move the counter on. Wraps to the first
-- active title after the last. Server only.
create or replace function public.next_push_title(p_scenario text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  cur integer;
  t record;
begin
  insert into public.push_title_rotation (scenario) values (p_scenario) on conflict do nothing;
  select last_position into cur from public.push_title_rotation where scenario = p_scenario for update;
  select position, title into t from public.push_titles
   where scenario = p_scenario and active and position > cur order by position limit 1;
  if not found then
    select position, title into t from public.push_titles
     where scenario = p_scenario and active order by position limit 1;
  end if;
  if not found then
    return null;
  end if;
  update public.push_title_rotation set last_position = t.position, updated_at = now()
   where scenario = p_scenario;
  return t.title;
end;
$$;
revoke all on function public.next_push_title(text) from public, anon, authenticated;
grant execute on function public.next_push_title(text) to service_role;

-- Friday 5 PM Toronto all year: run at 21:00 and 22:00 UTC; the function
-- sends only on the run where it is 5 PM in Toronto (EDT or EST). The
-- second job copies the first one's call, so no key is typed here.
do $$
declare
  j bigint;
  cmd text;
begin
  select jobid, command into j, cmd from cron.job where jobname = 'trending-push-weekly';
  if j is null then
    raise notice 'trending-push-weekly not found: run trending_push.sql first';
    return;
  end if;
  perform cron.alter_job(j, schedule := '0 21 * * 5');
  if not exists (select 1 from cron.job where jobname = 'trending-push-weekly-b') then
    perform cron.schedule('trending-push-weekly-b', '0 22 * * 5', cmd);
  else
    perform cron.alter_job((select jobid from cron.job where jobname = 'trending-push-weekly-b'),
      schedule := '0 22 * * 5', command := cmd);
  end if;
end $$;
