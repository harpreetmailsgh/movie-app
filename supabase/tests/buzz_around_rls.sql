-- Local check of the Buzz Around row rules, daily score and push log.
-- Not for the live database. How to run on a scratch Postgres 15+:
--   createdb buzz_test
--   psql -d buzz_test -f supabase/tests/buzz_around_rls.sql
-- Part 1 stubs what Supabase provides (auth schema, roles, pg_cron), then
-- applies the migration with its `create extension` lines removed:
--   grep -vi "create extension" supabase/migrations/buzz_around.sql > /tmp/m.sql
-- and Part 2 runs the checks. Expected results are in the comments.
-- Part 1: Supabase stubs
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt()->>'sub','')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant execute on all functions in schema auth to anon, authenticated;
create schema cron;
create function cron.schedule(a text, b text, c text) returns bigint language sql as $$ select 1::bigint $$;
create function cron.unschedule(a text) returns boolean language sql as $$ select true $$;
grant usage on schema public to anon, authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated;
\i /tmp/m.sql

-- Part 2: checks
-- Expected: anon and a normal user see only "handpicked live" and "live auto";
-- their inserts fail with a row-level security error; an anonymous session
-- claiming the admin email is not admin; saves/plays count once per day;
-- users can't read buzz_events or buzz_pushes; the admin sees all 4 rows and
-- can insert a handpicked row only; the daily score retires the expired
-- handpicked row; buzz_admin_user_ids() is refused to users.
\pset footer off
insert into auth.users values ('00000000-0000-0000-0000-000000000001','aitbconsulting@gmail.com'),('00000000-0000-0000-0000-000000000002','someone@example.com');
insert into public.buzz_videos (id,youtube_id,youtube_url,format,genre,title,active,handpicked,expires_at,added_at,youtube_views,youtube_posted_at) values
 ('11111111-0000-0000-0000-000000000001','aaaaaaaaaaa','u','short','horror','live auto',true,false,null,now()-interval '20 days',100000,now()-interval '30 days'),
 ('11111111-0000-0000-0000-000000000002','bbbbbbbbbbb','u','long','horror','retired',false,false,null,now(),0,null),
 ('11111111-0000-0000-0000-000000000003','ccccccccccc','u','short','comedy','handpicked live',true,true,now()+interval '3 days',now()-interval '7 days',0,null),
 ('11111111-0000-0000-0000-000000000004','ddddddddddd','u','short','comedy','handpicked expired',true,true,now()-interval '1 hour',now()-interval '10 days',0,null);
-- anon (signed-out / anonymous device)
set role anon; select set_config('request.jwt.claims','{"role":"anon"}',false);
select 'anon sees' as who, title from buzz_videos order by title;
insert into buzz_videos (youtube_id,youtube_url,format,genre,title,handpicked,expires_at) values ('eeeeeeeeeee','u','short','horror','hack',true,now()+interval '10 days');
reset role;
-- anonymous user claiming admin email
set role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000002","email":"aitbconsulting@gmail.com","is_anonymous":true}',false);
select 'anon-claim is_admin' as who, is_buzz_admin();
reset role;
-- normal signed-in user
set role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000002","email":"someone@example.com","is_anonymous":false}',false);
select 'user sees' as who, title from buzz_videos order by title;
select 'user is_admin', is_buzz_admin();
insert into buzz_videos (youtube_id,youtube_url,format,genre,title,handpicked,expires_at) values ('eeeeeeeeeee','u','short','horror','hack',true,now()+interval '10 days');
update buzz_videos set title='x' where id='11111111-0000-0000-0000-000000000001';
select record_buzz_event('11111111-0000-0000-0000-000000000001','save');
select record_buzz_event('11111111-0000-0000-0000-000000000001','save');
select record_buzz_event('11111111-0000-0000-0000-000000000001','play');
select 'user reads events' as who, count(*) from buzz_events;
reset role;
-- admin
set role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000001","email":"AITBconsulting@gmail.com","is_anonymous":false}',false);
select 'admin is_admin', is_buzz_admin();
select 'admin sees' as who, count(*) from buzz_videos;
insert into buzz_videos (youtube_id,youtube_url,format,genre,title,handpicked,expires_at) values ('fffffffffff','u','short','horror','admin handpicked',true,now()+interval '10 days');
insert into buzz_videos (youtube_id,youtube_url,format,genre,title,handpicked) values ('ggggggggggg','u','short','horror','admin non-handpicked',false);
reset role;
select 'saves/plays' as who, title, saves, plays from buzz_videos where id='11111111-0000-0000-0000-000000000001';
select refresh_buzz_scores();
select 'after score' as who, title, active, round(score::numeric,2) score from buzz_videos order by title;
set role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000002","email":"someone@example.com"}',false);
select 'user calls admin ids' as who, * from buzz_admin_user_ids();
reset role;
-- (service role)
select 'service admin ids', * from buzz_admin_user_ids();
-- buzz_pushes: users cannot read the push log
set role authenticated; select set_config('request.jwt.claims','{"sub":"00000000-0000-0000-0000-000000000002","email":"someone@example.com","is_anonymous":false}',false);
select 'user reads pushes' as who, count(*) from buzz_pushes;
reset role;
insert into buzz_pushes (kind, tokens, sent) values ('weekly', 3, 3);
select 'pushes today (service)' as who, count(*) from buzz_pushes where sent > 0 and sent_at >= date_trunc('day', now());
