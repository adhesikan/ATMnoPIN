# Phase 2: release (plan only; each step needs your approval)

| # | Step | Owner / cost | Notes |
|---|---|---|---|
| 1 | **Legal review** of the Terms, Privacy Policy and Community Guidelines | Counsel | Then remove the TODO banners. Decide the consent-log IP/city declaration (COMPLIANCE.md) |
| 2 | **Server changes for the apps** (`feature/mobile-phase1` → `main`). Both security hotfixes are already live (main 66737fd) | You approve | Exact commands, backup and rollback: [RELEASE.md](RELEASE.md). **The apps depend on this being live.** |
| 3 | Apple Developer Program (organization: Sunfish Technologies LLC, needs a D-U-N-S number) | $99/yr | Register bundle ID `com.atmwithnopin.app` |
| 4 | Google Play Console (organization account) | $25 once | New personal accounts need 12 testers × 14 days of closed testing; organization accounts are exempt |
| 5 | **Signing:** App Store Connect API key; Android upload keystore (Play App Signing) | GitHub encrypted secrets | **Built:** `mobile-release.yml` (manual, `main` only) archives and uploads to TestFlight and builds a signed AAB for Play internal testing. Step-by-step: [STORE-RELEASE.md](STORE-RELEASE.md). Never commit keys |
| 6 | Versioning | | **Built:** set per run in `mobile-release.yml` (version + build number); committed defaults 1.0 / 1 |
| 7 | **Device testing** (TestFlight + Play internal; Android can start now with the CI release APK) | 1–2 days | Checklist and install steps: [DEVICE-TESTING.md](DEVICE-TESTING.md). Sign in with an emailed code; @username + 21+ checkbox; AI profile (consent); Fish Tank post, reply, like, report, block and unblock; account deletion; share sheet; Android back; rotation; safe areas on notch and Dynamic Island devices; offline (airplane mode) → retry; external links open the browser; YouTube embeds; photo upload (camera + library) |
| 8 | Store listing | You + design | **Text ready:** [STORE-LISTING.md](STORE-LISTING.md) (name, subtitle, keywords, descriptions, review notes; limits checked by a test). Support URL `https://www.atmwithnopin.com/support` (new page). **Still needed:** final icon (designer), Play feature graphic, screenshots |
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
