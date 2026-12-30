#!/bin/bash
# Test branch only: the simulator runs for one shard (main, pro, se, ipad).
R="$PWD/ios-results"; mkdir -p "$R"; F="$PWD/maestro-ios"; SUM="$R/summary-$1.txt"
pick() { xcrun simctl list devices available -j | python3 -c "import json,sys;d=json.load(sys.stdin)['devices'];c=[x for r,v in sorted(d.items()) if 'iOS' in r for x in v if x['name'].startswith(sys.argv[1])];print(c[-1]['udid'] if c else '')" "$1"; }
t() { mkdir -p "$R/$1"; if ( cd "$R/$1" && maestro --device "$UDID" test "$F/$2" --debug-output "$R/$1/debug" > "$R/$1/maestro.txt" 2>&1 ); then S=PASS; else S=FAIL; fi
  echo "$(date -u +%T) $1: $S" | tee -a "$SUM"; if [ $S = FAIL ]; then tail -25 "$R/$1/maestro.txt"; xcrun simctl io "$UDID" screenshot "$R/$1/end-screen.png"; fi; push "$1"; return 0; }
# Results reach the branch after every flow, so problems show early.
push() { D="test-results/share-guide-$GITHUB_RUN_ID"; mkdir -p "$D"; rsync -a --include='*/' --include='*.png' --include='*.txt' --exclude='*' ios-results/ "$D/"
  find "$D" -name '*.png' -path '*/debug/*' ! -path '*/takeScreenshot/*' -delete 2>/dev/null
  git config user.name "github-actions"; git config user.email "github-actions@users.noreply.github.com"
  git add -f "$D"; git commit -q -m "Share guide results $GITHUB_RUN_ID $1 [skip ci]" || return 0
  for i in 1 2 3 4 5 6; do git pull -q --rebase origin test/share-guide && git push -q origin HEAD:test/share-guide && break; sleep $((RANDOM % 6 + 2)); done; }
# Prints what the driver warm-up said, to tell a slow Mac from a real fault.
warm() { date -u +%T; maestro --device "$UDID" test "$F/guide/0-warm.yaml" > /tmp/warm.txt 2>&1 || maestro --device "$UDID" test "$F/guide/0-warm.yaml" > /tmp/warm.txt 2>&1; tail -2 /tmp/warm.txt; }
boot() { xcrun simctl boot "$UDID"; xcrun simctl bootstatus "$UDID" -b; xcrun simctl list devices | grep "$UDID" | tee -a "$SUM"; xcrun simctl spawn "$UDID" log stream --level error --predicate 'processImagePath CONTAINS "Save"' > /tmp/applog.txt 2>&1 & }
inst() { xcrun simctl install "$UDID" "$1"; }
link() { xcrun simctl terminate "$UDID" com.apple.mobilesafari 2>/dev/null; sleep 3; xcrun simctl openurl "$UDID" "movierecommender://import?sharedUrl=https%3A%2F%2Fwww.youtube.com%2Fshorts%2F$1"; }
phone() { UDID=$(pick "iPhone 17"); [ -z "$UDID" ] && UDID=$(pick "iPhone 16"); boot; }
case "$1" in
main)
  phone; inst main.app; warm; t main guide/1-first-open.yaml
  sleep 6; xcrun simctl io "$UDID" screenshot "$R/main/after-try-it.png"
  link "q6FOuBJ1wKI%3Fsi%3Dtest"; t shared guide/2-shared-back.yaml
  link enuG-w5gIKY; t other-video guide/8-other-video.yaml
  t policy guide/6-policy-first.yaml
  xcrun simctl uninstall "$UDID" com.harpreetmails.moviedeck; inst old.app; t old-version guide/4-old-version.yaml
  inst main.app; t after-update guide/5-after-update.yaml
  xcrun simctl uninstall "$UDID" com.harpreetmails.moviedeck; inst main.app; link q6FOuBJ1wKI; t first-open-by-share guide/9-first-open-by-share.yaml
  t guide-open guide/10-guide-open.yaml; link q6FOuBJ1wKI; t share-closes-guide guide/11-share-closes-guide.yaml
  inst android.app; t android-steps guide/3-look.yaml ;;
pro)
  phone; inst pro.app; warm; t iphone-pro-screens pro/screens.yaml; t iphone-give-pro pro/pro-admin-months.yaml
  xcrun simctl shutdown "$UDID"; UDID=$(pick "iPhone SE"); boot; inst pro.app; warm; t se-give-pro-again pro/pro-admin-months.yaml ;;
se|ipad)
  [ "$1" = se ] && D="iPhone SE" || D="iPad Pro 13"
  UDID=$(pick "$D")
  [ -z "$UDID" ] && UDID=$(xcrun simctl create "$1-test" "$(xcrun simctl list devicetypes | grep "$D" | tail -1 | sed -E 's/.*\((com[^)]*)\).*/\1/')")
  [ -z "$UDID" ] && { echo "$D: no simulator" | tee -a "$SUM"; exit 0; }
  boot; inst pro.app; warm
  t "$1-guide" guide/3-look.yaml; t "$1-add" guide/7-screens-on-size.yaml; t "$1-pro-screens" pro/screens.yaml; t "$1-save-dialog" pro/save-dialog.yaml; t "$1-give-pro" pro/pro-admin-months.yaml ;;
esac
cat "$SUM"
