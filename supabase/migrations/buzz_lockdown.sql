-- Dec 19: close two Supabase security warnings on Discover functions.
-- Safe to run more than once. Changes who may call them, nothing else.
-- refresh_buzz_scores: only the daily schedule (runs as the database owner).
revoke all on function public.refresh_buzz_scores() from public, anon, authenticated;
-- record_buzz_event: signed-in users only (guest sign-ins count as signed in).
revoke all on function public.record_buzz_event(uuid, text) from public, anon;
grant execute on function public.record_buzz_event(uuid, text) to authenticated;
