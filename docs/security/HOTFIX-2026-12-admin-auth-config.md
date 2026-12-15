# Security hotfix: admin authentication configuration (2026-12, part 2)

Branch `hotfix/admin-auth-config`, based on `main` @ a205613 (the static-file / rate-limit hotfix plus `.dockerignore`). Not merged, not deployed. Deploying needs the owner's approval.

## The problem

`server.js` loaded `.env.example` as runtime configuration for any variable the real environment did not set. `.env.example` is committed to a **public** GitHub repository, so the production admin account was whatever that file said:

| Period | Production admin credentials came from |
|---|---|
| 2026-06-12 → 2026-12-15 01:50 UTC | `.env.example`: the owner's Gmail address and an 11-character password (public on GitHub; also served at `/.env.example` until the first hotfix) |
| 2026-12-15 01:50 → 03:38 UTC | `.env.example`: the first hotfix's placeholder `admin@example.com` + placeholder password (public on GitHub) |
| since 2026-12-15 03:38 UTC (deployment 04c0401f) | Railway variables `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH`, `ADMIN_PASSWORD` set by the owner. Railway variables take priority, so the public values no longer work |

The owner's Railway variables closed the hole. This hotfix makes sure it cannot reopen (for example if a variable is deleted or mistyped).

## What changes (4 code/config files, 2 test files, docs)

- **`.env.example` is never loaded.** A local `.env` is still read for development, but never on Railway (`RAILWAY_*` set) or with `NODE_ENV=production`. Real environment variables always win.
- **Explicit admin configuration** (`resolveAdminAuthConfig()`):
  - production requires `ADMIN_EMAIL` (valid address, not `admin@example.com`) **and** `ADMIN_PASSWORD_HASH` (exactly 64 hex characters);
  - plaintext `ADMIN_PASSWORD` is **ignored in production** (local development only);
  - hashes of the empty password and of every password ever committed to `.env.example` are refused.
- **Fail closed.** If the configuration is missing or invalid, `POST /api/admin/login` returns **503 "Admin sign-in is not configured."**, no admin session is accepted, and the rest of the website keeps working. The startup log says `[admin] sign-in enabled (sha256)` or `[admin] sign-in DISABLED: <reason>` (never the email, hash or password).
- **Cookie**: `admin_session` is now `HttpOnly; Path=/; Max-Age=28800; SameSite=Strict` plus **`Secure` in production** (was `SameSite=Lax`, no `Secure`). The logout cookie has the same attributes. Session tokens are 32 random bytes (was a UUID). Login/logout responses are `no-store`.
- **Compatible with the owner's current Railway settings.** The same SHA-256 hex digest is accepted (upper- or lowercase, surrounding spaces trimmed). The email is now compared case-insensitively. The junk `ADMIN_PASSWORD` value is ignored.
- The public `/admin` login page no longer names environment variables.
- `.env.example` has empty admin values and says it is never read; new `.gitignore` ignores `.env`; README / CLAUDE.md updated.
- Unchanged: per-IP and global login rate limits, constant-time comparisons, the static-file allowlist, member (`atm_session`) sign-in.

**No session secret is needed**: admin tokens are random and kept in server memory; member sessions store SHA-256 token hashes in the database. Nothing is signed.

## Tests

`node scripts/smoke-admin-auth.js` (new, 91 checks on SQLite, 88 on Postgres via `SMOKE_PG_URL`; the 3 development-mode server checks need SQLite): configuration rules, published-password denylist, hash compatibility with the documented `shasum` command (including non-ASCII passwords), real `node server.js` processes in production / Railway / development modes (503 fail-closed, cookie attributes, logout, rate limit, no secrets in logs), and `.env` / `.env.example` loading on a temporary copy of `server.js`. A mutation run (re-adding `.env.example` loading, a Lax non-Secure cookie and plaintext-in-production) made 14 checks fail.

`smoke-security-hotfix.js` now expects empty admin values in `.env.example`; `smoke-wildlife.js` uses a SHA-256 hash because its production phase no longer accepts plaintext. All suites pass.

## Deploy (only after the owner approves)

Precondition, already true: Railway production has `ADMIN_EMAIL` and `ADMIN_PASSWORD_HASH` (64 hex characters) set. Railway restarts on deploy, so **admin sessions end and the owner signs in again**. Member sessions are unaffected.

```sh
cd /Users/dhesi/ATMnoPIN
git fetch origin
git checkout main && git pull --ff-only origin main      # main must still be a205613
git merge --no-ff origin/hotfix/admin-auth-config -m "Merge security hotfix: admin auth configuration"
for t in scripts/smoke-*.js; do node "$t" >/dev/null 2>&1 && echo "ok   $t" || echo "FAIL $t"; done
git push origin main                                      # Railway deploys main
```

### Verify (no credentials needed, except step 3)

1. Railway → deployment logs: `[admin] sign-in enabled (sha256)` then `ATM is open on port`. If it says `DISABLED: <reason>`, the website is fine but admin sign-in is off: fix the variable the reason names (no redeploy of code needed; changing a variable restarts the service).
2. Cookie attributes, without signing in:
   `curl -si -X POST https://www.atmwithnopin.com/api/admin/logout | grep -i set-cookie` → contains `HttpOnly`, `SameSite=Strict`, `Secure`.
