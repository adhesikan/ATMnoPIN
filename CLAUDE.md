# ATMwithNoPIN

## Project Overview

A poker entertainment brand site for Dhezz (`@ATMwithNoPIN`). The site is a Node.js-served static frontend with a server-rendered blog CMS, Firebase-powered chat and visitor tracking, and a merchandise shop page. Hosted on Railway at `atmwithnopin.com` (DNS via Namecheap).

## Stack

- **Server**: Node.js (`server.js`) — custom HTTP server, no Express. Handles routing, blog API, admin auth, image uploads, and static file serving in a single file.
- **Frontend**: Vanilla HTML/CSS/JS. No build step, no bundler, no framework.
- **Blog storage**: PostgreSQL via `pg` (Railway-provided `DATABASE_URL`) in production; SQLite via `better-sqlite3` locally (auto-selected when `DATABASE_URL` is absent). Legacy fallback to `data/blog-posts.json`.
- **Chat & visitor tracking**: Firebase Firestore, loaded client-side via CDN (`gstatic.com`). Never used server-side.
- **Image uploads**: Cloudinary (optional, set via env); falls back to local `uploads/` directory.
- **Deployment**: Railway — push to `main`, auto-deploys within ~60 seconds.
- **Domain**: `atmwithnopin.com` via Namecheap.

## Pages

| Route | Source | Notes |
|---|---|---|
| `/` | `index.html` + server injection | Blog preview injected at `<!-- BLOG_PREVIEW -->` and `<!-- RECENT_POSTS -->` placeholders |
| `/blog` | server-rendered | Published posts list |
| `/blog/:slug` | server-rendered | Individual post page |
| `/admin` | server-rendered | Password-gated CMS; login form at `/admin` when unauthenticated |
| `/chat.html` | `chat.html` | Firebase real-time chat |
| `/shop.html` | `shop.html` | Merchandise page |
| `/stories/poker-wildlife` | server-rendered | Poker Wildlife landing (published species only) |
| `/stories/poker-wildlife/:slug` | server-rendered | Individual species page; `?preview=1` + admin session shows drafts |
| `/uploads/*` | `uploads/` dir | Locally uploaded images |
| `/login` | server-rendered | Passwordless email-code sign-in (redirects to `/account` if signed in) |
| `/account/setup` | server-rendered | One-time @username + display name, then profile-claim offer |
| `/account` | server-rendered | "My ATM": identity, linked Poker Profile / claim / create, log out |
| `/community` | server-rendered | Community social feed (Sprint 1C.1); `?channel=<slug>` filters |
| `/community/post/:id` | server-rendered | Single Community post + flat replies |
| `/community-wall` | server-rendered | Public **player directory** (unchanged; not the social feed) |
| `/account/delete` | server-rendered | Account deletion (public info page; confirm form when signed in) |

## Design System

All pages share the same CSS variables and font stack. Never deviate from these:

```css
--black:     #0a0a0a   /* page background */
--green:     #00c853   /* primary accent, links, CTAs */
--green-dim: #007a33   /* secondary green for borders/hovers */
--felt:      #0d2e1a   /* poker-felt dark green (hero sections) */
--gold:      #c9a84c   /* secondary accent */
--offwhite:  #f0ece0   /* body text */
--gray:      #888      /* muted/meta text */
```

Fonts (loaded from Google Fonts):
- `DM Mono` — body, UI, monospace elements
- `Bebas Neue` — display headings, brand marks
- `DM Serif Display` — editorial headings (blog, cards)

## File Map

```
server.js              — entire backend (routing, CMS API, rendering, auth, uploads)
index.html             — landing page
chat.html              — Firebase chat room
shop.html              — merchandise page
visitor-tracker.js     — client-side Firestore visit logger (included in index.html)
logo.svg               — site logo (used in nav across pages)
dhezz.jpeg             — Dhezz portrait
ducky-jay.png          — branding asset
FirstHat.png           — hat product photo
hat-mockup.png         — hat mockup
favicon.ico            — favicon
favicon-32.png         — 32px favicon
data/blog-posts.json   — legacy blog store (now empty; real data in DB)
data/blog-posts.sqlite — local SQLite DB
uploads/               — locally uploaded images (not committed)
.env.example           — env var reference only (committed, public; NEVER loaded by the server)
```

## Environment Variables

| Variable | Required | Purpose |
|---|---|---|
| `ADMIN_EMAIL` | Yes | Login email for `/admin` (case-insensitive) |
| `ADMIN_PASSWORD_HASH` | Prod | Hex SHA-256 of the admin password (required in production) |
| `ADMIN_PASSWORD` | Dev only | Plaintext password; ignored in production, overridden by the hash if both set |
| `DATABASE_URL` | Prod | Railway PostgreSQL connection string; absence triggers SQLite mode |
| `CLOUDINARY_CLOUD_NAME` | Optional | Cloudinary account name for image CDN |
| `CLOUDINARY_UPLOAD_PRESET` | Optional | Cloudinary unsigned upload preset |
| `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` | Optional | Signed deletion of Cloudinary photos from the media deletion queue; absent → items wait for an admin |
| `PORT` | Railway | Injected by Railway; defaults to 3000 |

