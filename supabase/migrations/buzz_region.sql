-- Dec 28, 2026 (Harpreet, Dec 26: "the app should not show any video blocked
-- in users country"). YouTube's regionRestriction lists, saved per video by
-- the buzz-around function. null = YouTube gives no such list.
alter table public.buzz_videos
  add column if not exists region_allowed text[],
  add column if not exists region_blocked text[];
comment on column public.buzz_videos.region_allowed is
  'YouTube regionRestriction.allowed: only these ISO countries may play it (null = no allow list)';
comment on column public.buzz_videos.region_blocked is
  'YouTube regionRestriction.blocked: these ISO countries may not play it (null = none)';