3. Owner signs in at `/admin` with the current credentials.
4. Unconfigured-placeholder check: `curl -s -o /dev/null -w '%{http_code}\n' -H 'Content-Type: application/json' -d '{"email":"admin@example.com","password":"x"}' https://www.atmwithnopin.com/api/admin/login` → `401` (counts as one failed attempt).
5. Public pages and internal-file 404s as in the first hotfix runbook.

### Rollback

Railway → Deployments → the previous deployment → **Redeploy**, or `git revert -m 1 <merge commit> && git push origin main`. Rolling back is safe **as long as the Railway admin variables stay set**: the old code would fall back to `.env.example` only for variables that are missing.

## Audit log review (2026-12-15, read-only)

Source: Railway HTTP logs, which keep about 30 days: **24,042 requests, 2026-11-15 04:08 → 2026-12-15 03:46 UTC**, across deployments 468c2ff2, e2b7f174 and 04c0401f. Nothing older is available. The application has no admin audit table; successful admin logins are not written to the application log (failed ones are, since the first hotfix).

- **Admin logins:** 20 attempts in 30 days. **One success**: 2026-12-15 03:44 UTC from the owner's network (Chrome on macOS), after the Railway variables were set. The rest: 6 failures from the same network just before it, and 13 from Claude's own rate-limit test (curl, 400/401/429, fake credentials). **No other IP ever posted to the admin login.**
- **Authenticated admin API calls:** 4, all reads, all from the owner's session on 2026-12-15. **No admin write (POST/PUT/DELETE) in the 30-day window.** No `?preview=1` draft previews. No 5xx on admin paths.
- **`/admin` page views by others:** 6 other networks loaded only the login form (12 views); none submitted it.
- **Exposed files were collected.** Before the first hotfix, scanners downloaded `/.env.example` 26 times from 17 networks (Google-cloud ranges, VPS hosts, a curl client that returned on 2026-12-10 and 2026-12-13), plus `/server.js` and `/package.json` (2026-11-23), `package-lock.json` and `node_modules/.package-lock.json` (several times) and `.DS_Store` (l9scan). Hundreds of other probes (`/.env*`, `/.git/*`, `wp-admin`) got 404. Only Claude's own test network both downloaded an internal file and tried the admin login.
- **Public GitHub exposure:** the original credentials were in the public repository from 2026-06-12. GitHub reports 25 clones (22 unique) in the last 14 days; who cloned it is not visible.

**Conclusion:** within the 30 days of logs there is no sign that anyone but the owner signed in to `/admin` or changed content through it. The original credentials were nevertheless harvested by automated scanners and were public on GitHub for six months, and nothing before 2026-11-15 can be checked. Treat them as compromised: never reuse that password (including for the Gmail account, if it was ever used there), and spot-check content that admins can change (blog posts, Poker Wildlife, profile approvals, Community moderation) for anything unfamiliar. The repository being public also means all source code, including `server.js`, is public; making it private is an owner decision (Railway deploys from it through the GitHub app either way).

## Future: move the admin hash to scrypt (planned, not implemented)

Unsalted SHA-256 is fast to brute-force if the hash itself ever leaks (for example from the Railway Variables page). With a long, random password-manager password this is still out of reach, which is why it is a planned improvement rather than part of this hotfix.

**Choice: scrypt via Node's built-in `crypto.scrypt`.** Argon2id is the stronger default in OWASP's guidance, but Node has no built-in Argon2; it would need the native `argon2` npm package (a new dependency with a compile step on Railway), which the project rules disallow without approval. scrypt needs no dependency.

1. **Code (one release):** add `ADMIN_PASSWORD_SCRYPT` in the form `scrypt:N=131072,r=8,p=1:<salt base64>:<key base64>` (16-byte random salt, 32-byte key; `maxmem` 256 MiB). `resolveAdminAuthConfig()` prefers it over `ADMIN_PASSWORD_HASH`; mode `scrypt`. Verify with `crypto.scrypt` (async) and `timingSafeEqual`. Run the rate-limit checks **before** the KDF and count every failure, so the 50/hour global cap also caps CPU/memory cost. Add `node scripts/hash-admin-password.js` that reads the password without echo, refuses empty or published passwords, and prints only the encoded value. Tests: known-answer vectors, malformed strings, wrong parameters, timing of the rate-limit-first order, SQLite + Postgres.
2. **Owner switch-over:** generate the value locally, add `ADMIN_PASSWORD_SCRYPT` in Railway, deploy, check the startup log says `enabled (scrypt)`, sign in, then **delete** `ADMIN_PASSWORD_HASH` and the junk `ADMIN_PASSWORD`.
3. **Retire SHA-256 (later release):** in production, a configuration with only `ADMIN_PASSWORD_HASH` fails closed with a reason telling the owner to set `ADMIN_PASSWORD_SCRYPT`.

**Bigger wins to consider alongside it:** a second factor for `/admin` (TOTP), an `admin_audit` table recording sign-ins and every admin write (IP prefix, time, action, target id), and alerting on admin sign-in from a new network.
