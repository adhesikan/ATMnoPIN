# ATM with No PIN mobile apps

Capacitor 9 iOS and Android apps for atmwithnopin.com. Read [ARCHITECTURE.md](ARCHITECTURE.md) for how they work and [COMPLIANCE.md](COMPLIANCE.md) for store policy and privacy answers. Phase 2 (accounts, signing, TestFlight, Play testing, submission) is in [PHASE2.md](PHASE2.md).

Railway never builds or installs `mobile/`. The web deploy is `node server.js` at the repo root.

## Layout

```
mobile/
  capacitor.config.ts        appId, allowNavigation, errorPath, UA marker (modes: production | ci)
  www/                       bundled launcher + offline screen (no build step)
  scripts/prepare-www.mjs    writes www/start-config.js for a mode
  scripts/verify-config.mjs  fails on config drift (run after cap sync)
  scripts/ci-synthetic-server.cjs  CI-only local server with synthetic data
  assets/                    icon source (icon-source.svg → logo.png 1024²)
  android/  ios/             native projects (committed)
app-shell.js                 site-side native layer (share, back, in-app exclusions)
```

## Local commands (Node 24)

The Capacitor 9 CLI needs Node ≥ 24. Without a system install, prefix commands with `npx -y -p node@24`:

```sh
cd mobile
npm ci
node scripts/prepare-www.mjs production
npx -y -p node@24 node node_modules/@capacitor/cli/bin/capacitor sync
node scripts/verify-config.mjs production
npx cap open ios        # needs Xcode 27
npx cap open android    # needs Android Studio
```

- Regenerate icons and splash: `npx -y -p node@24 -p @capacitor/assets@3 capacitor-assets generate --iconBackgroundColor '#0a0a0a' --splashBackgroundColor '#0a0a0a' --iconBackgroundColorDark '#0a0a0a' --splashBackgroundColorDark '#0a0a0a'`, then delete the generated `mobile/icons/` and `www/manifest.json` (PWA output, not used).
- On this Mac, npm needs `NODE_OPTIONS=--use-bundled-ca` (a local OpenSSL CA-path issue).

## CI: `.github/workflows/mobile-native-build.yml`

- **Android:** production config → `verify-config production` → debug APK (debug keystore). The APK isn't launched in CI.
- **iOS:**
  - ci config → unsigned Simulator `.app`.
  - Launch test against `ci-synthetic-server.cjs` (temp SQLite, no keys, fetch stubbed). It asserts that the WebView sent the `ATMwithNoPINApp/` UA and loaded `app-shell.js` but not the visitor tracker.
  - Offline test: stops the server, relaunches and checks the bundled offline screen. Screenshots are uploaded.
- **Triggers:** `workflow_dispatch` only (usable once the workflow is on `main`). Phase 1 proof runs [49410205537](https://github.com/adhesikan/ATMnoPIN/actions/runs/49410205537) passed (after a fix found in 49409773449) using a temporary push trigger that has since been removed.
- **Cost:** the repo is public, so standard GitHub-hosted runners are free.

## Tests

```sh
node scripts/smoke-mobile-readiness.js   # in-app exclusions, static allowlist, reports, blocks, deletion, legal
for t in scripts/smoke-*.js; do node "$t" || echo "FAILED: $t"; done
```

## Installing the Android debug APK

Download the `atmwithnopin-android-debug-apk` artifact, then `adb install -r app-debug.apk` (or allow "Install unknown apps"). **It opens the live production site**, so treat it as a production client: use your own real account only. The simulator `.app` artifact is built in **ci** mode (localhost) and is only useful on a Mac with the synthetic server running.
