#!/usr/bin/env bash
# Runs every flow in maestro-android/flows on the running emulator.
# A failed flow does not stop the run. Results go to test-results/.
set +e
ROOT="$(pwd)"
OUT="$ROOT/test-results"
APP=com.harpreetmails.moviedeck
rm -rf "$OUT"; mkdir -p "$OUT"
SUMMARY="$OUT/summary.txt"
: > "$SUMMARY"

adb wait-for-device
for i in $(seq 1 120); do
  [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ] && break
  sleep 5
done
for i in $(seq 1 40); do
  [ -n "$(adb shell pm path android 2>/dev/null | tr -d '\r')" ] && break
  sleep 10
done
adb shell getprop ro.build.version.release > "$OUT/device.txt"
adb shell getprop ro.product.model >> "$OUT/device.txt"
adb shell wm size >> "$OUT/device.txt"

adb logcat -c
adb logcat -v time > "$OUT/logcat.txt" 2>&1 &
LOGCAT_PID=$!
# Host memory / emulator process size every 30s (the emulator has been
# disappearing ~11 min into a run).
( while true; do
    echo "$(date -u +%T) $(free -m | awk 'NR==2{print "used="$3"MB free="$4"MB avail="$7"MB"}') qemu_rss_mb=$(ps -C qemu-system-x86_64 -o rss= 2>/dev/null | awk '{s+=$1} END{print int(s/1024)}') app_pss=$(adb shell dumpsys meminfo com.harpreetmails.moviedeck 2>/dev/null | grep -m1 'TOTAL PSS' | tr -s ' ' | cut -c1-60)"
    sleep 30
  done ) > "$OUT/host-mem.txt" 2>&1 &
MEM_PID=$!

# A copy signed with a different key may be in the cached emulator image; remove it first.
adb uninstall com.harpreetmails.moviedeck >/dev/null 2>&1 || true
timeout 300 adb install -r "$ROOT/app.apk" > "$OUT/install.txt" 2>&1
INSTALL_EXIT=$?
echo "BUILD+INSTALL: $([ $INSTALL_EXIT -eq 0 ] && echo PASS || echo FAIL) (adb install exit $INSTALL_EXIT)" | tee -a "$SUMMARY"
if [ $INSTALL_EXIT -ne 0 ]; then cat "$OUT/install.txt"; kill $LOGCAT_PID; exit 1; fi
adb shell dumpsys package $APP | grep -E "versionName|targetSdk|minSdk" > "$OUT/package.txt"
# Let the package manager settle after install.
sleep 20
# Hide system "isn't responding" dialogs (e.g. Pixel Launcher on a slow
# emulator); they are not from this app but cover the screen.
adb shell settings put global hide_error_dialogs 1
adb shell settings put secure anr_show_background 0

FAILS=0
FLOWS=""; for n in $SHARD_FLOWS; do FLOWS="$FLOWS $(ls "$ROOT"/maestro-android/flows/$n-*.yaml)"; done
[ "$NAV" = three ] && adb shell cmd overlay enable com.android.internal.systemui.navbar.threebutton
adb shell cmd uimode night no
sleep 5
for FLOW in $FLOWS; do
  NAME="$(basename "$FLOW" .yaml)"
  DIR="$OUT/$NAME"
  mkdir -p "$DIR"
  HOOK="$ROOT/maestro-android/hooks/$NAME.pre.sh"
  if [ -f "$HOOK" ]; then bash "$HOOK" "$ROOT" "$DIR" > "$DIR/hook.txt" 2>&1; fi
  adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS > /dev/null 2>&1
  START=$(date +%s)
  echo "=== $NAME start $(date -u +%T)"
  ( cd "$DIR" && timeout 1500 maestro test --test-output-dir "$DIR" "$FLOW" ) > "$DIR/maestro.txt" 2>&1
  RC=$?
  # One retry for Maestro driver start-up problems only (not app failures).
  if [ $RC -ne 0 ] && grep -qiE "Unable to launch app|io exception|UNAVAILABLE|driver" "$DIR/maestro.txt" && ! grep -q "Assertion is false" "$DIR/maestro.txt"; then
    echo "--- retry (driver) ---" >> "$DIR/maestro.txt"
    ( cd "$DIR" && timeout 1500 maestro test --test-output-dir "$DIR" "$FLOW" ) >> "$DIR/maestro.txt" 2>&1
    RC=$?
  fi
  adb exec-out screencap -p > "$DIR/end-screen.png"
  SECS=$(( $(date +%s) - START ))
  if [ $RC -eq 0 ]; then
    echo "$NAME: PASS (${SECS}s)" | tee -a "$SUMMARY"
  else
    FAILS=$((FAILS+1))
    REASON=$(grep -E "Assertion is false|Element not found|FAILED|Error|Timeout|timed out" "$DIR/maestro.txt" | grep -v "^\s*$" | tail -n 2 | tr '\n' ' ' | cut -c1-300)
    echo "$NAME: FAIL (${SECS}s) $REASON" | tee -a "$SUMMARY"
  fi
done

kill $LOGCAT_PID 2>/dev/null
kill $MEM_PID 2>/dev/null
sudo dmesg 2>/dev/null | grep -iE "killed process|out of memory|oom|qemu" | tail -n 50 > "$OUT/oom.txt"
CRASHES=$(grep -c "FATAL EXCEPTION" "$OUT/logcat.txt")
ANRS=$(grep -c "ANR in $APP" "$OUT/logcat.txt")
JSERR=$(grep -cE "ReactNativeJS.*(Error|Unhandled)" "$OUT/logcat.txt")
echo "CRASHES (FATAL EXCEPTION in logcat): $CRASHES" | tee -a "$SUMMARY"
echo "ANRs for $APP: $ANRS" | tee -a "$SUMMARY"
echo "React Native JS error lines: $JSERR" | tee -a "$SUMMARY"
grep -A30 "FATAL EXCEPTION" "$OUT/logcat.txt" > "$OUT/crashes.txt"
grep -E "ReactNativeJS" "$OUT/logcat.txt" > "$OUT/js-log.txt"
cat "$OUT/device.txt" "$OUT/package.txt" >> "$SUMMARY"
[ -n "$GITHUB_STEP_SUMMARY" ] && { echo '```'; cat "$SUMMARY"; echo '```'; } >> "$GITHUB_STEP_SUMMARY"
exit 0
