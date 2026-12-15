# Store listing: ATM with No PIN (draft for App Store Connect and Play Console)

Ready to paste once the accounts exist. Character limits are checked by `scripts/smoke-release-readiness.js`, which fails if a field runs over. Everything here describes features that exist today; change the text if a feature changes. Policy answers (privacy, data safety, age rating) are in [COMPLIANCE.md](COMPLIANCE.md); legal review is still pending ([LEGAL-REVIEW.md](LEGAL-REVIEW.md)).

## Shared facts

| Field | Value |
|---|---|
| App name | ATM with No PIN |
| Bundle ID / package | `com.atmwithnopin.app` |
| Developer / seller | Sunfish Technologies LLC |
| Support URL | https://www.atmwithnopin.com/support |
| Marketing URL | https://www.atmwithnopin.com/ |
| Privacy Policy URL | https://www.atmwithnopin.com/privacy |
| Account deletion URL (Play) | https://www.atmwithnopin.com/account/delete |
| Contact email | hello@atmwithnopin.com |
| Price | Free, no in-app purchases, no ads |
| Devices | iPhone (iPad not supported in 1.0); Android phones |

All URLs use `www`: the bare domain has no working HTTPS.

## Apple App Store

**Name** (30): `ATM with No PIN`

**Subtitle** (30): `Poker stories & community`

**Primary category:** Entertainment. **Secondary:** Social Networking.

**Promotional text** (170):

```
Bad beats, table legends and the Fish Tank: poker stories and a players' community from @ATMwithNoPIN. Build your Poker Profile in a minute. 21+, no real-money gaming.
```

**Keywords** (100, comma-separated, no spaces):

```
poker,bad beats,poker stories,poker community,tournament,cash game,wsop,poker humor,player profile
```

**Description** (4000):

```
ATM with No PIN is poker entertainment for players who live for the stories: the river that never comes, the regular who limps every hand, the tournament that almost was.

STORIES
Read Chronicles and session recaps from @ATMwithNoPIN: tournament runs, cash-game sessions and the bad beats that keep us coming back.

POKER WILDLIFE
Meet the species of the poker room in a satirical field guide to the characters you sit with every week. Which one are you?

THE FISH TANK
Post your hands, beats and table talk in channels for cash games, tournaments and hand discussion. Reply, like and share. Report or block anyone with one tap.

YOUR POKER PROFILE
Sign in with your email (no password) and build a Poker Profile in about a minute. Optional AI help drafts your nickname, playing style and table reputation; you review and edit everything before it goes live.

THE RAIL
Share an anonymous story from the table. Every Rail post is reviewed before it appears.

GOOD TO KNOW
- Accounts are for adults 21 and over.
- Entertainment only: there is no real-money gaming, betting or chips in the app.
- No ads and no tracking in the app.
- Report any post, reply, profile or AI result; we review reports within 24 hours.
- Delete your account any time from My ATM.

Questions: hello@atmwithnopin.com
```

**What's New (1.0):** `First release of ATM with No PIN for iPhone.`

**Age rating:** see COMPLIANCE.md (expected 18+).

**App Review information:** contact = owner; sign-in = a review account (COMPLIANCE.md "App Review access"; create it in admin → ATM Accounts → App Store review access just before submitting). **Notes** (paste, fill in the two values):

```
Sign in: tap Sign In, enter <review email>, tap Send code, then type the 16-digit review pass <pass> in the code box. This test account's posts are visible only to itself.

Accounts are 21+ (checkbox at account setup). Entertainment content only: no real-money gaming, betting or chips.

User-generated content: every Fish Tank post, reply and Poker Profile has a ⋯ menu with Report and Block; every AI result has a Report button. Objectionable terms are filtered when posting. Rail posts are reviewed before they are published. Reports are reviewed within 24 hours (Community Guidelines: https://www.atmwithnopin.com/community-guidelines).

AI features (optional) send only the text the user typed to OpenAI after an explicit consent checkbox; nothing is sent automatically.

Delete account: My ATM → Delete my account.

Native features: share sheet on stories, profiles and posts; offline screen when there is no connection; Android back handled natively.
```

## Google Play

**App name** (30): `ATM with No PIN`

**Short description** (80):

```
Poker stories, Poker Wildlife and the Fish Tank community. 21+, no real money.
```

**Full description** (4000): same text as the Apple description above.

**Category:** Entertainment. **Tags:** Entertainment, Social.

**Contact details:** email hello@atmwithnopin.com, website https://www.atmwithnopin.com/.

**App access:** "All or some functionality is restricted" → add the review account instructions (same text as Apple's notes).

**Ads:** No. **Target audience:** 18+ only. **Content rating (IARC):** see COMPLIANCE.md. **Data safety:** see COMPLIANCE.md. **Account deletion:** in-app + https://www.atmwithnopin.com/account/delete.

**Release notes (1.0):** `First release of ATM with No PIN for Android.`

## Graphics checklist

| Asset | Size | Source | Status |
|---|---|---|---|
| App icon (iOS) | 1024 × 1024, no alpha | `mobile/assets/` → generated | Placeholder; final icon from a designer |
| Play icon | 512 × 512 PNG | same source | Placeholder |
| Play feature graphic | 1024 × 500 | designer | **Needed** |
| iPhone screenshots | 6.9" (1320 × 2868 or 1290 × 2796), 3 to 10 | device or simulator, signed in with your own account | **Needed** |
| Android phone screenshots | 1080 × 1920 or larger, 2 to 8 | device / emulator | **Needed** |

Suggested screenshots, in order: homepage hero, a Chronicle, Poker Wildlife species page, the Fish Tank feed, a Poker Profile, the ⋯ Report/Block menu (shows UGC safety to reviewers). Use real, published content and your own account; never show other users' private data. CI screenshots (`atmwithnopin-ios-smoke`, `atmwithnopin-android-emulator-smoke`) show synthetic test data and are not suitable for the store.
