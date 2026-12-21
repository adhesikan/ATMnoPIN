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
# CI control-connection keep-alive regression check (~15 s, no network).
node "$APP_DIR/scripts/ci-keepalive-check.cjs" || { echo "::error::keep-alive check failed"; exit 1; }
# What is under test: the app loads https://localhost:3443, served on this runner
# by this checkout's server.js (never atmwithnopin.com).
echo "server.js under test: commit $(git rev-parse --short HEAD), sha256 $(shasum -a 256 server.js | cut -c1-12), in-page Block dialog: $(grep -c 'id="atmBlockDlg"' server.js)"
ROOT="$(pwd)"

# ── pick devices across every installed iOS runtime (newest first) ──
rt_json=$(xcrun simctl list runtimes -j)
catalog=$(echo "$rt_json" | jq -r '[.runtimes[] | select(.platform == "iOS" and .isAvailable)]
  | sort_by(.version | split(".") | map(tonumber)) | reverse | .[]
  | . as $r | .supportedDeviceTypes[] | select(.name | startswith("iPhone"))
  | "\($r.identifier)\t\($r.version)\t\(.identifier)\t\(.name)"')
echo "Available iPhone simulators (runtime, model):"; echo "$catalog" | awk -F'\t' '{print "  iOS " $2 ": " $4}'
pick() { # first preferred model name, on the newest runtime that has it
  for n in "$@"; do
    hit=$(echo "$catalog" | awk -F'\t' -v n="$n" '$4 == n { print; exit }')
    if [ -n "$hit" ]; then echo "$hit"; return; fi
  done
}
large=$(pick "iPhone 17 Pro" "iPhone 17" "iPhone 17 Pro Max" "iPhone 16 Pro" "iPhone 16" "iPhone Air")
[ -n "$large" ] || large=$(echo "$catalog" | head -1)
small=$(pick "iPhone SE (3rd generation)" "iPhone 13 mini" "iPhone 12 mini" "iPhone 16e" "iPhone 17e")
echo "Large: $large"; echo "Small: ${small:-none}"
jq -n --arg lr "$(echo "$large" | cut -f2)" --arg ln "$(echo "$large" | cut -f4)" --arg sr "$(echo "$small" | cut -f2)" --arg sn "$(echo "$small" | cut -f4)" \
  '{large: $ln, large_runtime: $lr, small: $sn, small_runtime: $sr, runtime: $lr}' > "$OUT/devices.json"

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
run_device() { # label runtime-id devicetype-id name small(0/1) record(0/1)
  local label="$1" runtime="$2" type="$3" name="$4" small="$5" record="$6"
  echo "::group::$label ($name)"
  local udid; udid=$(xcrun simctl create "ATM $label" "$type" "$runtime") || { echo "::error::could not create $name"; overall=1; echo "::endgroup::"; return; }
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
  TEST_RUNNER_SHOT_DIR="$OUT" TEST_RUNNER_DEVICE_LABEL="$label" TEST_RUNNER_DEVICE_SMALL="$small" TEST_RUNNER_CI_BASE="https://localhost:3443" TEST_RUNNER_ONLY="${ACCEPTANCE_ONLY:-}" TEST_RUNNER_RELAUNCH_BLOCK_REPEAT="${RELAUNCH_BLOCK_REPEAT:-0}" TEST_RUNNER_RELAUNCH_REPORT_REPEAT="${RELAUNCH_REPORT_REPEAT:-0}" \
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

DEVICES="${ACCEPTANCE_DEVICES:-large,small}"
case ",$DEVICES," in *,large,*) ;; *) large="" ;; esac
case ",$DEVICES," in *,small,*) ;; *) skip_small=1 ;; esac
[ -n "$large" ] && run_device large "$(echo "$large" | cut -f1)" "$(echo "$large" | cut -f3)" "$(echo "$large" | cut -f4)" 0 1
if [ -n "${skip_small:-}" ]; then
  echo "small device not requested"
elif [ -n "$small" ]; then
  run_device small "$(echo "$small" | cut -f1)" "$(echo "$small" | cut -f3)" "$(echo "$small" | cut -f4)" 1 0
else
  echo '{"id":"DEVICE-SMALL","name":"Small iPhone screen","status":"untested","detail":"no small iPhone model (SE, mini, 16e, 17e) on any installed simulator runtime","device":"small","seconds":0}' > "$OUT/small-results.jsonl"
fi

# xcresult bundles are large; keep them out of the screenshot artifact.
mkdir -p "$RUNNER_TEMP/xcresults" && mv "$OUT"/*.xcresult "$RUNNER_TEMP/xcresults/" 2>/dev/null || true
node "$APP_DIR/scripts/ci-acceptance-report.mjs" "$OUT" > "$OUT/ACCEPTANCE-REPORT.md"
cat "$OUT/ACCEPTANCE-REPORT.md" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
if [ "$overall" != 0 ] || grep -qh '"status":"fail"' "$OUT"/*-results.jsonl 2>/dev/null || ! ls "$OUT"/*-results.jsonl >/dev/null 2>&1; then
  echo "::error::acceptance run has failures (see ACCEPTANCE-REPORT.md)"; exit 1
fi
