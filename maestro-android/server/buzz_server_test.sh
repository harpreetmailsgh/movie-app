#!/usr/bin/env bash
# Buzz Around server test on a throwaway local Supabase (never the live one).
# Expects: API, ANON, SERVICE, DB, OUT (stub output dir), FN (functions URL).
set -u
pass=0; fail=0
ok()  { echo "PASS  $1"; pass=$((pass+1)); }
bad() { echo "FAIL  $1  ($2)"; fail=$((fail+1)); }
check() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "got '$2', expected '$3'"; fi; }
sql() { psql "$DB" -tAq -c "$1"; }
call() { curl -s -m 120 -X POST "$FN" -H "Content-Type: application/json" -H "apikey: $ANON" -H "Authorization: Bearer $1" ${3:+-H "x-buzz-cron: $3"} --data "$2"; }
mkuser() {
  curl -s -X POST "$API/auth/v1/admin/users" -H "apikey: $SERVICE" -H "Authorization: Bearer $SERVICE" -H "Content-Type: application/json" \
    --data "{\"email\":\"$1\",\"password\":\"Test-pass-123\",\"email_confirm\":true}" | jq -r .id
}
token() {
  curl -s -X POST "$API/auth/v1/token?grant_type=password" -H "apikey: $ANON" -H "Content-Type: application/json" \
    --data "{\"email\":\"$1\",\"password\":\"Test-pass-123\"}" | jq -r .access_token
}
pushes() { [ -f "$OUT/pushes.jsonl" ] && wc -l < "$OUT/pushes.jsonl" | tr -d ' ' || echo 0; }
# The cron secret is made inside Vault by the migration; read it here only
# on this throwaway database, never printed.
CRON=$(sql "select decrypted_secret from vault.decrypted_secrets where name='buzz_cron_secret'")

ADMIN_ID=$(mkuser aitbconsulting@gmail.com); USER_ID=$(mkuser viewer@example.test); USER2_ID=$(mkuser viewer2@example.test)
ADMIN=$(token aitbconsulting@gmail.com); USER=$(token viewer@example.test)
ANONUSER=$(curl -s -X POST "$API/auth/v1/signup" -H "apikey: $ANON" -H "Content-Type: application/json" --data '{}' | jq -r .access_token)
[ -n "$ADMIN" ] && [ "$ADMIN" != null ] && ok "test accounts created" || bad "test accounts created" "no admin token"
sql "insert into public.push_tokens (user_id, token, platform) values
 ('$ADMIN_ID','ExponentPushToken[admin-test]','ios'),
 ('$USER_ID','ExponentPushToken[user-test-1]','android'),
 ('$USER2_ID','ExponentPushToken[user-test-2]','ios');"

echo "== Who may add"
check "normal user can't add" "$(call "$USER" '{"action":"add","genre":"horror","youtubeUrl":"https://youtube.com/shorts/jbYNrTUlf1U"}' | jq -r .error)" "not_admin"
check "signed-out caller can't add" "$(call "$ANON" '{"action":"add","genre":"horror","youtubeUrl":"https://youtube.com/shorts/jbYNrTUlf1U"}' | jq -r .error)" "not_admin"
if [ -n "$ANONUSER" ] && [ "$ANONUSER" != null ]; then
  check "guest (anonymous) user can't add" "$(call "$ANONUSER" '{"action":"add","genre":"horror","youtubeUrl":"https://youtube.com/shorts/jbYNrTUlf1U"}' | jq -r .error)" "not_admin"
fi
check "admin: unknown genre refused" "$(call "$ADMIN" '{"action":"add","genre":"western","youtubeUrl":"https://youtube.com/shorts/jbYNrTUlf1U"}' | jq -r .error)" "bad_genre"
check "admin: non-YouTube link refused" "$(call "$ADMIN" '{"action":"add","genre":"horror","youtubeUrl":"https://example.com/x"}' | jq -r .error)" "not_youtube"

