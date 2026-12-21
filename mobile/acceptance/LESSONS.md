# iOS simulator acceptance: reusable lessons

Lessons from building `ios-acceptance.yml` (December 2026), written so they can be
carried into the Sunfish Mobile Accelerator. This file only records them; it does
not change the accelerator. Each lesson gives what went wrong, how we found it, and
the rule to keep.

## 1. Simulator selection

**What went wrong (run 49622868813, commit d8b887b).** The script took the newest
iOS runtime and picked the "large" phone as the last iPhone that didn't match
`SE|mini|e$`. On the runner image that was **"iPhone Duo"**, a nonstandard model
whose 466×678 pt viewport matches no phone people actually use. No preferred
"small" model existed on that one runtime, so the small device came back empty.

**Rules.**
- Choose by an **explicit, ordered list of model names**
  (large: `iPhone 17 Pro`, `iPhone 17`, `iPhone 17 Pro Max`, `iPhone 16 Pro`,
  `iPhone 16`, `iPhone Air`; small: `iPhone SE (3rd generation)`,
  `iPhone 13 mini`, `iPhone 12 mini`, `iPhone 16e`, `iPhone 17e`). Never pick
  by exclusion or by position (`tail -1`): runner images add odd models.
- Search **every installed iOS runtime**, newest first, and pair each model with
  the runtime it was found on. Small models are often dropped from the newest
  runtime but still ship on an older one.
- Print the full model/runtime catalog to the log, and write the chosen pair to
  `devices.json`, so reports show which phones were actually tested.
- If no model in a class exists, record that class as **untested** with a
  reason. Don't fall back to an arbitrary model, and don't let it fail as a
  crash.
- Check the result: the screen size the app reports at launch (e.g.
  402×874 pt large, 375×667 pt small) should match the model you meant to test.

## 2. Device destination resolution

**What went wrong (same run).** The empty small-device value went to
`simctl create`, which printed `Invalid device type:`, and the empty UDID then
went to `xcodebuild test-without-building -destination id=`. That ended with
**rc=64 (usage error) in 2 seconds** and a page of xcodebuild help text, which
hid the real cause.

**Rules.**
- Treat every lookup as fallible: `simctl create … || { error; mark untested; return; }`.
  Never pass an empty runtime, device type or UDID to another tool.
- Always create a **fresh simulator per run** (`simctl create "<label>" <devicetype-id> <runtime-id>`)
  and address it **by UDID**, not by name: names are ambiguous across runtimes.
- Learn the exit codes: `xcodebuild` **64** means bad arguments or destination
  (a harness bug); **65** means tests ran and failed. Log `rc` and duration
  for each device, so a 2-second run stands out at once.
- One device failing to resolve should not hide the other device's results.
  Run devices independently and combine results at the end.

## 3. Keyboard focus handling

**What went wrong.** On the large device the run stopped right after
KEYBOARD-1: AUTH-1 tapped the email field and called `typeText` before the
web field had focus and the software keyboard was up. In XCUITest, typing with
no keyboard focus **fails the whole test method**, so every later scenario was
lost. A second form of the bug: with the keyboard up, the next element's
computed tap point can land on a key (the WKWebView layout viewport does not
shrink on iOS).

**Rules.**
- Turn off the hardware keyboard on the runner
  (`defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false`)
  so keyboard behaviour is real.
- Before `typeText`, wait until **both** are true: the page reports
  `document.activeElement` is the intended field, **and**
  `app.keyboards.firstMatch.exists`. Retry the tap (we use 4 attempts with a
  short pause) and fail the *scenario* with a clear reason, never the run.
- **Dismiss the keyboard before computing tap points** for anything else
  (blur from the page, then wait about 0.7 s), and scroll the target into view
  before reading its rect.
- Convert page coordinates with `visualViewport` (offset and scale) before tapping.
- Between scenarios, clear what a failed scenario left behind: native alerts,
  open `<dialog>`s, `<details>` menus and the keyboard.

## 4. WebView-shell lessons found by the same harness

