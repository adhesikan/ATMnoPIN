# Release plan: security hotfix, then the mobile feature branch

Nothing here has been run against production. Every production step needs the owner's explicit approval and is run by the owner.

## Branches

| Branch | Base | Purpose | Ships when |
|---|---|---|---|
| `hotfix/static-allowlist-admin-ratelimit` | `main` @ 9294f44 | Stop serving internal files; rate-limit and constant-time admin login; placeholder `.env.example` | **Deployed 2026-12-15** (see Production history). Runbook: `docs/security/HOTFIX-2026-12-static-files-admin-login.md` |
| `hotfix/admin-auth-config` | `main` @ a205613 | Never load `.env.example`; production requires `ADMIN_EMAIL` + `ADMIN_PASSWORD_HASH` and fails closed; `Secure`/`SameSite=Strict` admin cookie | **Next**, alone, after approval. Runbook + audit review: `docs/security/HOTFIX-2026-12-admin-auth-config.md` |
| `feature/mobile-phase1` | `main` + both hotfixes merged in | Server changes for the apps + `mobile/` + CI | **Last**, after both hotfixes are live, legal review is done and the store accounts exist |

### Reconciliation

1. The hotfix is already merged into `feature/mobile-phase1`; `isPublicStaticPath()` is identical on both.
2. After the hotfix merges to `main`: `git checkout feature/mobile-phase1 && git merge origin/main` should be conflict-free (same commits). Re-run the suites.
3. If the hotfix changes during review, merge the hotfix branch into the feature branch again (never rebase either branch; no history rewrites).
4. The feature branch is then merged to `main` with `--no-ff` (or a PR), so each can be reverted independently.

## Production history

| When (UTC) | main commit | Railway deployment | Result |
|---|---|---|---|
| 2026-09-26 | 9294f44 | 468c2ff2 | Railpack 0.40.0, success (pre-hotfix) |
| 2026-12-15 01:23 | 950dbb7 (hotfix merge) | b0c94642 | **Build failed**: Railpack 0.46.1 bug (below). Production stayed on 468c2ff2 |
| 2026-12-15 01:50 | a205613 (`.dockerignore`) | e2b7f174 | Success. Hotfix live; internal files 404; admin login limited |
| 2026-12-15 03:38 | a205613 (owner set admin variables in Railway) | 04c0401f | Success. Admin login no longer falls back to the public `.env.example` values |
| 2026-12-15 04:13 | 66737fd (`hotfix/admin-auth-config` merge) | 5a64a031 | Success. No `.env.example` loading; admin fails closed without its variables; `Secure; SameSite=Strict` admin cookie. **Rollback target for the feature deploy** |
| 2026-12-15 07:50 | 5b882bc (`feature/mobile-phase1` @ 6204aba merge) | 9b57767b | Success. Mobile Phase 1 + 2 server changes. Data preserved (12 profiles on wall, 2 posts, 8 blog posts, 9 species, 17 chronicles); 0 5xx in the first 9.5 h |

**Railpack 0.46 build failure.** `node_modules/` is committed to git. Railpack ≥ 0.46 adds a default `node_modules` exclude but scans for `**/patches` before applying it, found `node_modules/better-sqlite3/deps/patches` and emitted a `COPY` that the build context no longer contained ("not found"). A root `.dockerignore` containing `node_modules` is applied before scanning, so the plan no longer references it. **Keep `.dockerignore`.** Long-term cleanup: stop tracking `node_modules/` in git (it includes a macOS `better-sqlite3` binary that must never reach the Linux image).

**Admin credentials.** Until 03:38 UTC on 2026-12-15, production had no admin variables in Railway and `server.js` filled them from the committed, public `.env.example`. The owner has since set `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH` and a junk `ADMIN_PASSWORD` in Railway. `hotfix/admin-auth-config` removes the fallback; **keep those variables set**, or admin sign-in is disabled (the website keeps working).

**Production URL:** the Railway service answers on `https://www.atmwithnopin.com`. The bare domain `atmwithnopin.com` is a Namecheap redirect that only works over http (https times out); fixing it is a DNS change for the owner.

## Moderator report emails (`feature/moderator-report-email`)

- **New table** `moderator_notifications` (created at startup with `CREATE TABLE IF NOT EXISTS`, additive; older code ignores it).
- **Works without new variables:** alerts go to `ADMIN_EMAIL` through the existing `RESEND_API_KEY` + `AUTH_EMAIL_FROM`. Optional: set `MODERATOR_EMAIL` (owner, in Railway) to use a different address or several.
- **Also fixes** the local-SQLite Rail report insert, which wrote `'pending'` into `post_id`/`created_at`. Production (Postgres) was not affected.
- **Rollback:** redeploy 9b57767b (5b882bc). The new table can stay.

## What deploying the feature branch changes for the live website

- Everything in `hotfix/admin-auth-config` (already live by then): admin sign-in needs `ADMIN_EMAIL` + `ADMIN_PASSWORD_HASH` in Railway.