echo "== Admin adds a Short and a long video"
R=$(call "$ADMIN" '{"action":"add","genre":"horror","youtubeUrl":"https://youtube.com/shorts/jbYNrTUlf1U?si=x"}'); echo "  add Short: $R"
check "admin adds a Short" "$(echo "$R" | jq -r .ok)" "true"
SHORT_ID=$(echo "$R" | jq -r .id)
check "add does no movie check (found on the first Save all tap)" "$(sql "select jsonb_array_length(movies) from buzz_videos where id='$SHORT_ID'")" "0"
check "Short saved as handpicked, short, active" "$(sql "select handpicked||','||format||','||active from buzz_videos where id='$SHORT_ID'")" "true,short,true"
check "Short expires in 10 days" "$(sql "select (expires_at between now()+interval '9 days 23 hours' and now()+interval '10 days 1 hour') from buzz_videos where id='$SHORT_ID'")" "t"
R=$(call "$ADMIN" '{"action":"add","genre":"horror","youtubeUrl":"https://www.youtube.com/watch?v=EEo6wzOlNyQ"}'); echo "  add long: $R"
check "admin adds a long video" "$(echo "$R" | jq -r .ok)" "true"
LONG_ID=$(echo "$R" | jq -r .id)
check "long video saved as long, handpicked" "$(sql "select format||','||handpicked from buzz_videos where id='$LONG_ID'")" "long,true"
echo "  movies saved with the long video: $(sql "select jsonb_array_length(movies) from buzz_videos where id='$LONG_ID'")"
R=$(call "$ADMIN" '{"action":"add","genre":"comedy","youtubeUrl":"https://www.youtube.com/watch?v=IvR6nJu8030"}'); echo "  add second long: $(echo "$R" | jq -c '{ok,movies,error,reason}')"

echo "== Save all tap: movies found once, then kept"
T0=$(date +%s); R=$(call "$USER" "{\"action\":\"movies\",\"videoId\":\"$SHORT_ID\"}"); T1=$(date +%s)
echo "  first tap ($((T1-T0)) s): $(echo "$R" | jq -c '{ok,error,n:(.movies|length?)}')"
check "first Save all tap finds the movies" "$(echo "$R" | jq -r '.ok and ((.movies|length) >= 1)')" "true"
N1=$(echo "$R" | jq -r '.movies|length')
check "movie list kept on the video" "$(sql "select jsonb_array_length(movies) from buzz_videos where id='$SHORT_ID'")" "$N1"
echo "  first movie: $(echo "$R" | jq -c '.movies[0]|{title,year,tmdbID}')"
T0=$(date +%s); R=$(call "$ANON" "{\"action\":\"movies\",\"videoId\":\"$SHORT_ID\"}"); T1=$(date +%s)
check "second tap (signed out) gets the kept list" "$(echo "$R" | jq -r '.movies|length')" "$N1"
[ $((T1-T0)) -le 5 ] && ok "second tap is instant ($((T1-T0)) s)" || bad "second tap is instant" "$((T1-T0)) s"
check "Save all with a bad id is refused" "$(call "$USER" '{"action":"movies","videoId":"nope"}' | jq -r .error)" "no_video"
check "Save all with an unknown id is refused" "$(call "$USER" '{"action":"movies","videoId":"00000000-0000-0000-0000-000000000000"}' | jq -r .error)" "no_video"

echo "== Handpicked limit (10 per genre), duplicates and Delete"
check "same video again is refused" "$(call "$ADMIN" '{"action":"add","genre":"horror","youtubeUrl":"https://youtube.com/shorts/jbYNrTUlf1U"}' | jq -r .error)" "already_added"
check "language column saved (empty without a YouTube key)" "$(sql "select coalesce(language,'null') from buzz_videos where id='$SHORT_ID'")" ""
for i in 1 2 3 4 5 6 7 8; do
  sql "insert into buzz_videos (youtube_id, youtube_url, format, genre, title, handpicked, expires_at) values ('fakeHpick0$i','https://youtube.com/shorts/fakeHpick0$i','short','horror','Test handpicked $i',true, now()+interval '10 days')"
