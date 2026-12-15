# Store compliance: ATM with No PIN (Phase 1 preparation)

These are draft answers for App Store Connect and Google Play Console. They are prepared, not submitted. **The Terms and Privacy Policy still carry "review by counsel" banners; legal review is a Phase 2 gate.**

## Policy checklist

| Requirement | Status | Where |
|---|---|---|
| UGC: filter objectionable content (Apple 1.2, Play UGC) | ✅ | Objectionable-term filter on Fish Tank posts and replies (`containsBlockedCommunityTerm`). The Rail is pre-moderated (admin approval) |
| UGC: report content | ✅ | ⋯ menu on posts and replies, "Report this profile" on player pages → `content_reports` |
| UGC: block abusive users | ✅ | ⋯ → Block. Hidden from your feed and replies; manage in My ATM → Blocked accounts |
| UGC: act within 24h, published contact | ✅ process / ⚠️ staffing | Admin → **Reports** tab (remove or dismiss). Guidelines promise 24h review. Contact hello@atmwithnopin.com. **Someone must actually check the Reports tab daily.** |
| UGC: users agree to terms with zero tolerance | ⚠️ until legal approval | Required checkbox at @username setup. **Now:** 21+ and Community Guidelines (zero tolerance), consent `account_age21_guidelines`. **After `ATM_ENFORCE_TERMS_REACCEPTANCE=1`:** 21+, Terms, Guidelines and Privacy, consent `account_terms_age21`. **Existing users:** re-acceptance at `/account/terms` is built but **off** until legal review (`ATM_ENFORCE_TERMS_REACCEPTANCE=1` turns it on; owner decision). ⚠️ Turn it on before store submission |
| Account deletion in-app (Apple 5.1.1(v)) and web link (Play) | ✅ | My ATM → Delete my account. Web: `https://www.atmwithnopin.com/account/delete`. Deletes the linked profile **and older unclaimed profiles with the same verified email**; uploaded photos go to a durable deletion queue (local + Cloudinary, retried with backoff, never deletes media still used elsewhere; admin Reports tab → Photo cleanup) |
| Third-party AI disclosure and consent (Apple 5.1.2(i)) | ✅ | **Every** AI feature requires an explicit checkbox naming OpenAI (AI profile, Wildlife alter ego, AI personality, AI story rewrite, Rail rewrite); the server rejects calls without `ai_consent: true` and logs consent. Admin-triggered AI generation is refused for profiles whose owner never consented. Privacy Policy `#ai` |
| In-app reporting of AI output (Google Play AI-Generated Content policy) | ✅ | "Report" button next to every AI result → `POST /api/ai/report` → admin Reports tab ("AI-generated draft", Mark reviewed). Works signed out |
| Support URL (both stores) | ✅ | `https://www.atmwithnopin.com/support`: contact, sign-in help, reporting/blocking, account deletion, legal links |
| App Review sign-in | ✅ | Restricted review accounts with admin-issued passes (below) |
| No tracking, no analytics in-app | ✅ | Server and tracker skip app requests. No ad or analytics SDKs |
| Anonymous unmoderated chat excluded | ✅ | `/chat` unavailable in-app |
| Admin not exposed | ✅ | `/admin*` and `/api/admin/*` blocked in-app. Admin auth unchanged |
| Real-money gambling | ✅ none | Entertainment content only. The Terms state there is no real-money gaming |
| Minimum functionality (Apple 4.2) | ⚠️ risk | Native share, native back, offline screen, safe areas, account features. If rejected, add opt-in push (see ARCHITECTURE.md) |
| Age-assurance laws (US states, app-store accounts) | ⚠️ decision for counsel | See "Age requirements" below |
| Privacy manifest | ✅ | `mobile/ios/App/App/PrivacyInfo.xcprivacy` (Capacitor ships its own for its API usage) |

## Apple: App Privacy ("nutrition label")

Tracking: **No**. Data linked to the user, all for **App Functionality** only:

| Data type | Collected when |
|---|---|
| Contact Info → Email Address | Sign-in (passwordless code) |
| Contact Info → Name | Display name (and profile nickname) |
| Identifiers → User ID | @username / account |
| User Content → Photos or Videos | Optional profile and Rail photos |
| User Content → Other User Content | Fish Tank posts and replies, Poker Profile text, Rail posts, reports |

Not collected in the apps: location, contacts, browsing history, search history, usage data, diagnostics, financial info, health. Rail posts are anonymous; consent records store IP and city server-side for legal compliance. **Decision for Phase 2 with counsel:** whether consent-log IP/city should be declared (Apple: "Coarse Location"; Play: "Approximate location"). The conservative choice is to declare it.

## Google Play: Data safety

