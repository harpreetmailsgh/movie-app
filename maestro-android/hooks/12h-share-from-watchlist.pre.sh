adb shell input keyevent KEYCODE_HOME; sleep 3
adb shell am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "'https://youtube.com/shorts/JeHimZxgX48'" -n com.harpreetmails.moviedeck/.ShareActivity
sleep 6; adb shell dumpsys activity activities | grep -E "Hist .*moviedeck"
