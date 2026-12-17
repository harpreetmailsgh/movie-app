#!/usr/bin/env bash
# Second pass: the function served WITHOUT BUZZ_USER_PUSH (the live default
# until Discover ships). A handpicked "notify" must reach no user.
# Expects: API, ANON, DB, OUT, FN. Reuses the accounts from the first pass.
set -u
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1  (got '$2', expected '$3')"; fail=$((fail+1)); fi; }
sql() { psql "$DB" -tAq -c "$1"; }
pushes() { [ -f "$OUT/pushes.jsonl" ] && wc -l < "$OUT/pushes.jsonl" | tr -d ' ' || echo 0; }
ADMIN=$(curl -s -X POST "$API/auth/v1/token?grant_type=password" -H "apikey: $ANON" -H "Content-Type: application/json" \
  --data '{"email":"aitbconsulting@gmail.com","password":"Test-pass-123"}' | jq -r .access_token)
VID=$(sql "insert into buzz_videos (youtube_id, youtube_url, format, genre, title, handpicked, active) values ('pushOffTest','https://youtube.com/shorts/pushOffTest','short','comedy','Push off test',true,true) returning id" | head -1)
sql "delete from buzz_pushes"
before=$(pushes)
R=$(curl -s -m 60 -X POST "$FN" -H "Content-Type: application/json" -H "apikey: $ANON" -H "Authorization: Bearer $ADMIN" --data "{\"action\":\"notify\",\"videoId\":\"$VID\"}")
echo "  notify with user pushes off: $R"
check "notify answers that user pushes are off" "$(echo "$R" | jq -r '"\(.ok),\(.sent),\(.off)"')" "true,0,true"
check "nothing reached Expo" "$(( $(pushes) - before ))" "0"
check "nothing logged as sent" "$(sql "select count(*) from buzz_pushes")" "0"
echo "== RESULT (pushes off): $pass passed, $fail failed"
[ "$fail" -eq 0 ]