- **New tables** (created at startup with `CREATE TABLE IF NOT EXISTS`, no migration, no change to existing rows): `content_reports`, `user_blocks`, `user_terms_acceptance`, `media_deletion_queue`, `player_submission_tombstones`, `review_accounts`, `review_passes`.
- **`saveSubmissions` rewrite** (was: delete every profile and re-insert the caller's copy). Now: unchanged rows are not written; a changed row is three-way merged, so only the fields that request changed are applied to the row as it is now; rows deleted meanwhile are not resurrected; only rows the caller loaded and dropped are deleted; there is no delete-all path. Admin profile deletion deletes one row. Concurrency tests (different rows, same row/different fields, parallel saves + inserts, empty list, admin delete during an insert) pass on SQLite and Postgres. Two edits to the *same field* of the same profile at the same moment: the later one wins.
- **Updated Terms are NOT enforced on existing users** (pending legal review). Existing accounts keep posting, replying, liking and using the AI profile creator as before, with no prompt. **New** accounts confirm only "I'm 21 or older and I'll follow the Community Guidelines" at @username setup (logged as consent `account_age21_guidelines`). They do not agree to the unapproved Terms/Privacy text, and `/account/terms` is closed. After legal approval, the owner sets `ATM_ENFORCE_TERMS_REACCEPTANCE=1` in Railway. From then on, new accounts agree to the Terms, Guidelines and Privacy Policy at setup, and existing users accept once at `/account/terms` before posting, replying, liking or using AI profile creation (reading, reporting and blocking stay open). Enable it before the first store submission, because the stores expect every user who can post to have agreed to the terms.
- **Schema compatibility (verified on local Postgres):** the new tables are created with `IF NOT EXISTS` (a second start changes nothing), and production code 66737fd starts, serves every page and writes users, posts, replies, likes and profiles with the new tables present (rollback).
- **AI features** now need an explicit OpenAI-consent checkbox. Admin "generate profile" is refused for profiles whose owner never consented (409).
- Reports, blocks, the objectionable-term filter, account deletion, AI-output reports, photo-cleanup queue, review accounts, privacy/terms v1.1 (with the counsel-review banners still shown).
- **Canonical host is `https://www.atmwithnopin.com`** (`SITE_ORIGIN` in `server.js`): share links, canonical/OG URLs and the account-deletion link text use www, because the bare domain has no working HTTPS. In the app, `app-shell.js` rewrites any remaining bare-domain link to www on tap.
- **New public page `/support`** (contact, sign-in help, reporting/blocking, account deletion, legal links). It is the Support URL for both store listings.
- **Optional new env vars** (set by the owner in Railway, never committed): `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` (signed deletion of Cloudinary photos on account deletion). Without them Cloudinary deletions wait in the admin queue.

## Backup (owner, before the feature deploy)

Railway → Postgres service → **Backups** → create a manual backup, or locally (copy `DATABASE_URL` from Railway → Postgres → Variables yourself; don't paste it anywhere else):

```sh
read -rs DBURL   # paste, Enter
pg_dump --format=custom --no-owner "$DBURL" -f "atm-backup-$(date +%Y%m%d-%H%M).dump"; unset DBURL
pg_restore --list atm-backup-*.dump | head   # sanity check the file
```

Keep the file off the repo and off shared drives.

## Deploy commands (feature branch; only after approval)

```sh
cd /Users/dhesi/ATMnoPIN-mobile
git fetch origin
git merge origin/main                        # must be a no-op or trivial after the hotfix
for t in scripts/smoke-*.js; do node "$t" || echo "FAILED: $t"; done
SMOKE_PG_URL=postgresql://postgres@localhost:55432/postgres \
  sh -c 'for t in scripts/smoke-*.js; do node "$t" || echo "FAILED: $t"; done'   # optional local PG
git push origin feature/mobile-phase1        # CI: Web tests (SQLite + Postgres)

cd /Users/dhesi/ATMnoPIN
git checkout main && git pull --ff-only origin main
git merge --no-ff origin/feature/mobile-phase1 -m "Merge mobile app readiness (server + mobile/)"
git push origin main                         # Railway deploys main in ~60 s
```

Note the active Railway deployment (commit) before pushing.

### Post-deploy checks (read-only, plus your own account)

```sh
for p in / /blog /stories/poker-wildlife /community /community-wall /login /terms /privacy /community-guidelines /support /account/delete; do
  printf '%-28s %s\n' "$p" "$(curl -s -o /dev/null -w '%{http_code}' "https://www.atmwithnopin.com$p")"; done   # 200 (or 302 for /account/delete)
for p in /server.js /package.json /.env.example /mobile/package.json /docs/mobile/RELEASE.md; do
  printf '%-28s %s\n' "$p" "$(curl -s -o /dev/null -w '%{http_code}' "https://www.atmwithnopin.com$p")"; done   # 404
```

Deployment logs must show `[admin] sign-in enabled (sha256)`. Then with your own account: sign in (no Terms prompt expected), then post, reply and like once (delete the test post from admin afterwards), open `/admin` → Reports (photo cleanup and review access sections render). Railway logs: `ATM is open on port`, no `[saveSubmissions]` errors, no 5xx spike.

## Rollback

- **Code:** Railway → Deployments → 5a64a031 (66737fd) → **Redeploy**, or `git revert -m 1 <merge-commit> && git push origin main`.
- **Data:** the new tables are additive and unused by the old code, so a code rollback is safe without touching the database. Leave them in place. Restore from the backup only if data was damaged (owner decision; `pg_restore --clean` into a new database first and compare).
- Rolling back after users accepted the updated Terms loses nothing: acceptance rows stay and apply again on redeploy.

## Store release (after the feature deploy)

See PHASE2.md: Apple Developer / Play Console accounts, signing secrets, TestFlight / internal testing, device testing, store forms (COMPLIANCE.md), review account (COMPLIANCE.md "App Review access").
