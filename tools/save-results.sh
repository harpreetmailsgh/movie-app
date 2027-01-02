#!/usr/bin/env bash
# save-results.sh <run id> <shard> <folder>: text + smaller pictures
RUN=$1; S=$2; SRC=$3; D="out/$RUN/$S"; mkdir -p "$D"
cp "$SRC/summary.txt" "$SRC/crashes.txt" "$D/" 2>/dev/null
tail -n 300 "$SRC/js-log.txt" > "$D/js-log.txt" 2>/dev/null
grep -E "FATAL|moviedeck|ReactNativeJS" "$SRC/logcat.txt" 2>/dev/null | tail -n 400 > "$D/logcat.txt"
for d in "$SRC"/*/; do n=$(basename "$d"); mkdir -p "$D/$n"; tail -n 60 "$d/maestro.txt" > "$D/$n/maestro.txt" 2>/dev/null; cp "$d/hook.txt" "$D/$n/" 2>/dev/null
  find "$d" -name "*.png" | while read -r p; do cp "$p" "$D/$n/$(basename "$p" | tr -c 'A-Za-z0-9._\n-' '_')"; done; done
exit 0
