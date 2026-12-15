# Phase 2: release (plan only; each step needs your approval)

| # | Step | Owner / cost | Notes |
|---|---|---|---|
| 1 | **Legal review** of the Terms, Privacy Policy and Community Guidelines | Counsel | Then remove the TODO banners. Decide the consent-log IP/city declaration (COMPLIANCE.md) |
| 2 | **Security hotfix, then the server changes** (`hotfix/...` → `main`, then `feature/mobile-phase1` → `main`) | You approve | Exact commands, backup and rollback: [RELEASE.md](RELEASE.md). **The apps depend on this being live.** |
| 3 | Apple Developer Program (organization: Sunfish Technologies LLC, needs a D-U-N-S number) | $99/yr | Register bundle ID `com.atmwithnopin.app` |
| 4 | Google Play Console (organization account) | $25 once | New personal accounts need 12 testers × 14 days of closed testing; organization accounts are exempt |
| 5 | **Signing:** App Store Connect API key + distribution cert; Android upload keystore (Play App Signing) | GitHub encrypted secrets | A separate `mobile-release.yml` workflow (manual, `main` only) builds a signed IPA → TestFlight and an AAB → Play internal testing. Never commit keys |
| 6 | Versioning | | iOS `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION`, Android `versionName` / `versionCode` (currently 1.0 / 1) |
| 7 | **Device testing** (TestFlight + Play internal) | 1–2 days | Sign in with an emailed code; @username + 21+ checkbox; AI profile (consent); Fish Tank post, reply, like, report, block and unblock; account deletion; share sheet; Android back; rotation; safe areas on notch and Dynamic Island devices; offline (airplane mode) → retry; external links open the browser; YouTube embeds; photo upload (camera + library) |
| 8 | Store listing | You + design | Final icon (designer), screenshots (6.9" iPhone, Android phone; the iOS app is iPhone-only), description, keywords, support URL, privacy URL `https://www.atmwithnopin.com/privacy`, deletion URL `https://www.atmwithnopin.com/account/delete` |
| 9 | Questionnaires | | App Privacy, Data safety, age rating, content: answers in COMPLIANCE.md. **App Review notes:** explain the UGC tools, the 21+ gate, entertainment-only (no real money), give the review account email + pass (COMPLIANCE.md "App Review access") |
| 10 | Submit → respond to review | | If Apple cites 4.2: ship minimal opt-in push (replies to your posts), about 2–3 days |

## Decided / built

- **Reviewer sign-in:** restricted review accounts with expiring, revocable passes (built; COMPLIANCE.md).
- **iPad:** iPhone-only for the first release (`TARGETED_DEVICE_FAMILY = 1`).

## Still to decide before step 9

- **Bare-domain HTTPS** (DNS, owner): `https://atmwithnopin.com` does not answer (port 443 closed at the Namecheap redirect; only `http://` redirects to `www`). The app now starts at `https://www.atmwithnopin.com/` and every store URL uses `www`, so this does not block the release. It does break links the site itself generates with the bare domain (share buttons, player-profile and Wildlife links, canonical/OG URLs) for anyone who opens them over HTTPS. Root fix: point the apex at Railway (add `atmwithnopin.com` as a custom domain in Railway, then an ALIAS/ANAME record at Namecheap) or use a registrar redirect that supports HTTPS.

- **Age-assurance APIs** (Apple Declared Age Range, Google Play Age Signals): with counsel (COMPLIANCE.md "Age requirements").
- **Moderation coverage** for the 24h report promise: [MODERATION.md](MODERATION.md).

## After launch (optional)

Push notifications, universal/app links (`apple-app-site-association` / `assetlinks.json` served by server.js), `WKAppBoundDomains` hardening, iPad, biometrics, advanced offline.
