#!/usr/bin/env bash
# Launch screen frames on a phone set to light mode, right after install.
adb shell cmd uimode night no; adb shell input keyevent KEYCODE_HOME; sleep 2
adb shell am start -n com.harpreetmails.moviedeck/.MainActivity >/dev/null &
for i in 1 2 3 4 5 6; do adb exec-out screencap -p > "$2/launch-$i.png"; done; wait
adb shell am force-stop com.harpreetmails.moviedeck
