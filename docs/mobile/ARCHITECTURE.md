# ATM with No PIN apps: architecture

App ID `com.atmwithnopin.app`, display name **ATM with No PIN**, Capacitor 9.2 (iOS + Android).

## Shape: bundled launcher + live site

```
App launch
  └─ bundled www/ (app origin: capacitor://localhost on iOS, https://localhost on Android)
       index.html → launcher.js → location.replace("https://www.atmwithnopin.com/")
                                     │
         atmwithnopin.com pages (server-rendered by server.js, unchanged stack)
                                     │  page load fails (offline, DNS, TLS, 5xx at connect)
                                     ▼
       bundled www/offline.html (server.errorPath) → retry on tap / "online" event
```

- **No `server.url`.** The app has its own bundled origin (launcher + offline screen + icon), so it still opens to a branded screen when the site is unreachable. The bundled files have a strict CSP (`default-src 'none'; script-src 'self'; ...`).
- **Why not bundle the site:** `server.js` renders every page per request (blog, wildlife, profiles, Fish Tank, Rail). Bundling would mean a rewrite. The site is already mobile-first.
- **Navigation lock:** `server.allowNavigation` = `atmwithnopin.com`, `www.atmwithnopin.com`. Any other host (YouTube links, X, TikTok, the merch store, mailto) opens in the system browser. `app-shell.js` keeps same-site `target=_blank` links inside the app.
- **Bridge exposure (checked in Capacitor 9.2 native sources):**
  - iOS `WebViewDelegationHandler.isTrusted`: bridge messages are accepted only from the app origin or `allowNavigation` hosts over **https**, main frame only.
  - Android `Bridge`: the bridge script is injected into, and messages are accepted from, the app origin and `allowNavigation` https origins only.
  - Installed plugins: **Share only** (`@capacitor/share`). `@capacitor/app` was removed: Android back is handled natively in `MainActivity` (WebView back, else `moveTaskToBack`). No filesystem, camera, HTTP, cookies or preferences plugins. `CapacitorHttp` and `CapacitorCookies` are disabled. Capacitor core's own built-in plugins (WebView, SystemBars) remain; they can't be removed.
  - **Versions pinned exactly** (`mobile/package.json` + `mobile/.npmrc save-exact`). `verify-config.mjs` fails on any range, any lockfile mismatch, or any plugin other than Share in the synced Android/iOS plugin lists.
  - **Runtime proof (CI, iOS simulator):** the CI build starts at a probe page (`/__ci/bridge`, served only by `ci-synthetic-server.cjs`, never by `server.js`). It asserts that `App` is not available and calls to it and to an uninstalled plugin are rejected, Share works in the main frame, a raw bridge message from the main frame is answered (positive control) but the same message from a cross-origin iframe (127.0.0.1:3001) is not, the safe-area top inset is > 0, and a navigation to a non-allowed host leaves the app page in place (opened by the system browser). Android has static checks only (see Remaining risks).
- **Auth: unchanged cookie sessions.** Pages are first-party inside the WebView, so `atm_session` (HttpOnly, SameSite=Lax, Secure in production) works as on the web. No bearer tokens, CORS or API changes. Admin uses `admin_session` and is not reachable in-app (below).
- **Transport:** HTTPS only. Android `usesCleartextTraffic=false` plus a network security config with system CAs only. iOS ATS has no exceptions in committed code (CI adds `NSAllowsLocalNetworking` to the runner copy only). Android backup and device transfer are off, so WebView cookies never leave the device.

## What the site does differently in the app

The WebView appends `ATMwithNoPINApp/1.0` to its User-Agent. The server uses this **only for presentation and privacy, never for authorization.** A web visitor faking the UA gets less, not more.

| Behavior | Where | Notes |
|---|---|---|
| Safe-area padding, `viewport-fit=cover`, status-bar backdrop | `APP_SHELL_HEAD` (server.js, copied into index.html and shop.html) | Also triggered client-side by `Capacitor.isNativePlatform()` |
| No visitor analytics | `logPageVisit` skips app requests; the homepage strips the `visitor-tracker.js` tag; the tracker itself exits when native | Firestore `visits` is never written from the apps |
| Anonymous Firebase chat excluded | `/chat`, `/chat.html` → 404 "not available in the app"; `app-shell.js` redirects cached pages | Chat isn't linked from the nav |
| Admin excluded | `/admin*` → 404 page, `/api/admin/*` → 403 JSON in-app | Admin auth unchanged on the web |
| Native share sheet | `[data-native-share]` buttons (hidden on web) → `Share.share` | Chronicles, species, player profiles, Fish Tank posts |
| Android back | Native `OnBackPressedCallback` in `MainActivity`: WebView back; on the first page it moves the task to the background (Android convention) | iOS uses the WebView's swipe-back gesture |

## Server changes made for the apps (also live on the web)

