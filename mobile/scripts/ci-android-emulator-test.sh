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
shot() { adb exec-out screencap -p > "$OUT/$1.png" 2>/dev/null || true; }
need() { # <jq expr> <message>  (against $r)
  if [ "$(echo "$r" | jq -r "$1")" != "true" ]; then err "bridge probe: $2 ($1)"; fi
}

adb reverse tcp:3001 tcp:3001   # foreign origin https://127.0.0.1:3001 → runner (not in allowNavigation)
adb install -r "$APK"
adb logcat -c || true

echo "=== 1. Bridge probe ==="
start_server ""
launch
wait_for "$OUT/bridge-report.jsonl" '"href"' 90 || err "bridge probe did not report"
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
wait_for "$OUT/bridge-report-external.jsonl" '"phase":"external"' 30 || wait_for "$OUT/requests-external.log" '^FOREIGN GET /external-probe' 5 || err "external navigation was never attempted"
sleep 3
shot android-external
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
if grep -qiE "ON A BREAK|reach ATM with No PIN" "$OUT/offline-ui.xml" 2>/dev/null; then echo "offline screen shown"; else echo "::warning::offline text not found in the UI dump (see android-offline.png)"; fi

adb logcat -d -b crash > "$OUT/crash.log" 2>/dev/null || true
if grep -q "$PKG" "$OUT/crash.log"; then err "app crashed (see crash.log)"; fi
adb logcat -d > "$OUT/logcat.txt" 2>/dev/null || true

exit "$fails"
