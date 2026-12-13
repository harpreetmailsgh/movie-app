#!/usr/bin/env bash
# Fresh start, then share a YouTube link to the app the way the Android
# share sheet does (ACTION_SEND text/plain to the app's ShareActivity).
ROOT="$1"; DIR="$2"
echo "Apps offered in the share sheet for text/plain:"
adb shell cmd package query-activities --brief -a android.intent.action.SEND -t text/plain | grep -i moviedeck || echo "Save My Movie NOT offered"
( cd "$DIR" && maestro test "$ROOT/maestro-android/shared/fresh.yaml" ) || echo "fresh start failed"
adb shell input keyevent KEYCODE_HOME
sleep 2
adb shell am start -a android.intent.action.SEND -t text/plain \
  --es android.intent.extra.TEXT "'Check this out https://youtube.com/shorts/jbYNrTUlf1U'" \
  -n com.harpreetmails.moviedeck/.ShareActivity
echo "am start exit $?"
