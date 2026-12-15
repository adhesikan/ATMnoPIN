# Legal review pack: Terms, Privacy Policy, Community Guidelines

**Status: NOT legally reviewed.** The live pages keep their "TODO: must be reviewed and finalized by qualified legal counsel" banners. Remove them only after counsel signs off, and record who approved which version and when.

Pages (rendered by `server.js`, branch `feature/mobile-phase1`):

| Page | URL | Version | Function |
|---|---|---|---|
| Terms of Service | `/terms` | 1.1 (Dec 2026) | `renderTermsPage` |
| Privacy Policy | `/privacy` | 1.1 (Dec 2026) | `renderPrivacyPage` |
| Community Guidelines | `/community-guidelines` | Dec 2026 | `renderCommunityGuidelinesPage` |
| DMCA Policy | `/dmca` | 1.0 (Jul 2026) | `renderDmcaPage` |

## Questions for counsel

1. **Age 21+ by self-declaration.** Is a checkbox enough, given poker/gambling-adjacent content and US state app-store laws (Texas SB 2420, Utah, Louisiana)? Must we read the store age signal (Apple Declared Age Range, Google Play Age Signals) and block minors? See COMPLIANCE.md "Age requirements".
2. **Terms re-acceptance** (built, switched off until you approve; enabled with `ATM_ENFORCE_TERMS_REACCEPTANCE=1`). Once on, existing users must accept Terms version `2026-12` before posting (logged in `consent_log`, `source_feature: terms_update`). Is this sufficient notice of the change, or do we also need an email?
3. **OpenAI as processor.** Each AI feature asks for checkbox consent naming OpenAI; we send only the text typed for that feature, never the email. Is the Privacy wording adequate for Apple 5.1.2(i), GDPR-style processor disclosure (if EU users are in scope) and the Play Data safety "shared" question?
4. **Consent-log IP and city.** Retained after account deletion "as a legal compliance requirement". Is that a valid basis and retention period? Should it be declared as Approximate/Coarse location in the store forms?
5. **Account deletion scope.** We delete the linked profile and older unclaimed profiles with the same verified email, queue photo deletion, and keep consent logs and anonymous Rail posts. The Privacy Policy says photos are removed "within 30 days" (Cloudinary removal is manual until `CLOUDINARY_API_KEY`/`SECRET` are set; see MODERATION.md). OK?
6. **AI output reports.** Store an excerpt of the AI text plus a hashed IP for signed-out reporters. Disclosure adequate?
7. **App-store review accounts.** Disclosed in the Privacy Policy. Any concern?
8. **Website analytics** (IP geolocation, website only; the apps run none). Cookie/consent banner needed for any jurisdiction we target?
9. **Satire / fictional content** (Poker Wildlife disclaimer) and user stories about real people: defamation exposure, and whether the Guidelines' "no real names without consent" rule is strong enough.
10. **Entertainment only, no real-money gaming.** Confirm the Terms language and that store age ratings (expected 18+ / Mature 17+) are consistent.
11. **Entity and contact.** Sunfish Technologies LLC as operator, governing law and venue, contact `hello@atmwithnopin.com`; DMCA agent registration with the US Copyright Office.

## What counsel needs

The four pages above (export from a deployed preview or the branch), COMPLIANCE.md (store answers), this file, and the data flow summary: Railway (hosting, Postgres), Resend (sign-in email), OpenAI (AI features on consent), Cloudinary (images), Firebase (website chat and analytics only), IP-geolocation providers.
