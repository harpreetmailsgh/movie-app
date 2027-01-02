#!/usr/bin/env bash
# Runs right after 12-android-share-sheet: app in the background, share again.
adb shell input keyevent KEYCODE_HOME; sleep 3
adb shell am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "'https://youtube.com/shorts/q6FOuBJ1wKI?si=abc'" -n com.harpreetmails.moviedeck/.ShareActivity
sleep 6
echo "--- copies of MainActivity (must be 1):"; adb shell dumpsys activity activities | grep -E "Hist .*moviedeck" 