## Blog / Admin System

### Data model (per post)

```js
{
  id: uuid,
  title: string,
  slug: string,           // URL-safe, auto-generated from title if omitted
  excerpt: string,        // shown on list page and homepage preview
  content: string,        // Markdown (custom renderer in server.js)
  tags: string[],
  status: 'draft' | 'published',
  featured_image_url: string,
  featured_image_alt: string,
  gallery_images: { url, alt }[],
  video_urls: string[],   // YouTube / Vimeo — auto-embedded
  created_at: ISO string,
  updated_at: ISO string,
  published_at: ISO string | null,
}
```

### Markdown renderer (`renderMarkdown`)

Custom, minimal — supports: `# h1`, `## h2`, `### h3`, `- / *` unordered lists, `**bold**`, `__bold__`, `*italic*`, `[text](url)` links, and `<br />` for blank lines. No tables, no code fences, no nested lists. Do not replace this with a markdown library without explicit instruction.

### Admin auth

- Config comes only from the real environment (`resolveAdminAuthConfig()`); a local `.env` is read in development only and `.env.example` is never read. Missing/invalid/placeholder config, a hash of a published password, or plaintext-only in production → admin sign-in disabled (503) and no admin session accepted (fail closed). Startup logs `[admin] sign-in enabled|DISABLED: <reason>` (never values).
- Session tokens (32 random bytes) stored in an in-memory `Map` with 8-hour TTL.
- Sessions are lost on server restart (expected — Railway restarts are infrequent).
- `POST /api/admin/login` sets an `HttpOnly; SameSite=Strict` cookie (`Secure` in production); failed attempts are rate-limited per IP and globally.
- All `/api/admin/*` routes (except login/logout) require a valid session cookie.

### Image upload flow

1. Admin uploads via multipart form to `POST /api/admin/upload`.
2. Server tries Cloudinary first (if env vars are set).
3. Falls back to writing to `uploads/` and returning a `/uploads/<filename>` URL.
4. Only JPG, PNG, WEBP accepted. Max 5MB.

## Poker Wildlife

An editorial series of **fictional / composite** poker-table archetypes (The Shark, The Whale, etc.). It is its **own content type** — deliberately not a Chronicles category — but reuses the Chronicles engine patterns.