done
check "horror now has 10 handpicked" "$(sql "select count(*) from buzz_videos where genre='horror' and handpicked and active")" "10"
R=$(call "$ADMIN" '{"action":"add","genre":"horror","youtubeUrl":"https://youtube.com/shorts/JeHimZxgX48"}'); echo "  11th add: $R"
check "11th handpicked is refused" "$(echo "$R" | jq -r '"\(.error),\(.limit)"')" "handpicked_full,10"
check "other genres still take adds (comedy not full)" "$(sql "select count(*) < 10 from buzz_videos where genre='comedy' and handpicked and active")" "t"
FAKE_ID=$(sql "select id from buzz_videos where youtube_id='fakeHpick01'")
check "normal user can't delete" "$(call "$USER" "{\"action\":\"remove\",\"videoId\":\"$FAKE_ID\"}" | jq -r .error)" "not_admin"
check "delete with a bad id is refused" "$(call "$ADMIN" '{"action":"remove","videoId":"nope"}' | jq -r .error)" "no_video"
check "admin deletes a handpicked video" "$(call "$ADMIN" "{\"action\":\"remove\",\"videoId\":\"$FAKE_ID\"}" | jq -r .ok)" "true"
check "deleted video is off for users" "$(sql "select active||','||(retired_at is not null) from buzz_videos where id='$FAKE_ID'")" "false,true"
check "deleting it twice says no_video" "$(call "$ADMIN" "{\"action\":\"remove\",\"videoId\":\"$FAKE_ID\"}" | jq -r .error)" "no_video"
check "a slot is free again (9 of 10)" "$(sql "select count(*) from buzz_videos where genre='horror' and handpicked and active")" "9"
sql "update buzz_videos set active=false, retired_at=now() where youtube_id like 'fakeHpick0%'"

echo "== Every app user sees new videos right away (read rules)"
rest() { curl -s "$API/rest/v1/buzz_videos?select=id&order=added_at.desc" -H "apikey: $ANON" -H "Authorization: Bearer $1" | jq -r 'length'; }
check "signed-out read sees both" "$(rest "$ANON" | tr -d ' ')" "$(sql "select count(*) from buzz_videos where active")"
check "normal user read sees both" "$(rest "$USER")" "$(sql "select count(*) from buzz_videos where active")"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/rest/v1/buzz_videos" -H "apikey: $ANON" -H "Authorization: Bearer $USER" -H "Content-Type: application/json" --data '{"youtube_id":"abcdefghijk","genre":"horror","title":"x"}')
[ "$C" -ge 400 ] && ok "normal user can't insert a video (HTTP $C)" || bad "normal user can't insert" "HTTP $C"
C=$(curl -s -o /dev/null -w '%{http_code}' "$API/rest/v1/buzz_pushes?select=id" -H "apikey: $ANON" -H "Authorization: Bearer $USER")
check "normal user can't read push log rows" "$(curl -s "$API/rest/v1/buzz_pushes?select=id" -H "apikey: $ANON" -H "Authorization: Bearer $USER" | jq -r 'if type=="array" then length else "err" end')" "0"

echo "== Notification after a manual add"
check "normal user can't send" "$(call "$USER" "{\"action\":\"notify\",\"videoId\":\"$SHORT_ID\"}" | jq -r .error)" "not_admin"
before=$(pushes)
R=$(call "$ADMIN" "{\"action\":\"notify\",\"videoId\":\"$SHORT_ID\"}"); echo "  notify Yes: $R"
check "admin Yes sends to all 3 devices" "$(echo "$R" | jq -r '"\(.ok),\(.sent),\(.capped)"')" "true,3,false"
check "one push request reached Expo" "$(( $(pushes) - before ))" "1"
check "push opens Discover" "$(tail -1 "$OUT/pushes.jsonl" | jq -r '[.[].data.screen]|unique|join(",")')" "discover"
echo "  push text: $(tail -1 "$OUT/pushes.jsonl" | jq -r '.[0].title + " / " + .[0].body')"
before=$(pushes)
R=$(call "$ADMIN" "{\"action\":\"notify\",\"videoId\":\"$LONG_ID\"}"); echo "  second Yes same day: $R"
check "second Yes same day is skipped (daily limit)" "$(echo "$R" | jq -r '"\(.sent),\(.capped)"')" "0,true"
check "nothing reached Expo for the skipped one" "$(( $(pushes) - before ))" "0"

