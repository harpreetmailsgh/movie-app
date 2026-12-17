#!/usr/bin/env bash
# Runs the iOS flows on the booted simulator; every flow runs even if one fails.
ROOT="$1"; OUT="$2"; mkdir -p "$OUT"; SUMMARY="$OUT/summary.txt"; : > "$SUMMARY"
# macOS has no `timeout`; use gtimeout if present, else perl alarm
if command -v timeout >/dev/null; then TO=timeout; elif command -v gtimeout >/dev/null; then TO=gtimeout; else TO="perl -e alarm(shift);exec(@ARGV)"; fi
FLOWS=$(ls "$ROOT"/maestro-ios/flows/*.yaml)
[ -s "$ROOT/maestro-ios/only.txt" ] && FLOWS=$(grep -v '^#' "$ROOT/maestro-ios/only.txt" | sed '/^\s*$/d' | sed "s|^|$ROOT/maestro-ios/flows/|; s|$|.yaml|")
for F in $FLOWS; do
  NAME=$(basename "$F" .yaml); D="$OUT/$NAME"; mkdir -p "$D"
  START=$(date +%s)
  ( cd "$D" && $TO 900 maestro test "$F" --debug-output "$D/debug" > "$D/maestro.txt" 2>&1 ); RC=$?
  xcrun simctl io booted screenshot "$D/end-screen.png" >/dev/null 2>&1
  R=$([ $RC -eq 0 ] && echo PASS || echo FAIL)
  [ $RC -ne 0 ] && find "$D/debug" -name "maestro.log" -exec tail -80 {} \; > "$D/maestro-debug.txt" 2>/dev/null
  echo "$NAME: $R ($(( $(date +%s)-START ))s)$( [ $RC -ne 0 ] && grep -m1 -E 'FAILED|Assertion|Error' "$D/maestro.txt" | cut -c1-160 | sed 's/^/ — /')" | tee -a "$SUMMARY"
done