- **Storage**: `wildlife_species` table, same `(id, data JSONB/TEXT, created_at)` shape as `chronicles`. `loadSpecies()` / `saveSpecies()` mirror `loadChronicles()` / `saveChronicles()` (transactional DELETE + re-INSERT).
- **Seed**: `WILDLIFE_SEED` (10 species) + `seedWildlifeSpecies()`, run from `start()`. **Idempotent by slug** — inserts a species only if its slug is absent, never updates/overwrites an existing row. Seeds are metadata-only drafts (name, slug, animal, tagline, display_order).
- **Model fields**: `name, slug, animal, classification (optional), tagline, short_description, content (markdown), image_url, image_alt, status (draft|published), featured, display_order, published_at, seo_title, seo_description, created_at, updated_at`.
- **Images**: reuse `POST /api/admin/upload`; the record stores only `image_url` (string). Deleting a species never deletes the file.
- **Production image guard**: `speciesPublishBlockReason()` — in production (`isProductionEnv()`), publishing a species whose `image_url` starts with `/uploads/` is rejected (ephemeral Railway storage). Cloudinary HTTPS URLs always allowed; local dev allows `/uploads/`.
- **Admin**: "Poker Wildlife" tab in `/admin` (`renderAdminPage`). API: `GET/POST /api/admin/wildlife`, `GET/PUT/DELETE /api/admin/wildlife/:id` (behind the `/api/admin/` auth gate).
- **Public**: `renderWildlifeLandingPage()` (`/stories/poker-wildlife`), `renderSpeciesPage()` (`/stories/poker-wildlife/:slug`, published only). Draft preview: `?preview=1` + valid admin session (`verifyAdmin`).
- **Homepage caching**: `GET /` / `/index.html` is composed fresh from live DB content every request and is sent with `Cache-Control: no-store, must-revalidate` + `Pragma: no-cache`. Do not remove this — without it a pre-deploy copy (bfcache / HTTP cache / speculative prerender) can paint over the current homepage.
- **Hero** (Sprint 1B.4): single-column, no hero-right panel. CTAs: **Create My ATM** → `/login?next=/ai-profile-generator` (primary) and **Explore Poker Wildlife** (secondary). `section#poker-wildlife` is the only Wildlife feature near the top. `renderHeroCarousel()` and the `.hc-*` CSS/inline script remain but are unused (`<!-- HERO_CAROUSEL -->` removed; the script's `if (!track) return` guard makes it a no-op).
- **Homepage**: the Poker Wildlife feature section is server-injected into the `<!-- POKER_WILDLIFE_FEATURE -->` slot in `index.html` immediately after the hero. The former `<!-- COMMUNITY_PREVIEW -->` placeholder is no longer used (the Community Wall page, routes, nav, admin tab and APIs are all untouched). It renders `section#poker-wildlife` with the intro + "Meet the species" CTA always, plus a grid of up to 4 **published AND featured** species sorted by `display_order`, a dynamic "Explore all N species" CTA, and a non-clickable "Which species are you?" teaser. The grid is omitted when no published+featured species exist. The old `<!-- POKER_WILDLIFE_PREVIEW -->` placeholder was removed.
- **SEO**: `renderLayout(title, body, head='')` now takes an optional third arg for per-page `<head>` markup (canonical + OG + Twitter). Existing 2-arg calls are unchanged; when `head` is passed, the generic fallback `<meta name="description">` is suppressed.
- Every species page shows a fixed satire disclaimer, rendered by the template via `renderPokerSatireDisclaimer()` (text: `POKER_SATIRE_DISCLAIMER`) — never entered into the markdown body. It renders as an `<aside>` with a "Satire Disclaimer" heading, near the bottom of the article, before the prev/next nav and "Explore All Species" CTA. No fields exist for real names / casinos / locations — this is intentional.
- Smoke test: `node scripts/smoke-wildlife.js` (self-contained, spawns its own server against a temp SQLite DB).

## Community / Get Featured

`player_submissions` table (same `id/data/created_at` shape). Flow:

1. Public form at `/ai-profile-generator` ("Start My Poker Profile →") → creates a submission, `status: 'pending'`, returns a private link `/profile/setup/<edit_token>`. **No AI runs at this step** — it just saves + redirects.
2. On `/profile/setup/<token>` the user completes fields; once `computeCompletionScore >= 40` the **Generate My AI Poker Personality** button unlocks (Section 4) → `POST /api/profile/<token>/ai-personality` (`ai_personality.status: 'pending_review'`). AI Chronicles work the same (`POST .../ai-chronicle`, `ai_chronicles[].status: 'pending_review'` after they pick a rewrite). Then **Submit for Review** (`submitted_for_review: true`).
   - **AI requires `OPENAI_API_KEY`** (see `.env.example`). Handler order: 404 check → `<40%` → 400 → key missing → **503** ("temporarily unavailable") → daily limit → 429. `aiRateLimitExceeded()` only peeks; `consumeAIRateLimit()` is called **only after a successful OpenAI call**, so blocked/failed attempts never burn the 5/day quota (`aiRateLimiter` is an in-memory Map keyed by `edit_token`, resets on deploy).
3. Admin: `/admin` → **Community** tab → **📬 Ready for Review** filter → expand a card → **Approve** (`status: 'approved'`, stamps `approved_at`). That publishes the player to `/community-wall` and `/players/<slug>`.
4. Each card also has an **AI Content Review** block: **Approve AI Personality** / **Reject** (`subAIApprove`/`subAIReject` → PUT `ai_personality_status`) and per-story **Approve Story** / **Reject** (`subChronicleApprove`/`subChronicleReject` → PUT `chronicle_id`+`chronicle_status`). The public profile only renders `ai_personality`/`ai_chronicles` entries whose `status === 'approved'`.
5. The `/profile/setup` page tells the submitter their profile stays private until an admin approves it, then appears on the Community Wall + their `/players/<slug>` page.

Community routes/APIs/data are independent of Poker Wildlife; do not merge them.

## User Identity Foundation

Server-side primitives (block after `migrateLegacyPosts()` in `server.js`); the HTTP flow on top of them is under **Passwordless Auth** below. Community posts/replies/likes are under **Community (Sprint 1C.1)**; follows/DMs do not exist yet.

- **Tables** (both DBs, `CREATE TABLE IF NOT EXISTS`, targeted single-row queries — never the load-all/save-all pattern): `users` (unique `email_normalized`, nullable unique `username_normalized`, `status` active|suspended|banned, `trust_level` new|verified|established|trusted — TEXT, no enums), `user_sessions` (stores only SHA-256 `token_hash`), `email_verification_codes` (`code_hash` = SHA-256 of `<row id>:<code>`, `purpose` signup|login|claim_profile, 10-min TTL, max 5 attempts, single-use), `user_profile_links` (bridge: one user ↔ one `player_submissions.id`, both unique).
- **Profile ownership** goes through `user_profile_links`; `player_submissions` is unchanged (no `user_id`). `findPlayerSubmissionsByNormalizedEmail()` is read-only (id/name/nickname/slug/email/status, never `edit_token`). The existing `edit_token` setup flow remains fully supported.
- **Cookie**: `atm_session` via `buildUserSessionCookie()` / `buildUserSessionLogoutCookie()` — HttpOnly, SameSite=Lax, Path=/, 30 days, `Secure` only when `isProductionEnv()`. Separate from `admin_session`.
- **Email**: `sendVerificationEmail()` POSTs to Resend's HTTPS API with `fetch` (no SDK). Needs `RESEND_API_KEY` + `AUTH_EMAIL_FROM`; missing → `EMAIL_NOT_CONFIGURED`. Never log tokens, codes, or their hashes.
- `server.js` only calls `start()` when run directly (`require.main === module`) and exports the identity helpers for tests.
- Smoke test: `node scripts/smoke-user-identity.js` (temp SQLite, fetch stubbed, no network).

## Passwordless Auth (Sprint 1B)

Helpers follow `sendVerificationEmail()`; routes/pages live in `handleAuthRoutes()` (called first in the request handler). All responses are `Cache-Control: no-store`; tokens, codes and edit_tokens never go in URLs, JSON, or logs.

- **Flow**: `/login` → `POST /api/auth/request-code` (creates the user if absent — `trust_level: new`, no username — issues a `login`-purpose code, emails it; generic response that never reveals account existence; provider failure → 503) → `POST /api/auth/verify-code` (newest unused login code via `getLatestLoginVerification`; wrong code bumps attempts; success marks used, sets `email_verified_at`, `new → verified`, `last_login_at`, sets `atm_session`; returns only `needs_username`/`has_profile`) → `/account/setup` if no username → `/account`.
- **Session**: `getCurrentUser(req)` resolves `atm_session` (hash lookup, active session, user `status === 'active'`), returns null otherwise, never throws. `GET /api/auth/me` returns safe fields only. `POST /api/auth/logout` revokes + clears the cookie, idempotent. `admin_session` is untouched.
- **Rate limits** (in-memory, `AUTH_RATE_LIMITS`, reset on deploy): send — 60s cooldown + 5/hour per email, 15/hour per IP; verify — 30/hour per IP (plus the per-code 5-attempt cap). State-changing auth POSTs require `Content-Type: application/json`.
- **Username**: `POST /api/account/username` sets @username + display name (1–50 chars) **once**; changes are not supported yet (409).
- **Profile claiming**: `GET /api/account/profile-candidates` (unclaimed `player_submissions` matching the *verified account* email; safe fields only) and `POST /api/account/claim-profile` (requires username, one profile per user, re-checks the email match, relies on `user_profile_links` uniqueness for races). Never auto-claims.
- **Generator auto-link**: after `/request-feature` saves a submission, `autoLinkNewProfileForUser()` links it if the requester is a signed-in verified user whose email matches and neither side is linked. Unauthenticated generator + `edit_token` flow unchanged.
- **Nav** (duplicated across `renderLayout`, `index.html`, `shop.html`): **Create My ATM** CTA (`data-account-cta`, default `/login?next=/ai-profile-generator`) + **Sign In** (`data-account-nav`). `account-nav.js` swaps them to `/ai-profile-generator` and **My ATM** → `/account` when `/api/auth/me` says authenticated.
- Smoke test: `node scripts/smoke-auth-flow.js` (in-process server, temp SQLite, Resend stubbed).

## AI-First Poker Profile (Sprint 1B.2 + 1B.3 instant activation)

`GET /ai-profile-generator` is account-first (Sprint 1B.4): logged out/unverified → 302 `/login?next=/ai-profile-generator`; verified without @username → 302 `/account/setup?next=/ai-profile-generator`; verified + @username → `renderAIFirstProfilePage()` (or `renderPokerProfileExistsPage()` if already linked). The legacy `renderAIProfileGeneratorPage()` + `POST /request-feature` backend is kept (still creates `pending` rows) but is no longer served on GET.
- **`next` handling**: `/login` and `/account/setup` accept `?next=`, validated by `safeLocalNextPath()` (single leading `/`, no `//`, backslashes, control chars, or dot-segment tricks; re-checked after URL normalization). Invalid → ignored (default `/account`). Values reach client JS only via `inlineScriptJson()`. Helpers sit just before `handleAuthRoutes()`; routes are inside it.

- **Minimal inputs**: optional nickname, game type (cash|tournaments|both), style (aggressive|tight|loose|tricky|no_idea), optional clue (≤500), explicit consent checkbox. Never asks for name/email — those come from the session (`display_name`, verified `email`) and body identity fields are never read.
- **Gate** (`requireProfileCreatorJson`): verified user, username set, no `user_profile_links` row (409). JSON-only, `no-store`.
- `POST /api/account/generate-poker-profile` → AI **draft** only (8 fields: nickname, tagline, playing_style, biggest_strength, biggest_weakness, funniest_habit, table_reputation, bio; limits in `POKER_PROFILE_FIELDS`). Prompt forbids invented wins/casinos/money/events. Output is tag-stripped and clamped; malformed → 502. Creates nothing. Rate limit `profile_ai_user` 5/hour per user (incl. regenerate) in `AUTH_RATE_LIMITS`; a hit is released only if the OpenAI call throws.
- **Preview** is client-side (KEEP IT / REGENERATE / EDIT); edits are re-validated at save.
- **Poker Wildlife Alter Ego** (optional; step skipped when nothing is published): `POST /api/account/wildlife-alter-ego` with `mode: surprise|choose`. Species come only from `getPublishedWildlifeForProfiles()` (published, by `display_order`; drafts never shown). AI-returned slugs are checked against that list (invalid → 502). "Choose" falls back to `defaultWildlifeExplanation()` if AI is unavailable. Limit `wildlife_ai_user` 10/hour.
- `POST /api/account/save-poker-profile` → one legacy-compatible `player_submissions` row (`status: approved`, consent_* fields as in `/request-feature` plus `consent_source: 'account_ai_profile'`, legacy story/casino/goal fields left empty, extra `tagline`/`table_reputation`/`bio`, and `wildlife_alter_ego: { species_slug, species_name, explanation }` only when chosen — slug re-checked against the current published list). Written with a **single-row INSERT** (`insertPlayerSubmissionRow`), not `saveSubmissions()`, then linked; if linking fails the row is deleted. An in-process per-user lock blocks concurrent saves. Returns only `{ ok, profile_url, public_url }` (`profile_url` = `/profile/setup/<edit_token>`, `public_url` = `/players/<slug>`).
- **Instant activation (Sprint 1B.3)**: verified account → @username → AI draft → user reviews/accepts → optional Wildlife alter ego → save → **immediately approved and public**, linked to the account. `buildAccountPlayerSubmission()` sets `status: 'approved'` and `approved_at` at save time (server values; browser-supplied status/id/approved_at are ignored). `submitted_for_review: true` + `submitted_at` are still set for compatibility with the normal submit → approve lifecycle; these rows never show in Ready for Review because that filter is `submitted_for_review && status !== 'approved'`. The public page is live at `/players/<slug>` and on `/community-wall` right away. Success screen and `/account` say "Your Poker Profile is live." with **VIEW MY POKER PROFILE**; `/account` keeps the "stays private until an admin approves it" copy for linked profiles that are genuinely pending (e.g. claimed legacy ones).
- `/profile/setup/<edit_token>` remains available for optional enrichment (photo, casino, stories); it shows the approved profile as "Live ✓" with no submit button, and re-hitting the legacy `/submit` endpoint does not demote it.
- Admin moderation is unchanged: admins can still reject/unapprove, feature, badge, and approve/reject AI personality and stories from the Community tab.
- The legacy unauthenticated `/request-feature` flow is unchanged: it still creates `status: pending` profiles (not auto-submitted, not auto-approved) that follow the normal Submit for Review → admin approval path.
- Existing records were not migrated; the change only affects rows created by the AI-first save after 1B.3.
- Smoke test: `node scripts/smoke-ai-profile.js` (temp SQLite, OpenAI + geo fetch stubbed).

## Community (Sprint 1C.1)

Lightweight, **mobile-first** Twitter/X-style feed. Routes/pages/helpers sit just before `const server` (`handleCommunityRoutes()`, called right after `handleAuthRoutes()`); data helpers follow `autoLinkNewProfileForUser()`.

- **`/community` is the social feed; `/community-wall` remains the player directory** (still linked from player-profile contexts). The primary nav "Community" item (`renderLayout`, `index.html`, `shop.html`) points to `/community`.
- **Identity**: ATM `users` + @username via `getCurrentUser()`. Reading is public. Writing (post/reply/like) needs an active, email-verified user **with a username** — 401 `auth_required` when signed out/suspended/banned (`getCurrentUser` returns null), 403 `setup_required` (+ `setup_url`) without a username. **A Poker Profile is NOT required.** Author identity always comes from the session, never the body.
- **Tables** (both DBs, relational, targeted queries only, no FKs — references enforced in app code): `community_channels` (unique `slug`, `display_order`, `is_active`), `community_posts`, `community_replies` (both with nullable `deleted_at` for future soft-delete moderation — deleted rows are never returned), `community_likes` (PK `(post_id, user_id)` — duplicate likes impossible).
- **Official channels only**: `COMMUNITY_CHANNEL_SEED` (general, cash-games, tournaments, hand-talk, poker-wildlife) seeded by `seedCommunityChannels()` from `start()` with `ON CONFLICT (slug) DO NOTHING` — never duplicates or overwrites admin edits. No user-created channels.
- **Feed**: chronological, newest first, 30 by default (API `?limit` max 50), no infinite scroll. Replies are flat (belong to the post), oldest first. Like endpoint toggles and returns `{ liked, like_count }`.
- **API** (`no-store` JSON): `GET /api/community/channels`, `GET|POST /api/community/posts` (`?channel=`), `GET /api/community/posts/:id`, `POST /api/community/posts/:id/replies`, `POST /api/community/posts/:id/like`. Writes require `Content-Type: application/json`; bodies capped at 8KB (413).
- **Content**: 500 chars max (code points) for posts and replies, trimmed, empty rejected, control chars stripped; rendered escaped as plain text (`white-space: pre-wrap`).
- **Public author shape**: `username`, `display_name`, `profile_url` (`/players/<slug>` only when the linked profile is `approved`; otherwise null). Never email, user/session/profile ids, edit_token or admin notes.
- **Rate limits** (`AUTH_RATE_LIMITS`, in-memory): `community_post_user` 10/h, `community_reply_user` 30/h, `community_like_user` 120/h; validation failures never count and server failures release the hit.
- **Not built yet**: DMs, follows, user channels, reposts, hashtags, notifications, realtime/WebSockets, uploads, polls, moderation UI, reports/blocking.
- Smoke test: `node scripts/smoke-community.js` (in-process server, temp SQLite, fetch stubbed).

## Mobile apps (Phase 1, `mobile/`)

Capacitor 9 iOS/Android shell (`com.atmwithnopin.app`, "ATM with No PIN"). Docs: `docs/mobile/` (ARCHITECTURE, COMPLIANCE, PHASE2, README, RELEASE, MODERATION, LEGAL-REVIEW).

- **Shape**: no `server.url`. Bundled `mobile/www/` launcher → `location.replace('https://atmwithnopin.com/')`; `server.allowNavigation` = atmwithnopin.com + www (other hosts open in the system browser); `server.errorPath` = bundled offline screen. Plugins: **Share only**, exact-pinned (Android back is native in `MainActivity`). `allowNavigation` is not officially supported by Capacitor for production; fallback (TWA / plain WKWebView) in ARCHITECTURE.md. iOS is iPhone-only. Cookie auth unchanged (pages are first-party in the WebView).
- **UA marker** `ATMwithNoPINApp/` (`isNativeAppRequest`): **presentation/privacy only, never authorization**. In-app: no `logPageVisit`, homepage strips `visitor-tracker.js`, `/chat*` + `/admin*` → 404 page, `/api/admin/*` → 403 (`handleNativeAppExclusions`, runs before `handleAuthRoutes`).
- **`APP_SHELL_HEAD`** (safe areas, `viewport-fit=cover`, `[data-web-only]`/`[data-app-only]`) goes after `THEME_EARLY_SCRIPT` in `renderLayout`; `index.html`/`shop.html` hold a copy — keep identical. `app-shell.js` (loaded everywhere, no-op on web): native share for `[data-native-share]`, same-site `target=_blank` stays in-app.
- **Static allowlist** `isPublicStaticPath()`: only root-level html/css/images, flat `/uploads/*` images (no html/svg), and `/account-nav.js`, `/visitor-tracker.js`, `/app-shell.js`. Add any new public script there.
- **UGC safety**: `content_reports` (unique per reporter+target; once that report is resolved, the same reporter's new report **reopens** the row with the new reason/note/time instead of being swallowed as `already_reported`, then notifies; the index is kept so older code can still start) + `user_blocks` (both DBs). `POST /api/community/(posts|replies|profiles)/:id/report`, `POST /api/community/users/:username/(block|unblock)`, `GET /api/community/blocks`; blocked authors are filtered from the blocker's feed/replies (`COMMUNITY_NOT_BLOCKED_SQL`). Objectionable-term filter `containsBlockedCommunityTerm` in `cleanCommunityBody`. Admin **Reports** tab: `GET /api/admin/reports`, `POST /api/admin/reports/resolve` (remove = soft-delete post/reply or reject profile; dismiss).
- **Moderator report emails**: `scheduleModeratorNotification()` is called (never awaited) after `createContentReport`, `createAIOutputReport` and `reportRailPost` save a report. Resend via `RESEND_API_KEY` + `AUTH_EMAIL_FROM` to `MODERATOR_EMAIL` (comma list ≤ 5, default `ADMIN_EMAIL`). The email holds only category, item type, UTC time, backlog count and a link to `/admin#reports` (or `/admin/rail`). Never content, notes, reporter or ids. Dedupe: claim row in `moderator_notifications` (PK `dedupe_key` = `<target_type>:<id>`, Rail `rail_post:<id>:<UTC day>`) inserted before sending; `resolveContentReports` deletes it. Statuses `sending` → `sent` | `retry` | `throttled` | `failed_final`. The first attempt runs right after the report; `runModeratorNotificationSweep()` (every 60 s, `startModeratorNotificationSweep()` in `start()`) retries with backoff `MODERATOR_EMAIL_RETRY_MS` (default 60 s) ×4ⁿ up to `MODERATOR_EMAIL_MAX_ATTEMPTS` (4), sends `throttled` rows when the DB-counted hourly cap `MODERATOR_EMAIL_HOURLY_MAX` (20, counts `sent` rows) allows (gives up after 24 h), and recovers `sending` rows older than 10 min. Claims are compare-and-set on `(status, updated_at)` so concurrent requests/instances never work one row twice. A new report of an item whose alert reached `failed_final` (or legacy `failed`) claims it again. Delivery is **at-least-once** (a timed-out attempt the provider accepted can duplicate); retried emails use a generic category. Dashboard banner `#modSummary` ← `GET /api/admin/reports/summary` (`email_alerts.failed_24h` / `retrying` / `throttled_24h`). Logs: `[moderation] report alert sent|not sent: <reason> (<target_type>)`, no addresses, ids or content. Smoke test: `node scripts/smoke-moderator-notifications.js`.
- **Client IP** (`getClientIp`, used by `getAuthClientIp` and every IP-based limit/log): `CLIENT_IP_SOURCE` = `x-real-ip` (default when a Railway env var is present; Railway's edge sets it), `x-forwarded-for` (right-most entry only, one trusted proxy) or `socket` (default elsewhere). In `x-real-ip` mode a missing header falls back to the right-most `X-Forwarded-For` entry (warned once), so per-IP limits never collapse onto the proxy address. The client-controlled first `X-Forwarded-For` entry is never used. Admin-only `GET /api/admin/client-ip-check` shows the source and resolved address of the caller (post-deploy spoofing check). Smoke tests that simulate clients with `X-Forwarded-For` set `CLIENT_IP_SOURCE=x-forwarded-for`.
- **Report abuse controls**: anonymous reporters are `reporterKey(kind, value)` = HMAC-SHA256 with `REPORTER_HMAC_KEY` (env only, ≥ 32 chars; without it a per-process random key is used and a warning logged once). Signed-in reporters are keyed by account id (shared IPs). Hourly limits `RAIL_REPORT_LIMIT_PER_HOUR` / `AI_REPORT_LIMIT_PER_HOUR` / `COMMUNITY_REPORT_LIMIT_PER_HOUR` (default 20) are counted in the database (multi-instance; concurrent requests can overshoot by the number in flight). **Rail** `POST /api/rail/posts/:id/report` (anonymous): JSON only (415), `reportType` in `RAIL_REPORT_TYPES` + details ≤ 500 (400), approved post (404), duplicate = same reporter+post+UTC day via `report_guard` PK (`INSERT … ON CONFLICT DO NOTHING`, 200 `already_reported`), limit (429), generic 500 (guard row removed if the report insert fails). `rail_reports.data` stores `reporterKey`, never an IP (rows written before this change still hold `reporterIp`: see `docs/mobile/RAW-IP-RETENTION-PROPOSAL.md`). `report_guard` rows older than 3 days are purged opportunistically. **AI** `POST /api/ai/report`: `target_id = 'ai-' + sha256(feature + content)` so the `content_reports` unique index catches duplicates; anonymous reporter `anon:<HMAC>`. Smoke test: `node scripts/smoke-moderation-hardening.js` (also the M9 native-dialog guard).
- **No native dialogs in the app**: `alert`/`confirm`/`prompt` can freeze the iOS web view (`docs/mobile/NATIVE-DIALOG-RISKS.md` on the CI branch). App-accessible pages use `renderSafetyWidget()` (report dialog: kinds community, `data-report-kind="rail"`, `[data-ai-report]`; block dialog) and `atmNotify(message, 'error'|'ok')` (`ATM_NOTIFY_SCRIPT`, a dismissible live region). Include the widget once per page (it is on `/rail`, `/profile/setup`, `/ai-profile-generator`, Fish Tank, player and account pages). `smoke-moderation-hardening.js` fails on any native dialog call in app-accessible pages or `index.html`/`shop.html`/`app-shell.js`/`account-nav.js`; admin pages are excluded (blocked in-app).
- **Account deletion**: `/account/delete` + `POST /api/account/delete` (`confirm: 'DELETE'`) → `deleteUserAccount()` under `withSubmissionsWriteLock`, one transaction: likes, replies, posts, blocks, filed reports, sessions, codes, terms acceptance, profile link, user, plus every profile from `profilesOwnedForDeletion()` (linked + unclaimed same-email). Writes `player_submission_tombstones` and enqueues uploaded media (`collectUploadedMediaUrls`). Consent logs kept.
- **Media deletion queue** `media_deletion_queue` (url unique): `processMediaDeletionQueue()` runs 30 s after start then every 10 min; local unlink or signed Cloudinary destroy (own cloud only); skips media still referenced anywhere (`in_use`); backoff 5 min·2^n ≤ 24 h, 8 attempts → `failed`. Admin Reports tab → Photo cleanup; `GET /api/admin/media-deletions`, `POST /api/admin/media-deletions/run`, `POST /api/admin/media-deletions/:id/(retry|mark_removed)`.
- **`saveSubmissions` is snapshot-aware**: rows from `loadSubmissions()` carry hidden `SUBMISSION_SNAPSHOT` (ids loaded) and `SUBMISSION_ORIGINAL` (row as loaded) Symbols, copied by `{ ...spread }`. Saves skip unchanged rows, three-way merge changed rows onto the current DB row (`mergeSubmissionChanges`, `FOR UPDATE` on Postgres), never resurrect rows deleted meanwhile or tombstoned ids, and delete only ids the caller loaded and dropped. There is **no delete-all fallback**: untagged lists are upsert-only. Delete one profile with `deleteSubmissionById()`. Always save arrays that came from `loadSubmissions()`.
- **Terms gate**: `/api/account/username` requires `accept_terms: true` (21+, Terms, Guidelines, Privacy) and logs consent `account_terms_age21`; acceptance stored in `user_terms_acceptance` at `ACCOUNT_TERMS_VERSION`. Users without the current version get 403 `terms_required` on post/reply/like and the AI profile creator (report/block allowed via `allowPendingTerms`) and accept at `/account/terms` (`POST /api/account/accept-terms`). Bump `ACCOUNT_TERMS_VERSION` only with a Terms change. **Re-acceptance by existing users is off by default** (pending legal review): `userTermsSatisfied()` only checks the version when `ATM_ENFORCE_TERMS_REACCEPTANCE=1` (read per request). New accounts always confirm 21+ and the Community Guidelines at @username setup; the Terms/Privacy agreement (and `user_terms_acceptance` row) is added only when the flag is on, and `/account/terms` + `POST /api/account/accept-terms` (409 `terms_not_in_force`) are closed while it is off.
- **AI consent**: every AI endpoint requires `ai_consent: true` (Wildlife: `permission: true`) → 400 `ai_consent_required`; consent logged (`ai_openai_sharing`). Admin generation needs `ai_consent_at` or an AI-first profile (409 otherwise). **AI output reports**: `renderAIReportButton` + `AI_REPORT_SCRIPT` → `POST /api/ai/report` (`content_reports`, target_type `ai_output`).
- **App-review accounts**: `review_accounts` (by email) + `review_passes` (16-digit, SHA-256 hashed, ≤30 days, revocable). `request-code` never emails them; `verify-code` accepts the pass. `getCurrentUser` returns null for review accounts without an active pass. Their posts/replies/likes (`COMMUNITY_NOT_BLOCKED_SQL`, `communityNotReviewSql`) and profiles (`withoutReviewProfiles` on `/community-wall`, `/players/*`) are visible only to themselves. Admin: ATM Accounts → App Store review access.
- **Build**: `mobile/` needs Node ≥24 (`npx -y -p node@24 ...`); `mobile/node_modules` is not committed. `node mobile/scripts/verify-config.mjs production|ci` after `cap sync`. CI: `.github/workflows/mobile-native-build.yml` (Android debug APK in production config; iOS simulator build + launch/offline test against `mobile/scripts/ci-synthetic-server.cjs`, never production).
- Smoke tests: `node scripts/smoke-mobile-readiness.js`, `node scripts/smoke-release-readiness.js`. Any suite runs on Postgres with `SMOKE_PG_URL=<local postgres>` (`scripts/lib/test-db.js`, local hosts only). CI `web-tests.yml` runs all suites on SQLite + a Postgres service container.

## Firebase Configuration

Firebase is client-side only. The config is hardcoded in `visitor-tracker.js` and `chat.html` (public API keys — this is intentional for Firebase web apps; security is enforced via Firestore rules).

- **Project**: `atmwithnopin-c5bd7`
- **Firestore collections**:
  - `visits` — visitor audit log (written by `visitor-tracker.js`)
  - `channels` — chat messages and metadata
  - `pins` — pinned messages per channel

## Coding Rules

1. **No frameworks or build tools.** All pages are plain HTML/CSS/JS. Do not introduce React, Vue, Webpack, Vite, or any bundler.
2. **No new dependencies** without explicit approval. The only npm packages in use are `pg`, `better-sqlite3`, and `firebase` (client CDN).
3. **Keep everything in `server.js`.** Routing, rendering, API handlers, and helpers all live in a single file by design. Do not split into modules unless asked.
4. **Server-rendered HTML only for blog routes.** The blog list, blog post, and admin pages are rendered as template strings in `server.js`. Do not add client-side routing.
5. **Sanitize all user input before rendering.** Use the existing `escapeHtml` / `sanitizeHtml` helpers. Never inject raw user content into HTML strings.
6. **Never commit real secrets.** `.env.example` is public documentation with empty values and is never loaded — never put credentials (admin, `DATABASE_URL`, API keys) in any committed file. Local secrets go in `.env` (git-ignored).
7. **Preserve the CSS variable system.** Any new UI must use the existing `--black`, `--green`, `--gold`, `--offwhite`, `--gray` variables — no hardcoded hex values in new code.
8. **Mobile-first breakpoints.** The existing breakpoint is `@media (max-width: 980px)`. Match this in any new layout work.
9. **Silent-fail visitor tracking.** The `visitor-tracker.js` IIFE is wrapped in try/catch intentionally — never let analytics errors surface to the user.
10. **Database writes are transactional.** The `savePosts` function issues a full DELETE + re-INSERT in a transaction. When modifying blog storage, maintain this atomicity.

## Deployment Notes

- **Deploy trigger**: `git push origin main` — Railway picks it up automatically.
- **No build step**: Railway runs `node server.js` directly (`npm start`).
- **Node version**: `>=18.0.0` (required for `crypto.randomUUID()` and `AbortSignal.timeout()`).
- **Persistent storage**: The `uploads/` directory is ephemeral on Railway — use Cloudinary for images that must survive redeploys.
- **Database**: Railway PostgreSQL is provisioned as a service addon. The `DATABASE_URL` env var is injected automatically.
- **SQLite is local-only**: `data/blog-posts.sqlite` should never be committed. Local dev uses SQLite; production always uses PostgreSQL.
- **Session loss on redeploy**: In-memory admin sessions reset on every deploy. Admins must log in again after a Railway redeploy.

## Social & Brand

- X / Twitter: `@ATMwithNoPIN`
- TikTok: `@ATMwithNoPIN`
- YouTube: `@ATMwithNoPIN`
- Brand entity: Sunfish Technologies LLC
- Subject matter: poker entertainment — Foxwoods sessions, tournament recaps, bad beats, table stories
