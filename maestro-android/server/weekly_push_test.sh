#!/usr/bin/env bash
# Friday 5 PM notification (trending-push + Fresh finds) on the throwaway
# local Supabase. Expects: API, ANON, DB, OUT, FN (trending-push URL).
# Trending titles come from the same live public charts the app uses.
set -u
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1  (got '$2', expected '$3')"; fail=$((fail+1)); fi; }
like()  { if echo "$2" | grep -Eq "$3"; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1  (got '$2', expected /$3/)"; fail=$((fail+1)); fi; }
sql() { psql "$DB" -tAq -c "$1"; }
pushes() { [ -f "$OUT/pushes.jsonl" ] && wc -l < "$OUT/pushes.jsonl" | tr -d ' ' || echo 0; }
call() { curl -s -m 120 -X POST "$FN" -H "Content-Type: application/json" -H "apikey: $ANON" -H "Authorization: Bearer $ANON" --data "$1"; }
last() { tail -1 "$OUT/pushes.jsonl" | jq -r "$1"; }
title() { sql "select title from push_titles where scenario='$1' and position=$2"; }
fresh() { for i in $(seq 1 $1); do sql "insert into buzz_videos (youtube_id, youtube_url, format, genre, title, handpicked) values ('fresh${i}AbCde','https://youtube.com/shorts/fresh${i}AbCde','short','comedy','Fresh $i',false) on conflict do nothing" >/dev/null; done; }

echo "== Schedule: Friday 5 PM Toronto all year"
check "first call 21:00 UTC Friday (5 PM in summer)" "$(sql "select schedule from cron.job where jobname='trending-push-weekly'")" "0 21 * * 5"
check "second call 22:00 UTC Friday (5 PM in winter)" "$(sql "select schedule from cron.job where jobname='trending-push-weekly-b'")" "0 22 * * 5"
check "both calls are the same request" "$(sql "select count(distinct command) from cron.job where jobname like 'trending-push-weekly%'")" "1"
check "15 titles stored (5 per case), after running the SQL twice" "$(sql "select string_agg(scenario||':'||n, ',' order by scenario) from (select scenario, count(*) n from push_titles group by 1) x")" "both:5,fresh:5,trending:5"
check "titles stored exactly as approved" "$(title both 3)" "🛋 Couch plans? We've got you"
check "app users can't read the titles table" "$(curl -s "$API/rest/v1/push_titles?select=title" -H "apikey: $ANON" -H "Authorization: Bearer $ANON" | jq -r 'if type=="array" then length else "err" end')" "0"
like "app users can't move the title counter" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/rest/v1/rpc/next_push_title" -H "apikey: $ANON" -H "Authorization: Bearer $ANON" -H "Content-Type: application/json" --data '{"p_scenario":"both"}')" "^(401|403)$"

echo "== Only the 5 PM Toronto call sends"
H=$(TZ=America/Toronto date +%H)
R=$(call '{}'); echo "  scheduled call at Toronto hour $H: $R"
if [ "$H" = "17" ]; then echo "  (it is 5 PM in Toronto now, skip this check)"; else check "scheduled call outside 5 PM sends nothing" "$(echo "$R" | jq -r '"\(.sent),\(.skipped)"')" "0,not_5pm_toronto"; fi

echo "== Both new: Trending titles and Fresh finds"
sql "delete from trending_snapshots"; sql "delete from push_title_rotation"; sql "delete from buzz_videos"
fresh 3
sql "insert into buzz_videos (youtube_id, youtube_url, format, genre, title, handpicked, expires_at) values ('handPicked1','https://youtube.com/shorts/handPicked1','short','horror','Hand',true, now() + interval '10 days')" >/dev/null
sql "insert into buzz_videos (youtube_id, youtube_url, format, genre, title, handpicked, added_at) values ('oldVideo001','https://youtube.com/shorts/oldVideo001','short','horror','Old',false, now() - interval '9 days')" >/dev/null
before=$(pushes)
R=$(call '{"now":true}'); echo "  $R"
check "case is both" "$(echo "$R" | jq -r .scenario)" "both"
check "counts only automatic videos from the last 7 days" "$(echo "$R" | jq -r .freshCount)" "3"
check "one push request reached Expo" "$(( $(pushes) - before ))" "1"
check "title is the first 'both' title" "$(last '.[0].title')" "$(title both 1)"
like "body names Trending and Fresh finds" "$(last '.[0].body')" "^.+ (\+ [0-9]+ more trending|is trending), and 3 fresh picks in Discover$"
check "tap opens Discover" "$(last '[.[].data.screen]|unique|join(",")')" "discover"
check "sent to every device once" "$(last 'length')" "$(sql "select count(distinct token) from push_tokens")"
echo "  push: $(last '.[0].title + " / " + .[0].body')"

echo "== Only Fresh finds"
before=$(pushes)
R=$(call '{"now":true}'); echo "  $R"
check "case is fresh (Trending unchanged since last week)" "$(echo "$R" | jq -r .scenario)" "fresh"
check "title is the first 'fresh' title" "$(last '.[0].title')" "$(title fresh 1)"
check "body" "$(last '.[0].body')" "3 fresh picks waiting in Discover"
check "tap opens Discover" "$(last '.[0].data.screen')" "discover"
echo "  push: $(last '.[0].title + " / " + .[0].body')"

echo "== Nothing new"
sql "update buzz_videos set added_at = now() - interval '8 days' where not handpicked"
before=$(pushes)
R=$(call '{"now":true}'); echo "  $R"
check "no notification" "$(echo "$R" | jq -r .scenario),$(( $(pushes) - before ))" "none,0"

echo "== Only Trending"
sql "update trending_snapshots set titles = '[]'::jsonb"
before=$(pushes)
R=$(call '{"now":true}'); echo "  $R"
check "case is trending" "$(echo "$R" | jq -r .scenario)" "trending"
check "title is the first 'trending' title" "$(last '.[0].title')" "$(title trending 1)"
like "body" "$(last '.[0].body')" "just hit Trending$"
check "tap opens Trending" "$(last '.[0].data.screen')" "trending"
echo "  push: $(last '.[0].title + " / " + .[0].body')"

echo "== Titles rotate week to week"
sql "update trending_snapshots set titles = '[]'::jsonb"; sql "update buzz_videos set added_at = now() where not handpicked"
R=$(call '{"now":true}')
check "second 'both' week uses title 2" "$(last '.[0].title')" "$(title both 2)"
sql "update push_title_rotation set last_position = 5 where scenario='both'"
sql "update trending_snapshots set titles = '[]'::jsonb"
R=$(call '{"now":true}')
check "after title 5 it goes back to title 1" "$(last '.[0].title')" "$(title both 1)"
sql "update push_titles set active = false where scenario='both' and position = 2"
sql "update trending_snapshots set titles = '[]'::jsonb"
R=$(call '{"now":true}')
check "a switched-off title is skipped" "$(last '.[0].title')" "$(title both 3)"
sql "update push_titles set active = true"

echo "== RESULT (weekly push): $pass passed, $fail failed"
[ "$fail" -eq 0 ]
