#!/usr/bin/env bash
# iOS simulator acceptance run (CI only; called by .github/workflows/ios-acceptance.yml).
#
# Needs: APP_PATH (unsigned ci-mode Simulator .app), CI_CA / CI_TLS_CERT /
# CI_TLS_KEY (throwaway TLS from the workflow), OUT (artifact folder).
# For each simulator (a recent large iPhone, then the smallest supported one):
# fresh synthetic server (temp SQLite), fresh simulator, install, run the
# XCUITest suite. Records a short screen recording on the first device.
set -uo pipefail

OUT="${OUT:?}"
APP_DIR="${APP_DIR:-mobile}"
DEMO_SECONDS="${DEMO_SECONDS:-150}"
mkdir -p "$OUT"
ROOT="$(pwd)"

# ── pick the runtime and devices ──
rt_json=$(xcrun simctl list runtimes -j)
runtime=$(echo "$rt_json" | jq -r '[.runtimes[] | select(.platform == "iOS" and .isAvailable)] | sort_by(.version | split(".") | map(tonumber)) | last | .identifier')
runtime_ver=$(echo "$rt_json" | jq -r --arg r "$runtime" '.runtimes[] | select(.identifier == $r) | .version')
supported=$(echo "$rt_json" | jq -r --arg r "$runtime" '.runtimes[] | select(.identifier == $r) | .supportedDeviceTypes[] | select(.productFamily == "iPhone") | "\(.identifier)\t\(.name)"')
echo "Runtime: $runtime ($runtime_ver)"; echo "$supported" | cut -f2 | tr '\n' ',' ; echo
pick() { # first preferred name the runtime supports
  for n in "$@"; do
    id=$(echo "$supported" | awk -F'\t' -v n="$n" '$2 == n { print $1; exit }')
    if [ -n "$id" ]; then echo "$id	$n"; return; fi
  done
}
large=$(pick "iPhone 17 Pro" "iPhone 17" "iPhone 16 Pro" "iPhone 16")
[ -n "$large" ] || large=$(echo "$supported" | grep -v -E 'SE|mini|e$' | tail -1)
small=$(pick "iPhone SE (3rd generation)" "iPhone 13 mini" "iPhone 12 mini" "iPhone 16e" "iPhone 17e" "iPhone 16" "iPhone 17")
echo "Large: $large"; echo "Small: $small"
printf '{"runtime":"%s","large":"%s","small":"%s"}\n' "$runtime_ver" "$(echo "$large" | cut -f2)" "$(echo "$small" | cut -f2)" > "$OUT/devices.json"

# Software keyboard on (no hardware keyboard), so keyboard behaviour is real.
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false || true

# ── build the UI tests once ──
brew list xcodegen >/dev/null 2>&1 || HOMEBREW_NO_AUTO_UPDATE=1 brew install xcodegen >/dev/null
(cd "$APP_DIR/acceptance" && xcodegen generate --quiet) || { echo "::error::xcodegen failed"; exit 1; }
DD="$RUNNER_TEMP/acc-dd"
if ! xcodebuild build-for-testing -project "$APP_DIR/acceptance/ATMAcceptance.xcodeproj" -scheme AcceptanceUITests \
    -destination 'generic/platform=iOS Simulator' -derivedDataPath "$DD" > "$OUT/uitests-build.log" 2>&1; then
  grep -E 'error:' "$OUT/uitests-build.log" | head -30; tail -30 "$OUT/uitests-build.log"
  echo "::error::UI test build failed"; exit 1
fi
xctestrun=$(find "$DD/Build/Products" -name '*.xctestrun' | head -1)
test -n "$xctestrun" || { echo "::error::no xctestrun"; exit 1; }
bundle_id=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$APP_PATH/Info.plist")

