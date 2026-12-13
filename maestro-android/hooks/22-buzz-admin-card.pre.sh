#!/usr/bin/env bash
# Fresh start, then open the share link the way a share does, with the
# test-only flag that shows the admin card (honoured only in emulator
# builds with EXPO_PUBLIC_BUZZ_FIXTURE=1).
ROOT="$1"; DIR="$2"
( cd "$DIR" && maestro test "$ROOT/maestro-android/shared/fresh.yaml" ) || echo "fresh start failed"
adb shell am start -a android.intent.action.VIEW \
  -d "'movierecommender://import?sharedUrl=https%3A%2F%2Fyoutube.com%2Fshorts%2FJeHimZxgX48&buzzAdminTest=1'" \
  com.harpreetmails.moviedeck
echo "am start exit $?"