- **A page's `confirm()` can freeze the page with no dialog shown.** Seen in
  4 of 6 full-suite phone runs, 0 of 3 short-subset phone runs. File-based
  diagnostics (run 49856402200) showed that in the failing case WebKit never
  passes `confirm()` to the app's `WKUIDelegate`, yet the page stays blocked
  waiting. It happened only in the app process started by a terminate and
  relaunch (SESSION-1); the first launch and the later relaunch worked. Nothing
  was presented over the bridge view controller, so a "present from the
  topmost controller" fix does not address it. Signs in CI: no alert element,
  the page doesn't repaint (an open `<details>` menu stays drawn open), and
  every later page script times out. Rules: don't use `alert/confirm/prompt`
  for flows that matter in a WebView app (use an in-page `<dialog>`). Run the
  scenarios that use native UI **after a relaunch**, not only on first launch.
  Test a full sequence, not only isolated scenarios: the short subset hid this.
  **Resolution (ATMwithNoPIN, `fix/block-confirm-dialog` @ 16c62b1):** Block
  now uses an in-page `<dialog>` that reuses the Report dialog pattern
  (labelled, focus on Cancel, Escape/Cancel send nothing, Confirm disabled
  while the request runs, errors shown inline). Locally: 12 smoke suites pass,
  plus 132/132 browser checks across Chromium, Firefox and WebKit, desktop,
  phone emulation and the app's user agent, with no native dialogs fired.
  **Simulator verification is still pending:** run 50895810205 never got a
  runner (below). The rest of the app's `alert()`/`prompt()` use is tracked in
  `docs/mobile/NATIVE-DIALOG-RISKS.md`. The Rail's report `prompt()` comes
  first.
- **Prove what the simulator is testing.** Fail the dialog scenario unless
  `location.origin` is the CI server and the page contains the new markup, and
  log the commit and sha256 of the `server.js` being served. A WebView app can
  just as easily be pointed at production.
- **Keep repeat coverage optional.** Relaunch-then-block rounds sit behind a
  dispatch input (`relaunch_block_repeat`), so the standard suite's scenario
  count (24) stays comparable from run to run.
- Capacitor iOS answers bridge calls only from **https** allowNavigation hosts.
  The CI site must be https, with a throwaway CA added through
  `simctl keychain add-root-cert`.
- Calls to unregistered plugins **never settle** on iOS. Race every native call
  in probe code against a timeout.
- A page-polling exec channel (the page fetches commands and posts results)
  stops answering whenever page JS is blocked. When an exec times out, suspect
  a blocking native dialog before a network problem.
- **Unified logging is not usable for app diagnostics on the runner.**
  `simctl spawn … log show` returned the app's lines with empty message text
  (`<compose failure>`), so `NSLog` tags never matched, and two runs produced
  no data. Write diagnostics to a file in the app container
  (`Documents/…`) and copy it out with
  `simctl get_app_container <udid> <bundle> data`. Always log one line at
  startup, so an empty log means "capture broken", not "path not taken".
