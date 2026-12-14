# Phase 2: release (plan only; each step needs your approval)

| # | Step | Owner / cost | Notes |
|---|---|---|---|
| 1 | **Legal review** of the Terms, Privacy Policy and Community Guidelines | Counsel | Then remove the TODO banners. Decide the consent-log IP/city declaration (COMPLIANCE.md) |
| 2 | **Production deploy of the server changes** (merge `feature/mobile-phase1` → `main`) | You approve | Adds `content_reports` and `user_blocks` (`CREATE TABLE IF NOT EXISTS`), the static-file allowlist fix, reports/blocks/deletion, the 21+ checkbox and legal v1.1. **The apps depend on this being live.** Smoke-test the web after deploy: home, blog, wildlife, profiles, Fish Tank, login, admin |
| 3 | Apple Developer Program (organization: Sunfish Technologies LLC, needs a D-U-N-S number) | $99/yr | Register bundle ID `com.atmwithnopin.app` |
| 4 | Google Play Console (organization account) | $25 once | New personal accounts need 12 testers × 14 days of closed testing; organization accounts are exempt |
| 5 | **Signing:** App Store Connect API key + distribution cert; Android upload keystore (Play App Signing) | GitHub encrypted secrets | A separate `mobile-release.yml` workflow (manual, `main` only) builds a signed IPA → TestFlight and an AAB → Play internal testing. Never commit keys |
| 6 | Versioning | | iOS `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION`, Android `versionName` / `versionCode` (currently 1.0 / 1) |
| 7 | **Device testing** (TestFlight + Play internal) | 1–2 days | Sign in with an emailed code; @username + 21+ checkbox; AI profile (consent); Fish Tank post, reply, like, report, block and unblock; account deletion; share sheet; Android back; rotation; safe areas on notch and Dynamic Island devices; offline (airplane mode) → retry; external links open the browser; YouTube embeds; photo upload (camera + library) |
| 8 | Store listing | You + design | Final icon (designer), screenshots (6.9" iPhone, 13" iPad if iPad stays enabled, Android phone), description, keywords, support URL, privacy URL `https://atmwithnopin.com/privacy`, deletion URL `https://atmwithnopin.com/account/delete` |
| 9 | Questionnaires | | App Privacy, Data safety, age rating, content: answers in COMPLIANCE.md. **App Review notes:** explain the UGC tools, the 21+ gate, entertainment-only (no real money), give a demo account (a reviewer can't receive the emailed code, so provide a review-only login path; see below) |
| 10 | Submit → respond to review | | If Apple cites 4.2: ship minimal opt-in push (replies to your posts), about 2–3 days |

## Things to decide before step 9

- **Reviewer sign-in:** passwordless email codes block App Review. The smallest option is a single env-configured review account whose code is fixed and only valid for that one email (`APP_REVIEW_EMAIL` / `APP_REVIEW_CODE`, disabled when unset). It needs a careful security review; not built in Phase 1.
- **iPad:** the template enables iPad. Either keep it (needs iPad screenshots and a layout check) or set iPhone-only (`TARGETED_DEVICE_FAMILY = 1`).
- **Moderation coverage** for the 24h report promise.

## After launch (optional)

Push notifications, universal/app links (`apple-app-site-association` / `assetlinks.json` served by server.js), `WKAppBoundDomains` hardening, and a Cloudinary purge on account deletion.
