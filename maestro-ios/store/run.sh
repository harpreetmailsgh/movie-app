#!/bin/bash
# Boots each device, sets a clean status bar, runs each flow; a failing flow
# doesn't stop the next one.
ROOT="$PWD"
pick() { xcrun simctl list devices available -j | python3 -c "
import json,sys
d=json.load(sys.stdin)['devices'];want=sys.argv[1:]
c=[x for r,v in sorted(d.items(),reverse=True) if 'iOS' in r for x in v]
for w in want:
  for x in c:
    if x['name'].startswith(w): print(x['udid']); sys.exit()
" "$@"; }
IPHONE=$(pick "iPhone 17 Pro Max" "iPhone 16 Pro Max")
IPAD=$(pick "iPad Pro 13-inch" "iPad Air 13-inch")
for pair in "iphone:$IPHONE" "ipad:$IPAD"; do
  N=${pair%%:*}; U=${pair#*:}; [ -z "$U" ] && { echo "$N: no device"; continue; }
  OUT="$ROOT/out/$N"; mkdir -p "$OUT"
  xcrun simctl boot "$U"; xcrun simctl bootstatus "$U" -b
  xcrun simctl ui "$U" appearance dark
  xcrun simctl status_bar "$U" override --time "9:41" --dataNetwork wifi --wifiMode active --wifiBars 3 --cellularMode active --cellularBars 4 --batteryState charged --batteryLevel 100
  xcrun simctl install "$U" app.app
  for f in 1-watchlist 2-scan 3-discover 4-trending 5-more; do
    ( cd "$OUT" && maestro --device "$U" test "$ROOT/maestro-ios/store/$f.yaml" --debug-output "$OUT/debug-$f" > "$f.txt" 2>&1 ); RC=$?
    echo "$N $f $([ $RC -eq 0 ] && echo PASS || echo FAIL)" | tee -a "$ROOT/out/summary.txt"
    xcrun simctl io "$U" screenshot "$OUT/end-$f.png" >/dev/null 2>&1
  done
  xcrun simctl shutdown "$U"
done
exit 0