echo "== Weekly summary"
check "summary without the secret is refused" "$(call "$ANON" '{"action":"summary"}' | jq -r .error)" "forbidden"
check "summary with a wrong secret is refused" "$(call "$ANON" '{"action":"summary"}' wrong | jq -r .error)" "forbidden"
sql "insert into buzz_runs (genre, added, removed, failed) values ('horror',2,1,0)"
sql "delete from buzz_pushes"
before=$(pushes)
R=$(call "$ANON" '{"action":"summary"}' "$CRON"); echo "  summary: $R"
check "admin gets the weekly summary" "$(echo "$R" | jq -r .adminSent)" "1"
check "summary reaches the admin's device only" "$(tail -1 "$OUT/pushes.jsonl" | jq -r '[.[].to]|join(",")')" "ExponentPushToken[admin-test]"
check "summary sends users nothing (they hear on Friday 5 PM)" "$(( $(pushes) - before )),$(sql "select count(*) from buzz_pushes")" "1,0"
echo "  admin summary text: $(tail -1 "$OUT/pushes.jsonl" | jq -r '.[0].title + " / " + .[0].body')"
R=$(call "$ANON" '{"action":"weekly","genre":"horror"}' "$CRON"); echo "  weekly with no YouTube key: $R"
echo "$R" | jq -e '.ok==true and (.failed>=0)' >/dev/null && ok "weekly job without a YouTube key ends cleanly" || bad "weekly without key" "$R"

echo "== Admin Pull Fresh finds button"
check "normal user can't pull" "$(call "$USER" '{"action":"pull","genre":"horror"}' | jq -r .error)" "not_admin"
check "signed-out caller can't pull" "$(call "$ANON" '{"action":"pull","genre":"horror"}' | jq -r .error)" "not_admin"
check "admin pull with unknown genre refused" "$(call "$ADMIN" '{"action":"pull","genre":"western"}' | jq -r .error)" "bad_genre"
RUNS0=$(sql "select count(*) from buzz_runs where genre='comedy'")
R=$(call "$ADMIN" '{"action":"pull","genre":"comedy"}'); echo "  admin pull comedy (no YouTube key): $R"
check "admin pull runs the weekly search for that genre" "$(echo "$R" | jq -r '"\(.ok),\(.genre)"')" "true,comedy"
check "admin pull is logged like a weekly run" "$(sql "select count(*) from buzz_runs where genre='comedy'")" "$((RUNS0 + 1))"

echo "== Handpicked expiry after 10 days"
sql "update buzz_videos set expires_at = now() - interval '1 minute' where id='$SHORT_ID'"
check "expired video hidden from users right away" "$(curl -s "$API/rest/v1/buzz_videos?select=id&id=eq.$SHORT_ID" -H "apikey: $ANON" -H "Authorization: Bearer $USER" | jq -r length)" "0"
sql "select public.refresh_buzz_scores()" >/dev/null
check "daily job turns the expired video off" "$(sql "select active from buzz_videos where id='$SHORT_ID'")" "f"
check "long video still shows" "$(curl -s "$API/rest/v1/buzz_videos?select=id&id=eq.$LONG_ID" -H "apikey: $ANON" -H "Authorization: Bearer $USER" | jq -r length)" "1"