- **Keep-alive race on the test-control connection** (run 50908634372, large
  phone, NAV-1). The XCUITest runner's `URLSession` reused a pooled HTTPS
  connection to the CI server after about 15 s idle. Node's `https` server
  closes idle keep-alive sockets after 5 s (default `keepAliveTimeout`), so the
  request was sent (534 bytes) and nothing came back:
  `NSURLErrorDomain -1005 "The network connection was lost"`. The next
  scenario (NAV-2) failed as a knock-on, because it relies on NAV-1's page.
  This is a harness fault, not the app. Rules: set the CI server's
  `keepAliveTimeout` well above any idle gap in the test (e.g. 120 s, with
  `headersTimeout` a little higher), or send `Connection: close` on control
  requests. Don't blindly retry non-idempotent control calls such as script
  exec. Make scenarios set up their own starting page instead of relying on
  the previous one, so one failure doesn't cascade.
  **Correction applied (CI only):** `mobile/scripts/ci-server-timeouts.cjs`
  sets `keepAliveTimeout` 120 s, `headersTimeout` 125 s and `requestTimeout`
  300 s on every CI listener (the HTTPS control/app server, the external-site
  probe and the app's own HTTP server). There are no retries, so a real
  connection failure still fails the scenario. `mobile/scripts/ci-keepalive-check.cjs`
  is a deterministic regression check (about 13 s, run at the start of every
  acceptance job). With Node's defaults, the idle socket is closed after 5 s
  and isn't reused; with the CI settings, it stays open and is reused.
  `server.js` and the native app are unchanged.
- **Exec channels race page reloads.** A script sent while the page is
  reloading (e.g. after a form submit that calls `location.reload()`) goes to
  the unloading page and never answers. Wait for the new page load before
  polling.
- **The share sheet differs by runtime.** iOS 26 has a Close button; older
  runtimes (iPhone SE) don't, and a tap above the sheet doesn't always dismiss
  it. Swipe the sheet down, then tap outside it as a fallback.
- **Test every user-facing dialog path after a relaunch, not just once.** The
  Block freeze only appeared after a relaunch. Report flows (Rail, AI results)
  get the same treatment: RELAUNCH-REPORT-n relaunches, then reports again
  and expects "already reported". That proves the in-page dialog *and* the
  server's duplicate detection still answer. A repeat with a known expected
  outcome makes the scenario deterministic without new seed data.
- **Gate native dialogs statically as well as in the simulator.** A
  server-side smoke test (`scripts/smoke-moderation-hardening.js`) renders
  every app-accessible page with the app user agent and fails on
  `alert`/`confirm`/`prompt` in inline scripts or handler attributes. It is
  seconds of CPU instead of a macOS runner, and catches the regression before
  any cloud run. Scan executable code only, not prose ("prompt (optional)").
- **Seed through the real APIs.** The Rail fixture is created with the admin
  session through `POST /api/rail/posts` (admin posts publish directly)
  rather than raw SQL, so the acceptance data follows the same validation
  as production.
- **Focus moves into a dialog that opens a text field.** For a details-only
  dialog (AI report), opening focuses the text field and may raise the
  keyboard, which can cover the Send button on a small phone. Blur before
  tapping Send in the harness. Real users can scroll the dialog, whose height
  is capped by the safe areas.

## 5. Cost and runner availability

- Check the billing class before estimating cost. `xcode-27` is the
  **standard** GitHub-hosted label (`xcode-27-xlarge` is the larger runner),
  and standard runners are free in public repositories. The runs-timing API
  returned `billable: {}` for every run. Larger runners need a Team or
  Enterprise organization, so a user-owned repo can't be using one. Larger
  arm64 macOS (`macos_xl`) is $0.102/min. Cap each job with a
  `timeout-minutes` expression (25 for a subset, 50 for a full run) so the
  worst case is bounded.
- **"The job was not acquired by Runner of type hosted even after multiple
  attempts"** (run 50895810205, 2026-12-21, 15 min queued, no steps ran,
  nothing billed). This is infrastructure (runner capacity for the image), not
  a test result. githubstatus.com showed no incident. Report it and wait for
  approval before re-running.
- Allocation failed again in run 50916862212 (2026-12-21 22:40 UTC). Two of
  the three xcode-27 jobs that day weren't acquired, while every run on 15–16
  December was. The one that ran used image `xcode-27-arm64 20261216.0451.1`;
  runner-images issue #15553 reports that image pinning runners at very high
  load once a simulator boots. That may explain the reduced capacity, but it's
  unconfirmed. **There is no standard fallback:** as of 2026-12-21 only
  `xcode-27` ships Xcode 27.x and iOS 27 simulators (`macos-26`: Xcode up to
  26.6, iOS 26.x; `macos-15`: Xcode up to 26.3, iOS up to 26.2), and
  `xcode-27-xlarge` is a paid larger runner. For accelerator pipelines that
  need the newest Xcode, budget for allocation gaps: run at quieter hours,
  allow time to re-run with approval, or provision a paid or self-hosted
  fallback ahead of time.

Each run costs about 25–30 macOS runner minutes for two devices. Find the cause
from artifacts (screenshots, results.jsonl, logs, video) before pushing again, and
push docs-only changes with `[skip ci]`. Keep `workflow_dispatch` inputs
for a scenario subset (`only`) and device choice (`devices`): a targeted
single-phone run takes about 16 minutes, against about 30–60 for the full
two-phone suite.
