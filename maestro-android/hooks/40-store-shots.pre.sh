# A clean status bar for the store pictures (Android's own demo mode).
adb shell settings put global sysui_demo_allowed 1
B="adb shell am broadcast -a com.android.systemui.demo -e command"
$B enter; $B clock -e hhmm 0941; $B battery -e level 100 -e plugged false
$B network -e wifi show -e level 4 -e fully true; $B network -e mobile hide; $B notifications -e visible false