echo "== Schedules"
echo "  $(sql "select string_agg(jobname||' '||schedule, '; ' order by jobname) from cron.job where jobname like 'buzz%'")"
check "12 Buzz schedules exist (daily score, 10 genres, summary)" "$(sql "select count(*) from cron.job where jobname like 'buzz%'")" "12"
check "10 genre runs on Thursday night Toronto (Fri 02:00-03:30 UTC)" "$(sql "select count(*) from cron.job where jobname like 'buzz-weekly-%' and jobname <> 'buzz-weekly-summary' and schedule ~ '^[0-9]+ [23] \* \* 5$'")" "10"
check "admin summary Friday 14:00 UTC" "$(sql "select schedule from cron.job where jobname='buzz-weekly-summary'")" "0 14 * * 5"
check "one cron secret in Vault after running the SQL twice" "$(sql "select count(*) from vault.secrets where name='buzz_cron_secret'")" "1"
check "cron secret is long and random" "$(sql "select length(decrypted_secret) from vault.decrypted_secrets where name='buzz_cron_secret'")" "64"
check "secret is not written in any schedule" "$(sql "select count(*) from cron.job c, vault.decrypted_secrets v where v.name='buzz_cron_secret' and position(v.decrypted_secret in c.command) > 0")" "0"
check "schedules send the Vault secret" "$(sql "select (public.buzz_cron_headers()->>'x-buzz-cron') = decrypted_secret from vault.decrypted_secrets where name='buzz_cron_secret'")" "t"
check "app users can't read the cron headers" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/rest/v1/rpc/buzz_cron_headers" -H "apikey: $ANON" -H "Authorization: Bearer $USER" -H "Content-Type: application/json" --data '{}')" "403"
check "app users can't test cron secrets" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/rest/v1/rpc/buzz_cron_ok" -H "apikey: $ANON" -H "Authorization: Bearer $USER" -H "Content-Type: application/json" --data '{"p_secret":"x"}')" "403"
rpc_code() { curl -s -o /dev/null -w '%{http_code}' -X POST "$API/rest/v1/rpc/$2" -H "apikey: $ANON" -H "Authorization: Bearer $1" -H "Content-Type: application/json" --data "$3"; }
check "signed-out caller can't run the score refresh" "$(rpc_code "$ANON" refresh_buzz_scores '{}')" "401"
check "signed-in user can't run the score refresh" "$(rpc_code "$USER" refresh_buzz_scores '{}')" "403"
check "signed-out caller can't record a save or play" "$(rpc_code "$ANON" record_buzz_event "{\"p_video_id\":\"$LONG_ID\",\"p_kind\":\"play\"}")" "401"
C=$(rpc_code "$USER" record_buzz_event "{\"p_video_id\":\"$LONG_ID\",\"p_kind\":\"play\"}")
check "signed-in user can still record a play" "$(case $C in 200|204) echo ok;; *) echo "$C";; esac)" "ok"
check "the play is on record" "$(sql "select count(*) > 0 from buzz_events where video_id='$LONG_ID' and kind='play'")" "t"
psql "$DB" -v ON_ERROR_STOP=1 -q -f "$(dirname "$0")/../../supabase/migrations/buzz_lockdown.sql" && ok "buzz_lockdown.sql runs on top (twice)" && psql "$DB" -v ON_ERROR_STOP=1 -q -f "$(dirname "$0")/../../supabase/migrations/buzz_lockdown.sql"
check "is_buzz_admin still answers signed-out callers (false)" "$(curl -s -X POST "$API/rest/v1/rpc/is_buzz_admin" -H "apikey: $ANON" -H "Authorization: Bearer $ANON" -H "Content-Type: application/json" --data '{}')" "false"
check "time travel genre accepted by the table" "$(sql "insert into buzz_videos (youtube_id, youtube_url, format, genre, title) values ('fakeTimeTr1','https://youtube.com/shorts/fakeTimeTr1','short','time_travel','Time travel test') returning genre")" "time_travel"
check "unknown genre still refused by the table" "$(sql "insert into buzz_videos (youtube_id, youtube_url, format, genre, title) values ('fakeWestern','https://youtube.com/shorts/fakeWestern','short','western','x') returning genre" 2>/dev/null || echo refused)" "refused"
R=$(call "$ANON" '{"action":"weekly","genre":"time_travel"}' "$CRON"); echo "  weekly time travel with no YouTube key: $R"
echo "$R" | jq -e '.ok==true' >/dev/null && ok "weekly job accepts time_travel" || bad "weekly time_travel" "$R"
for g in mystery family suspense; do
  check "$g genre accepted by the table" "$(sql "insert into buzz_videos (youtube_id, youtube_url, format, genre, title) values ('$(printf 'fk%-9.9s' "$g" | tr ' ' 0)','https://youtube.com/shorts/x$g','short','$g','$g test') returning genre")" "$g"
  R=$(call "$ANON" "{\"action\":\"weekly\",\"genre\":\"$g\"}" "$CRON")
  echo "$R" | jq -e '.ok==true' >/dev/null && ok "weekly job accepts $g" || bad "weekly $g" "$R"
done

echo "== RESULT: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
