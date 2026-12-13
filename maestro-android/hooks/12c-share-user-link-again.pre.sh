#!/usr/bin/env bash
# Fresh start, then share Harpreet's Shorts link the way the YouTube app does:
# ACTION_SEND text/plain with the bare link as EXTRA_TEXT and the video title
# as EXTRA_SUBJECT. Then record what the app was handed.
ROOT="$1"; DIR="$2"
LINK='https://youtube.com/shorts/jbYNrTUlf1U?si=8tj47kQP2aCKXqzC'
( cd "$DIR" && maestro test "$ROOT/maestro-android/shared/fresh.yaml" ) || echo "fresh start failed"
adb shell input keyevent KEYCODE_HOME
sleep 2
SINCE="$(adb shell date '+%m-%d %H:%M:%S.000' | tr -d '\r')"
echo "Shared EXTRA_TEXT: $LINK"
adb shell am start -a android.intent.action.SEND -t text/plain \
  --es android.intent.extra.TEXT "\"$LINK\"" \
  --es android.intent.extra.SUBJECT "\"Shared from YouTube\"" \
  -n com.harpreetmails.moviedeck/.ShareActivity
echo "am start exit $?"
sleep 4
echo "--- activity starts since share (ShareActivity -> deep link):"
adb logcat -d -v time -T "$SINCE" | grep -iE "START u0|movierecommender|sharedUrl" | cut -c1-400
echo "--- deep link the app's task was opened with:"
adb shell dumpsys activity activities | grep -iE "movierecommender|sharedUrl|dat=" | head -10
