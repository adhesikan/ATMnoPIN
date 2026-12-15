# Security hotfix: static-file exposure and admin login hardening (Dec 2026)

Branch: `hotfix/static-allowlist-admin-ratelimit` (based on `main` @ 9294f44). It must be approved before it is merged or deployed.

> **Correction (2026-12-15).** This hotfix missed that `server.js` also *loaded* `.env.example` as configuration. Production had no admin variables in Railway, so its admin login used the committed values: first the original ones, then, after this hotfix deployed, the placeholders below. The owner set `ADMIN_EMAIL` / `ADMIN_PASSWORD_HASH` in Railway at 03:38 UTC the same day. The follow-up hotfix `hotfix/admin-auth-config` stops loading `.env.example` and fails closed: see `HOTFIX-2026-12-admin-auth-config.md`.

## What it fixes

| Issue | Before | After |
|---|---|---|
| Static fallback served any file in the app directory | `/server.js`, `/package.json`, `/.env.example`, `/CLAUDE.md`, `/data/*`, `/node_modules/*` returned 200 | `isPublicStaticPath()` allowlist. It serves only root-level `.html/.css/.png/.jpg/.jpeg/.gif/.svg/.ico/.webp`, flat `/uploads/*` images (never `.html` or `.svg`), and the named client scripts. Everything else returns 404 |
| Admin login brute force | Unlimited attempts | Failed attempts are limited to 10 per 15 min per client IP, plus 50 per hour across all clients. The global cap also covers spoofed `X-Forwarded-For`. Returns 429 with `Retry-After`. Successful logins aren't counted |
| Admin credential comparison | `===` (timing-variable) | Constant-time (`crypto.timingSafeEqual` over SHA-256 digests). Non-string passwords are rejected |
| `.env.example` | Real-looking admin mailbox and dev password | Placeholders (`admin@example.com`, `change-me-local-dev-only`) |

**What could have been exposed.** Path traversal outside the app directory wasn't possible: `new URL()` normalises `..` and `%2e%2e`, and encoded slashes aren't decoded. So env vars (`/proc/self/environ`) and system files were never reachable.

Files inside the app directory were readable:
- committed files, which are already public on GitHub;
- `data/blog-posts.json` (`[]`) and the committed empty SQLite file (production uses Postgres);
- `uploads/`, which is public by design.

Git history (139 commits) contains no API keys, database URLs, private keys or password hashes. The one exception is the **dev admin email and password in `.env.example`**, which stay in history (history isn't rewritten). Production did use them (see the correction above). See "Rotate the admin password" below.

**Known trade-off.** The global cap means an attacker spraying wrong passwords can lock admin login for up to an hour. Restarting or redeploying the service clears the limits.

## Tests

- `node scripts/smoke-security-hotfix.js`: 63 checks.
  - Public files are still served.
  - 26 internal and traversal paths are refused, with content-leak detection.
  - Admin per-IP and global limits, constant-time checks, and placeholder-only `.env.example`.
  - It fails 24 checks against unpatched `main`.
- Existing suites (`smoke-admin-accounts`, `-ai-profile`, `-auth-flow`, `-community`, `-theme`, `-user-identity`, `-wildlife`): all pass unchanged.

## Rotate the admin password (you, in Railway; never paste values into chat or commits)

1. **Check what production uses.** Open Railway → project **ATMwithNoPIN** → service **ATMnoPIN** → **Variables**.
   - If `ADMIN_EMAIL` equals the address that used to be in `.env.example`, plan to change it.
   - If `ADMIN_PASSWORD` (plaintext) exists, or `ADMIN_PASSWORD_HASH` is empty, rotate now.
   - Even if a hash is set, rotate if you ever used the dev password in production.
2. **Generate a new password and hash it locally.** This keeps it out of shell history:
   ```sh
   read -rs PW && printf '%s' "$PW" | shasum -a 256 | cut -d' ' -f1; unset PW
   ```
   Type or paste a new random password (e.g. from your password manager's generator, 24+ characters), then press Enter. Save it in your password manager.
3. **Update the variables in Railway:**
   - Set `ADMIN_PASSWORD_HASH` to the 64-character hex output.
   - **Delete** `ADMIN_PASSWORD`; the hash wins anyway, but remove the plaintext.
   - Optionally set `ADMIN_EMAIL` to an address that isn't public.
4. **Deploy the staged variable change.** Railway redeploys the current `main`; admin sessions reset, which is expected. Sign in at `/admin` with the new password.
5. If you want evidence of past probing: Railway → service → **Observability / HTTP logs**. Filter paths for `/.env`, `/server.js`, `/package.json`, `/data/`. Retention is limited.

Steps 1–4 are independent of this hotfix and can be done first.

## Deploy plan (after approval)

**Pre-flight (local, no production access):**
```sh
cd /Users/dhesi/ATMnoPIN-hotfix
git fetch origin && git log --oneline origin/main -1   # must still be 9294f44 (else rebase and re-test)
for t in scripts/smoke-*.js; do node "$t" || echo "FAILED: $t"; done
```

**Deploy.** Railway auto-deploys `main` within about 60 seconds:
```sh
git checkout main && git pull --ff-only origin main
git merge --no-ff hotfix/static-allowlist-admin-ratelimit -m "Merge security hotfix: static allowlist + admin login limits"
git push origin main
```
Or open a PR from the branch and merge it in GitHub. **Record the current Railway deployment first:** Railway → service → **Deployments**, note the active deployment (commit 9294f44).

**Post-deploy smoke checks (read-only GETs plus your own admin login):**
```sh
for p in / /shop.html /chat.html /logo.png /favicon.ico /account-nav.js /visitor-tracker.js /blog /stories/poker-wildlife /community /community-wall; do
  printf '%-28s %s\n' "$p" "$(curl -s -o /dev/null -w '%{http_code}' "https://www.atmwithnopin.com$p")"; done   # expect 200
for p in /server.js /package.json /.env.example /CLAUDE.md /data/blog-posts.json /node_modules/pg/package.json; do
  printf '%-34s %s\n' "$p" "$(curl -s -o /dev/null -w '%{http_code}' "https://www.atmwithnopin.com$p")"; done # expect 404
```
Then sign in at `/admin` once (expect success), and open a blog post and a player page with images.

**Failure detection (first 30 minutes):**
- The Railway deployment status is **Active**, and the logs show `ATM is open on port`.
- No spike in 5xx responses.
- No 404s for real assets: check the HTTP logs for 404s on images or scripts that should exist.

**Rollback (no data impact; this change has no database changes):**
- Fastest: Railway → **Deployments** → the previous deployment (9294f44) → **Redeploy**.
- Or in git: `git revert -m 1 <merge-commit> && git push origin main`.

## Reconciliation with `feature/mobile-phase1`

`isPublicStaticPath()` is byte-identical on both branches. The hotfix branch is **merged into** `feature/mobile-phase1` now, so the mobile branch already contains the hotfix commits. When the hotfix reaches `main`, merging `main` into the feature branch is a no-op for these lines. See `docs/mobile/RELEASE.md` on the feature branch.