- Data collected: Email address, Name, User IDs, Photos, Other user-generated content (as above). Optionally Approximate location (see the note above).
- Shared with third parties: **Yes, for AI features.** The nickname, game, style and clue text is sent to OpenAI when the user taps an AI action (a service provider processing on our behalf; Play may treat it as "not shared". Confirm wording with counsel). Email (Resend) for sign-in codes, image hosting (Cloudinary).
- Encrypted in transit: **Yes** (HTTPS only).
- Deletion: **Yes**, in-app and at `https://www.atmwithnopin.com/account/delete`.
- Collection required? Email is required for an account. Browsing is possible without one.

## Age rating (expected; confirm in each questionnaire)

- **Apple:** answer *Gambling: Infrequent/Mild references* (poker culture and stories; no simulated gambling), *User-generated content: Yes*, *Mature/suggestive themes: Infrequent/Mild*. Accounts are 21+ by Terms. **Expected: 18+.**
- **Google (IARC):** gambling references + UGC + users interact. **Expected: Mature 17+ / PEGI 18.** Target audience: 18+ only (not "designed for children").
- Neither store sees simulated gambling: there are no card games, chips or betting mechanics in the app.

## Encryption export

`ITSAppUsesNonExemptEncryption = false` (HTTPS only, exempt).

## App Review access (review accounts)

Reviewers can't receive emailed codes, so an admin creates a **review account** (ATM Accounts tab → App Store review access): a new, dedicated email that never receives mail, plus a **16-digit pass** shown once (stored only as a hash), valid ≤ 30 days, revocable (revoking signs the reviewer out; sessions also end once no pass is active). Use is logged (count + last used). Wrong passes are rate limited per account and per IP.

Review accounts are ordinary, non-admin users. Their Fish Tank posts, replies and likes, and their Poker Profile, are visible **only to themselves**: other users and signed-out visitors never see them, and like/reply counts exclude them. Rail posts are pre-moderated anyway. The reviewer can test account deletion; the review flag (kept by email) survives, so a fresh sign-in still stays hidden.

**Review notes text (both stores):** "Sign in: tap Sign In, enter `<review email>`, tap Send code, then type the 16-digit review pass `<pass>` in the code box. This test account's posts are visible only to itself. Accounts are 21+. Entertainment content only, no real-money gaming. UGC tools: ⋯ menu → Report / Block on every post, reply and profile; Report on every AI result; moderators review within 24 hours. Delete account: My ATM → Delete my account."

## Age requirements (verified against official sources, December 2026)

The service is 21+ by Terms, enforced with a self-declared checkbox (no age verification). What the stores now provide:

- **Apple:** the **Declared Age Range API** (iOS 26+) shares an age range for users in jurisdictions with app-store age laws. Apple's developer news says new Apple Accounts in **Utah (from May 6, 2026)** and **Louisiana (from July 1, 2026)** share age categories when the app requests them, and **Texas** (SB 2420) applies to new accounts from **June 4, 2026**. Apple lists developer duties for Texas: the Declared Age Range API, the Significant Change API (PermissionKit), a StoreKit age-rating property and a server notification for parental consent revocation. Sources: [Utah/Louisiana/Brazil/Australia/Singapore](https://developer.apple.com/news/?id=f5zj08ey), [Texas update](https://developer.apple.com/news/?id=8jzbigf4), [Texas next steps](https://developer.apple.com/news/?id=2ezb6jhj).
- **Google:** the **Play Age Signals API** supports obligations in Texas, Utah and Louisiana; Texas signals are live for accounts created after May 28, 2026, and Google says other states follow. Sources: [Play Console Help](https://support.google.com/googleplay/android-developer/answer/16569691), [Age Signals overview](https://developer.android.com/google/play/age-signals/v3/overview), [regional protections](https://developer.android.com/distribute/age-appropriate-experiences/regional-protections).
- **AI output reporting (Google):** apps that generate content with AI must let users report offensive output in-app ([AI-Generated Content policy](https://support.google.com/googleplay/android-developer/answer/13985936)). Done.
- **UGC (Apple 1.2):** filter, report with timely response, block ([App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)). Done.

**Not built, needs a decision with counsel before submission:** whether ATM with No PIN must call the Declared Age Range / Play Age Signals APIs (for example, to block users the store reports as under 18 in those states, and to rate the app 18+). Either requires a native plugin (a second exposed plugin, or native-only code), so it is an architecture change, not a config flag. The conservative option is: rate the app 18+ in both stores, read the store age signal natively at launch, and show a "not available" screen for minors in covered states. Estimate 2–3 days per platform.

## Known gaps to close before submission

1. Legal review of the Terms, Privacy Policy and Community Guidelines (remove the TODO banners only after sign-off). Prep: [LEGAL-REVIEW.md](LEGAL-REVIEW.md).
2. Age-assurance API decision (above).
3. Automatic Cloudinary photo deletion needs `CLOUDINARY_API_KEY` + `CLOUDINARY_API_SECRET` in Railway. Without them, Cloudinary items wait in the queue and an admin deletes them in Cloudinary and presses Mark removed (local uploads are always deleted automatically).
4. Moderation staffing for the 24h report promise: [MODERATION.md](MODERATION.md).
5. A final store icon from a designer (the current icon is a clean placeholder).
