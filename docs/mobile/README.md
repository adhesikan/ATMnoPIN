# ATM with No PIN mobile apps

Capacitor 9 iOS and Android apps for atmwithnopin.com. Read [ARCHITECTURE.md](ARCHITECTURE.md) for how they work (including Capacitor's support status and the fallback), [COMPLIANCE.md](COMPLIANCE.md) for store policy, privacy and age answers, [RELEASE.md](RELEASE.md) for branches, deploy, backup and rollback, [MODERATION.md](MODERATION.md) for the daily moderation routine and [LEGAL-REVIEW.md](LEGAL-REVIEW.md) for counsel. Phase 2 (accounts, signing, TestFlight, Play testing, submission) is in [PHASE2.md](PHASE2.md).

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
app-shell.js                 site-side native layer (share, in-app exclusions; Android back is native)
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

- **Android (build):** production config → `verify-config production` → debug APK, plus an R8 release APK + AAB signed with a throwaway key generated on the runner (artifact `atmwithnopin-android-release-ci-signed`: installable for testing, never for the Play Store).
- **Android (emulator):** `ci-android` config (start URL `https://10.0.2.2:3443/__ci/bridge`) → R8 release APK → API 35 emulator. `mobile/scripts/ci-android-emulator-test.sh` runs the bridge probe (Share works, App/Filesystem rejected, cross-origin iframe gets no bridge), external navigation, cookie persistence across force-stop, and the offline screen. Screenshots are uploaded as `atmwithnopin-android-emulator-smoke`.
- **iOS:**
  - ci config → unsigned Simulator `.app`.
  - Launch test against `ci-synthetic-server.cjs` (temp SQLite, no keys, fetch stubbed). The app starts at the CI-only bridge probe (plugin surface, cross-origin iframe, safe areas), then opens the site. It asserts the `ATMwithNoPINApp/` UA, `app-shell.js` loaded and no visitor tracker.
  - External-navigation test: a non-allowed host must not load inside the app.
  - Offline test: stops the server, relaunches and checks the bundled offline screen. Screenshots are uploaded.
- **Triggers:** `workflow_dispatch` only (usable once the workflow is on `main`). Proof runs used a temporary push trigger that has since been removed: Phase 1 [49410205537](https://github.com/adhesikan/ATMnoPIN/actions/runs/49410205537); release readiness [49434599718](https://github.com/adhesikan/ATMnoPIN/actions/runs/49434599718) (bridge probe, external navigation, offline) and web tests [49434599825](https://github.com/adhesikan/ATMnoPIN/actions/runs/49434599825) (SQLite + Postgres).
- **Store builds:** `.github/workflows/mobile-release.yml` (manual, `main` only) builds a signed AAB and uploads the iOS build to App Store Connect once the signing secrets exist. It never submits for review. See [STORE-RELEASE.md](STORE-RELEASE.md).
- **CI TLS:** Capacitor iOS only trusts `allowNavigation` hosts over https, so the synthetic site runs on `https://localhost:3443` with a throwaway CA generated on the runner and trusted only inside the CI simulator.
- **Cost:** the repo is public, so standard GitHub-hosted runners are free.

## Tests

```sh
node scripts/smoke-mobile-readiness.js    # in-app exclusions, static allowlist, reports, blocks, deletion, legal
node scripts/smoke-release-readiness.js   # terms gate, AI consent + reports, deletion + photo queue, save race, review accounts
for t in scripts/smoke-*.js; do node "$t" || echo "FAILED: $t"; done
# Same suites on a local throwaway Postgres (fresh DB per suite; non-local hosts are refused):
SMOKE_PG_URL=postgresql://postgres@localhost:5432/postgres sh -c 'for t in scripts/smoke-*.js; do node "$t" || echo "FAILED: $t"; done'
```

CI: `.github/workflows/web-tests.yml` runs every suite on SQLite and on a PostgreSQL service container (pull requests to `main`, or manual).

## Installing the Android debug APK

Download the `atmwithnopin-android-debug-apk` artifact, then `adb install -r app-debug.apk` (or allow "Install unknown apps"). **It opens the live production site**, so treat it as a production client: use your own real account only. The simulator `.app` artifact is built in **ci** mode (localhost) and is only useful on a Mac with the synthetic server running.
