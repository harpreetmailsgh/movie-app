#!/usr/bin/env bash
adb shell input keyevent KEYCODE_HOME; sleep 2
adb shell am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "'no link here'" -n com.harpreetmails.moviedeck/.ShareActivity
sleep 1; adb exec-out screencap -p > "$2/12f-toast.png"
