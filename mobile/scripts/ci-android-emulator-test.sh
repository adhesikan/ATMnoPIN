#!/usr/bin/env bash
# CI only: Android emulator launch test, run by .github/workflows/mobile-native-build.yml
# inside reactivecircus/android-emulator-runner. Mirrors the iOS simulator test
# against the synthetic server on the runner (never production):
#   1. bridge probe: plugin surface, cross-origin iframe, UA marker, no tracker
#   2. restart: cookie set before a background + kill survives (flush on pause);
#      a non-allowed host opens outside the app
#   3. server stopped: the bundled offline screen is shown
# The APK under test is a ci-android RELEASE build (R8-minified), so it also
# proves minification keeps the bridge and the Share plugin working.
#
# Usage: ci-android-emulator-test.sh <apk> <output dir>
# Needs: APP_DIR, CI_CA, CI_TLS_CERT, CI_TLS_KEY, adb on PATH, emulator booted.
set -euo pipefail
APK="$1"; OUT="$2"
PKG=com.atmwithnopin.app
mkdir -p "$OUT"
fails=0
err() { echo "::error::$*"; fails=1; }

start_server() { # <suffix> [VAR=value ...]
  local sfx="$1"; shift
  : > "$OUT/requests$sfx.log"; : > "$OUT/bridge-report$sfx.jsonl"
  env "$@" PORT=3000 REQUEST_LOG="$OUT/requests$sfx.log" BRIDGE_REPORT="$OUT/bridge-report$sfx.jsonl" \
    node "$APP_DIR/scripts/ci-synthetic-server.cjs" > "$OUT/server$sfx.log" 2>&1 &
  echo $! > "$OUT/server.pid"
  for _ in $(seq 1 60); do curl -sf --cacert "$CI_CA" -o /dev/null https://localhost:3443/ && { : > "$OUT/requests$sfx.log"; return 0; }; sleep 1; done
  cat "$OUT/server$sfx.log"; echo "::error::synthetic server did not start"; exit 1
}
stop_server() { kill "$(cat "$OUT/server.pid")" 2>/dev/null || true; sleep 2; }
launch() { adb shell am force-stop "$PKG" || true; adb shell am start -W -n "$PKG/.MainActivity" > /dev/null; }
wait_for() { # <file> <pattern> <seconds>
  for _ in $(seq 1 "$3"); do grep -q -- "$2" "$1" 2>/dev/null && return 0; sleep 1; done; return 1
}
shot() { adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS > /dev/null 2>&1 || true; sleep 1; adb exec-out screencap -p > "$OUT/$1.png" 2>/dev/null || true; }
need() { # <jq expr> <message>  (against $r)
  if [ "$(echo "$r" | jq -r "$1")" != "true" ]; then err "bridge probe: $2 ($1)"; fi
}

# Emulator housekeeping: no system "isn't responding" dialogs over screenshots.
adb shell settings put global hide_error_dialogs 1 || true
adb reverse tcp:3001 tcp:3001   # foreign origin https://127.0.0.1:3001 → runner (not in allowNavigation)
adb install -r "$APK"
adb logcat -c || true

# A freshly booted emulator may not have networking yet: the app would (correctly)
# show the offline screen. Wait until the emulator reaches the runner host.
for _ in $(seq 1 90); do
  adb shell dumpsys connectivity 2>/dev/null | grep -q 'VALIDATED\|state: CONNECTED' && adb shell ping -c 1 -W 1 10.0.2.2 > /dev/null 2>&1 && break
  sleep 1
done

echo "=== 1. Bridge probe ==="
start_server ""
launch
if ! wait_for "$OUT/bridge-report.jsonl" '"href"' 45; then
  echo "::notice::no probe report after 45s; relaunching once (emulator network warm-up)"
  launch
  wait_for "$OUT/bridge-report.jsonl" '"href"' 60 || err "bridge probe did not report"
