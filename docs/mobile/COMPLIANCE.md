# Store compliance: ATM with No PIN (Phase 1 preparation)

These are draft answers for App Store Connect and Google Play Console. They are prepared, not submitted. **The Terms and Privacy Policy still carry "review by counsel" banners; legal review is a Phase 2 gate.**

## Policy checklist

| Requirement | Status | Where |
|---|---|---|
| UGC: filter objectionable content (Apple 1.2, Play UGC) | ✅ | Objectionable-term filter on Fish Tank posts and replies (`containsBlockedCommunityTerm`). The Rail is pre-moderated (admin approval) |
| UGC: report content | ✅ | ⋯ menu on posts and replies, "Report this profile" on player pages → `content_reports` |
| UGC: block abusive users | ✅ | ⋯ → Block. Hidden from your feed and replies; manage in My ATM → Blocked accounts |
| UGC: act within 24h, published contact | ✅ process / ⚠️ staffing | Admin → **Reports** tab (remove or dismiss). Guidelines promise 24h review. Contact hello@atmwithnopin.com. **Someone must actually check the Reports tab daily.** |
| UGC: users agree to terms with zero tolerance | ✅ | Required checkbox at @username setup (21+, Terms, Guidelines, Privacy), logged as consent `account_terms_age21` |
| Account deletion in-app (Apple 5.1.1(v)) and web link (Play) | ✅ | My ATM → Delete my account. Web: `https://atmwithnopin.com/account/delete` |
| Third-party AI disclosure and consent (Apple 5.1.2(i), Nov 2025) | ✅ | Explicit consent checkbox naming OpenAI on the AI profile flow. Disclosure next to every AI button. Privacy Policy `#ai` |
| No tracking, no analytics in-app | ✅ | Server and tracker skip app requests. No ad or analytics SDKs |
| Anonymous unmoderated chat excluded | ✅ | `/chat` unavailable in-app |
| Admin not exposed | ✅ | `/admin*` and `/api/admin/*` blocked in-app. Admin auth unchanged |
| Real-money gambling | ✅ none | Entertainment content only. The Terms state there is no real-money gaming |
| Minimum functionality (Apple 4.2) | ⚠️ risk | Native share, back handling, offline screen, safe areas, account features. If rejected, add opt-in push (see ARCHITECTURE.md) |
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
- Deletion: **Yes**, in-app and at `https://atmwithnopin.com/account/delete`.
- Collection required? Email is required for an account. Browsing is possible without one.

## Age rating (expected; confirm in each questionnaire)

- **Apple:** answer *Gambling: Infrequent/Mild references* (poker culture and stories; no simulated gambling), *User-generated content: Yes*, *Mature/suggestive themes: Infrequent/Mild*. Accounts are 21+ by Terms. **Expected: 18+.**
- **Google (IARC):** gambling references + UGC + users interact. **Expected: Mature 17+ / PEGI 18.** Target audience: 18+ only (not "designed for children").
- Neither store sees simulated gambling: there are no card games, chips or betting mechanics in the app.

## Encryption export

`ITSAppUsesNonExemptEncryption = false` (HTTPS only, exempt).

## Known gaps to close in Phase 2

1. Legal review of the Terms, Privacy Policy and Community Guidelines (remove the TODO banners only after sign-off).
2. Deleting an account doesn't remove photos already uploaded to Cloudinary; the Privacy Policy says so and offers removal by email.
3. Moderation staffing for the 24h report promise.
4. A final store icon from a designer (the current icon is a clean placeholder).
