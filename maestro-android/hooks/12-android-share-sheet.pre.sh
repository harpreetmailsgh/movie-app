#!/usr/bin/env bash
# Very first open of the app is a share from YouTube (app not running).
ROOT="$1"; DIR="$2"
adb shell cmd package query-activities --brief -a android.intent.action.SEND -t text/plain | grep -i moviedeck || echo "Save My Movie NOT offered"
( cd "$DIR" && maestro test "$ROOT/maestro-android/shared/fresh.yaml" ) || echo "fresh start failed"
adb shell am force-stop com.harpreetmails.moviedeck; adb shell input keyevent KEYCODE_HOME; sleep 2
adb shell am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "'Check this out https://youtube.com/shorts/jbYNrTUlf1U'" -n com.harpreetmails.moviedeck/.ShareActivity
