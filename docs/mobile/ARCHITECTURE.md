# ATM with No PIN apps: architecture

App ID `com.atmwithnopin.app`, display name **ATM with No PIN**, Capacitor 9.2 (iOS + Android).

## Shape: bundled launcher + live site

```
App launch
  └─ bundled www/ (app origin: capacitor://localhost on iOS, https://localhost on Android)
       index.html → launcher.js → location.replace("https://atmwithnopin.com/")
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
  - Installed plugins: **App** (back button, minimize) and **Share**. No filesystem, camera, HTTP, cookies or preferences plugins. `CapacitorHttp` and `CapacitorCookies` are disabled.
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
| Android back | `App.backButton`: WebView back; on the first page it minimizes (Android convention) | iOS uses the WebView's swipe-back gesture |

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
| `production` (default) | `https://atmwithnopin.com/` | atmwithnopin.com, www | store builds, Android CI APK |
| `ci` | `http://localhost:3000/` | localhost | iOS simulator launch test against a synthetic server on the runner |

`mobile/scripts/verify-config.mjs <mode>` fails the build on any mismatch: wrong start URL or hosts, `server.url` set, cleartext or ATS exceptions in production, missing privacy manifest, and so on.

## Deliberately not done (Phase 1)

- Push notifications, biometrics, offline content, universal/app links, in-app purchases: deferred. If App Review cites guideline 4.2 (minimum functionality), the smallest addition is opt-in push for replies on your posts via FCM/APNs. It needs a token table and one sender, about 2 to 3 days.
- `WKAppBoundDomains` (iOS): would block YouTube embeds. Revisit with a test pass in Phase 2.
- Uploaded images in Cloudinary aren't deleted when an account is deleted (rows are). See COMPLIANCE.md.