overall=0
run_device() { # label devicetype-id name small(0/1) record(0/1)
  local label="$1" type="$2" name="$3" small="$4" record="$5"
  echo "::group::$label ($name)"
  local udid; udid=$(xcrun simctl create "ATM $label" "$type" "$runtime")
  local log="$OUT/$label-server.log"
  CI_ACCEPTANCE=1 PORT=3000 REQUEST_LOG="$OUT/$label-requests.log" node "$ROOT/$APP_DIR/scripts/ci-synthetic-server.cjs" > "$log" 2>&1 &
  local spid=$!
  for i in $(seq 1 60); do curl -sf --cacert "$CI_CA" -o /dev/null https://localhost:3443/ && break; sleep 1; done
  grep -E 'ci seed|ready' "$log" || true
  xcrun simctl boot "$udid"; xcrun simctl bootstatus "$udid" -b >/dev/null
  xcrun simctl keychain "$udid" add-root-cert "$CI_CA"
  xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3 || true
  xcrun simctl install "$udid" "$APP_PATH"
  local rpid=""
  if [ "$record" = 1 ]; then
    xcrun simctl io "$udid" recordVideo --codec=h264 --force "$OUT/ios-demo-$label.mp4" > "$OUT/record.log" 2>&1 &
    rpid=$!
    ( sleep "$DEMO_SECONDS"; kill -INT "$rpid" 2>/dev/null ) &
    sleep 2
  fi
  local started=$(date +%s)
  TEST_RUNNER_SHOT_DIR="$OUT" TEST_RUNNER_DEVICE_LABEL="$label" TEST_RUNNER_DEVICE_SMALL="$small" TEST_RUNNER_CI_BASE="https://localhost:3443" \
    xcodebuild test-without-building -xctestrun "$xctestrun" -destination "id=$udid" \
    -resultBundlePath "$OUT/$label.xcresult" > "$OUT/$label-xcodebuild.log" 2>&1
  local rc=$?
  echo "$label test run: rc=$rc, $(( $(date +%s) - started ))s"
  grep '\[acceptance\]' "$OUT/$label-xcodebuild.log" || tail -40 "$OUT/$label-xcodebuild.log"
  if [ -n "$rpid" ]; then kill -INT "$rpid" 2>/dev/null; wait "$rpid" 2>/dev/null; fi
  # Screenshots normally land in $OUT/$label; fall back to the result bundle.
  if ! ls "$OUT/$label"/*.png >/dev/null 2>&1; then
    mkdir -p "$OUT/$label"
    xcrun xcresulttool export attachments --path "$OUT/$label.xcresult" --output-path "$OUT/$label" >/dev/null 2>&1 || true
  fi
  xcrun simctl spawn "$udid" log show --last 20m --style compact --predicate 'process == "App"' 2>/dev/null | tail -400 > "$OUT/$label-app.log" || true
  kill "$spid" 2>/dev/null; wait "$spid" 2>/dev/null
  xcrun simctl shutdown "$udid" || true
  xcrun simctl delete "$udid" || true
  [ "$rc" = 0 ] || overall=1
  echo "::endgroup::"
}

run_device large "$(echo "$large" | cut -f1)" "$(echo "$large" | cut -f2)" 0 1
run_device small "$(echo "$small" | cut -f1)" "$(echo "$small" | cut -f2)" 1 0

# xcresult bundles are large; keep them out of the screenshot artifact.
mkdir -p "$RUNNER_TEMP/xcresults" && mv "$OUT"/*.xcresult "$RUNNER_TEMP/xcresults/" 2>/dev/null || true
node "$APP_DIR/scripts/ci-acceptance-report.mjs" "$OUT" > "$OUT/ACCEPTANCE-REPORT.md"
cat "$OUT/ACCEPTANCE-REPORT.md" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
if [ "$overall" != 0 ] || grep -qh '"status":"fail"' "$OUT"/*-results.jsonl 2>/dev/null || ! ls "$OUT"/*-results.jsonl >/dev/null 2>&1; then
  echo "::error::acceptance run has failures (see ACCEPTANCE-REPORT.md)"; exit 1
fi