- **Static-file allowlist (`isPublicStaticPath`):** fixes a pre-existing exposure where the fallback served any file in the repo (`/server.js`, `/.env.example`, `/package.json`, `/data/*`, `/node_modules/*`). Only root-level images, html and css, flat `/uploads/*` images and three named scripts are served.
- **Moderation (UGC):** reports (`content_reports`), blocks (`user_blocks`, hidden from the blocker's feed and replies), an objectionable-term filter, and an admin **Reports** tab (remove or dismiss).
- **Account deletion:** `/account/delete` (in-app and on the web), `POST /api/account/delete`.
- **Consent:** 21+ / Terms / Guidelines checkbox at @username setup. Third-party AI (OpenAI) disclosure on every AI action.
- **Legal:** Privacy Policy v1.1 and Terms v1.1, updated Community Guidelines.

New tables are created with `CREATE TABLE IF NOT EXISTS` at startup, so they appear in production on the next approved deploy. No data migration.

## Build modes

| Mode | Start URL | allowNavigation | Used by |
|---|---|---|---|
| `production` (default) | `https://www.atmwithnopin.com/` | atmwithnopin.com, www | store builds, Android CI APK |
| `ci` | `https://localhost:3443/__ci/bridge` (throwaway CA, CI simulator only) | localhost | iOS simulator launch + bridge probe against a synthetic server on the runner |

`mobile/scripts/verify-config.mjs <mode>` fails the build on any mismatch: wrong start URL or hosts, `server.url` set, cleartext or ATS exceptions in production, missing privacy manifest, and so on.

## Capacitor support status and fallback architecture

**What Capacitor supports.** Capacitor's documentation describes `server.url`, `server.cleartext` and `server.allowNavigation` as settings "not intended for use in production" (they exist for live reload). This app does not use `server.url` or `cleartext`, but it **does depend on `allowNavigation`** to let the WebView show atmwithnopin.com and to grant that origin the native bridge. So the production architecture (bundled launcher → remote site) relies on a configuration Capacitor does not officially support for production. It works today and is verified in CI against Capacitor 9.2.0, which is why versions are pinned and every upgrade must re-run `verify-config.mjs` and the CI bridge probe.

**Consequences we accept:**
- A Capacitor upgrade may change `allowNavigation` semantics without a deprecation period. Mitigation: exact pins, the probe, and reading the native diff before upgrading.
- Remote pages can call the installed plugins. Mitigation: Share is the only plugin, and it can't read data.
- App Review may see the app as a website wrapper (Apple 4.2). Mitigation: native share, native back, offline screen, safe areas, account features; see COMPLIANCE.md.

**Fallback architecture (if a Capacitor release breaks this, or App Review objects):**

| Platform | Fallback | Effort |
|---|---|---|
| Android | **Trusted Web Activity** (Chrome Custom Tab, full screen) with Digital Asset Links (`/.well-known/assetlinks.json` served by server.js). No JS bridge at all; share via the Web Share API, which the site already falls back to. Offline screen via a service worker. | ~2–3 days |
| iOS | **Plain `WKWebView` app** (Swift, no Capacitor): one view controller, `WKNavigationDelegate` that allows only atmwithnopin.com and opens other hosts with `UIApplication.open`, `limitsNavigationsToAppBoundDomains` + `WKAppBoundDomains`, bundled offline HTML, a single `WKScriptMessageHandler` for share registered for the main frame of atmwithnopin.com only. | ~3–4 days |

Both fallbacks keep the server unchanged (UA marker, presentation rules, cookie sessions). The site-side `app-shell.js` would need a small adapter for the share call.

## Remaining architecture risks

1. Unsupported-for-production `allowNavigation` (above).
2. Android bridge isolation is now exercised at runtime in CI (`android-emulator` job, API 35 emulator, R8 release build): Share works, App/Filesystem calls are rejected, a cross-origin iframe has no `androidBridge`/`Capacitor`, external links leave the app, the session cookie survives force-stop, and the offline screen shows. Still check back navigation and a real YouTube embed on a physical device ([DEVICE-TESTING.md](DEVICE-TESTING.md)).
3. YouTube/Vimeo iframes run inside allowed pages. They can't reach the bridge on iOS (main-frame only, verified by the probe). On Android it depends on the WebView's `WebMessageListener` origin rules (Capacitor 9 uses allowed-origin rules).
4. iOS `WKAppBoundDomains` is not enabled (it would break YouTube embeds).

## Deliberately not done (Phase 1)

- Push notifications, biometrics, offline content, universal/app links, in-app purchases: deferred. If App Review cites guideline 4.2 (minimum functionality), the smallest addition is opt-in push for replies on your posts via FCM/APNs. It needs a token table and one sender, about 2 to 3 days.
- `WKAppBoundDomains` (iOS): would block YouTube embeds. Revisit with a test pass in Phase 2.
- iPad: the initial iOS release is iPhone-only (`TARGETED_DEVICE_FAMILY = 1`).