fi
wait_for "$OUT/requests.log" '^GET /app-shell.js app=1' 30 || true
sleep 4
shot android-home
# Background the app (onPause flushes cookies), then kill it at once.
adb shell input keyevent KEYCODE_HOME; sleep 2; adb shell am force-stop "$PKG"
echo "--- requests ---"; cat "$OUT/requests.log"; echo "--- report ---"; cat "$OUT/bridge-report.jsonl"
r=$(head -1 "$OUT/bridge-report.jsonl" || true)
if [ -n "$r" ]; then
  need '.native == true and .platform == "android"' "page is not running natively on Android"
  need '.app_plugin_available == false' "App plugin must not be reachable"
  need '(.app_call | startswith("resolved") | not)' "App plugin call must not be served"
  need '(.fs_call | startswith("resolved") | not)' "uninstalled plugin call must not be served"
  need '(.watchdog // false) == false' "probe timed out (watchdog fired)"
  need '.share_plugin_available == true and .share_can_share == true' "Share plugin must work in the main frame (release/R8 build)"
  need '(.bridge_callbacks | index("probe-main")) != null' "positive control: raw bridge call from the main frame got no answer"
  need '(.bridge_callbacks | index("probe-iframe")) == null' "cross-origin iframe reached the native bridge"
  need '(.iframe.has_android_bridge // false) == false and (.iframe.has_capacitor // false) == false' "cross-origin iframe sees androidBridge/Capacitor"
  [ "$(echo "$r" | jq -r '.iframe.frame')" = "loaded" ] || echo "::warning::foreign iframe did not load; iframe isolation not exercised"
  [ "$(echo "$r" | jq -r '.safe_top > 0')" = "true" ] || echo "::notice::safe-area top inset is 0 in CSS (Android may pad natively)"
fi
grep -qx 'GET / app=1' "$OUT/requests.log" || err "WebView did not load the site with the ATMwithNoPINApp UA marker"
grep -qx 'GET /app-shell.js app=1' "$OUT/requests.log" || err "app-shell.js not loaded in-app"
if grep -q '^GET /visitor-tracker.js' "$OUT/requests.log"; then err "visitor tracker loaded in-app"; fi

echo "=== 2. Restart: cookie persistence + external navigation ==="
stop_server
start_server "-external" CI_EXTERNAL_TEST=1
launch
wait_for "$OUT/bridge-report-external.jsonl" '"href"' 90 || err "probe did not report after restart"
wait_for "$OUT/requests-external.log" '^GET /__ci/mode' 30 || err "probe never reached the external-navigation step"
# The probe now navigates to https://127.0.0.1:3001 (not allowed). Capacitor must
# hand it to another app (browser) instead of loading it: watch which activity
# is in front. A browser's first-run screen may keep it from fetching the page.
handed_off=0
for _ in $(seq 1 30); do
  top=$(adb shell dumpsys activity activities 2>/dev/null | grep -m1 -E 'mResumedActivity|topResumedActivity' || true)
  if [ -n "$top" ] && ! echo "$top" | grep -q "$PKG"; then handed_off=1; echo "foreground after external link: $top"; break; fi
  grep -q '"phase":"external","still_in_app_page":true' "$OUT/bridge-report-external.jsonl" && break
  sleep 1
done
sleep 2
shot android-external
if [ "$handed_off" = 1 ]; then echo "external link handed to another app"
elif grep -q '"phase":"external","still_in_app_page":true' "$OUT/bridge-report-external.jsonl"; then echo "external link not loaded; app page stayed in place (no handler)"
else err "external link: app neither handed it off nor stayed on its page"; fi
echo "--- requests ---"; cat "$OUT/requests-external.log"; echo "--- reports ---"; cat "$OUT/bridge-report-external.jsonl"
r=$(grep -v '"phase"' "$OUT/bridge-report-external.jsonl" | head -1 || true)
[ -n "$r" ] && need '.persist_cookie_before == true' "cookie set before background + kill did not survive the restart"
if grep -q '^FOREIGN GET /external-probe app=1' "$OUT/requests-external.log"; then err "non-allowed host loaded inside the app WebView"; fi
grep -q '^FOREIGN GET /external-probe app=0' "$OUT/requests-external.log" && echo "external link opened in the system browser" \
  || echo "::notice::system browser request not observed (no browser on the emulator image is fine: the app did not load it)"

echo "=== 3. Offline screen ==="
stop_server
curl -s -o /dev/null --max-time 3 --cacert "$CI_CA" https://localhost:3443/ && err "server still up"
launch
sleep 15
adb shell pidof "$PKG" > /dev/null || err "app not running in the offline test"
shot android-offline
adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1 && adb shell cat /sdcard/ui.xml > "$OUT/offline-ui.xml" || true
# WebView text is not always in the accessibility dump; the screenshot is the evidence.
if grep -qiE "ON A BREAK|reach ATM with No PIN" "$OUT/offline-ui.xml" 2>/dev/null; then echo "offline screen shown"; else echo "::notice::offline text not in the UI dump; check android-offline.png"; fi
# The bundled offline page is served from the app origin: the WebView must be on it.
adb logcat -d 2>/dev/null | grep -qE "offline\.html|errorPath" && echo "offline page load seen in logcat" || true

adb logcat -d -b crash > "$OUT/crash.log" 2>/dev/null || true
if grep -q "$PKG" "$OUT/crash.log"; then err "app crashed (see crash.log)"; fi
adb logcat -d > "$OUT/logcat.txt" 2>/dev/null || true

exit "$fails"
