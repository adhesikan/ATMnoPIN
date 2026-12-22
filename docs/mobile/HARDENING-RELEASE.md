# Moderation and Mobile Release Hardening: release recommendation

Status: **awaiting approval.** Nothing is merged or deployed, and no production
data or environment variable has been read or changed.

Scope: release blockers B1–B4 (B1 is the Block confirmation fix) and mandatory
items M1–M9 from HARDENING-PROPOSAL.md, which lives on `ci/ios-acceptance`.
Optional features are deferred. Anonymous Rail reporting is kept, and The Rail
is not hidden in the app.

## 1. Recommendation

The server changes are ready to merge and deploy once you approve.

- **iOS acceptance is still to run.** If the consolidated simulator run (§4.3)
  passes, deploy with the sequence in §7.
- **If that run never gets a runner, deploying is still a reasonable choice:**
  - The app shell (`mobile/`) is unchanged.
  - Every changed screen is server-rendered web content.
  - That content passed in Chromium, Firefox and WebKit under the app's user
    agent and phone viewports.
  - The risk you'd be accepting is anything specific to the iOS WKWebView,
    listed in §9.
- **The Block fix (16c62b1) ships inside this branch,** so it needs no separate
  release.

Prerequisite before you deploy: set `REPORTER_HMAC_KEY` in Railway (§5).

## 2. Commits

Branch `hardening/moderation-release`:
- It contains production `main` (e0b5453) unchanged.
- It is ahead by 12 files, +1152/−188 lines.
- The only runtime file changed is `server.js`. Nothing under `mobile/` changed.

| Commit | What it does |
|---|---|
| 16c62b1 | Block confirmation uses an in-page dialog instead of `window.confirm()` (approved 2026-12-16) |
| 6b2ddf6 | Server: trusted client IP, HMAC reporter ids, `report_guard` table, DB-counted report limits, Rail validation and duplicates, notification retry sweep |
| dab7d4c | Client: Rail and AI reports use the shared in-page report dialog; `atmNotify` inline notices replace `alert()`; native-dialog regression gate |
| 2778425 | Focus returns to the menu toggle when the dialog's trigger was inside a closed menu |
| 3c4e9ee | Docs: CLAUDE.md, MODERATION.md, `.env.example`, RAW-IP-RETENTION-PROPOSAL.md |
| a6f0691 | If X-Real-IP is missing, fall back to the right-most X-Forwarded-For entry instead of the proxy address; admin `GET /api/admin/client-ip-check` |

CI-only branch `ci/hardening-acceptance`:
- Built from `ci/ios-acceptance` with the hardening branch merged in.
- Adds the scenarios RAIL-REPORT-1, AI-REPORT-1 and RELAUNCH-REPORT-n.
- Immutable tag `ci-hardening-f423124` points to f4231244c2.
- It is never merged to `main`.

## 3. What each item does

Item ids are the ones in HARDENING-PROPOSAL.md (on `ci/ios-acceptance`).

| Item | Change |
|---|---|
| B1 Block `confirm()` | In-page dialog (16c62b1). |
| B2 Rail report `prompt()`/`alert()` | The shared in-page report dialog with a list of reasons and an optional note (500 characters max). |
| B3 Rail false success | Accurate result messages: "Thanks…", "You already reported this…", too many reports, or failed (try again). Network errors are shown too. |
| B4 AI report `prompt()`/`alert()` | Same shared dialog (`[data-ai-report]`) on the profile generator, `/profile/setup` and the Rail AI rewrite. |
| M1 Report type | Checked against `RAIL_REPORT_TYPES`; unknown types get 400. |
| M2 Target exists | Only approved Rail posts can be reported; anything else gets 404. Checked before anything is stored. |
| M3 Abuse limits | Requires JSON (415) and caps the body size (413). Rail, AI and Fish Tank limits are counted in the database and set by `RAIL_/AI_/COMMUNITY_REPORT_LIMIT_PER_HOUR` (default 20). The client IP comes from `CLIENT_IP_SOURCE`; on Railway the default is `x-real-ip`, which the proxy sets, so a client-supplied `X-Forwarded-For` can't get around a limit. |
| M4 Duplicates | Atomic: one report per reporter, post and UTC day, enforced by the `report_guard` primary key (8 concurrent identical reports store 1). AI reports use a hash of the reported text as the target id, so the existing unique index catches repeats. |
| M5 Raw reporter IP | New Rail reports store `anon:` + HMAC-SHA256(`REPORTER_HMAC_KEY`, ip), or the account id for signed-in reporters. No raw IP. Anonymous AI reports use the same keyed HMAC instead of the old unkeyed hash (Fish Tank reporting requires sign-in). |
| M6 Errors | Generic messages with correct status codes (400, 404, 413, 415, 429, 500), `no-store`. Logs contain no IPs, keys or reporter ids. |
| M7 Moderator alerts | A background sweep retries up to 4 times, with 1, 4 and 16 minutes between attempts. Claims use compare-and-set, so concurrent workers don't double-send. Stale `sending` rows are recovered after 10 minutes. The hourly cap is counted in the database. Alerts that give up show on the admin dashboard, and the next report reclaims them. Delivery is **at least once, not exactly once**. |
| M8 Other `alert()` calls | Replaced by the inline `atmNotify` notice: Rail composer, profile setup, unblock failure. Native dialogs remain only on admin pages, which the app blocks. |
| M9 Regression gate | `smoke-moderation-hardening.js` fails if `alert`/`confirm`/`prompt` appears on any of 18 app routes (rendered with the app user agent) or in 4 client scripts. |

Added beyond the proposal, to meet the approval's requirements:
- the keyed HMAC
- spoof-resistant client IP for all IP-based limits
- the admin `client-ip-check` endpoint

## 4. Validation evidence

### 4.1 Completed

- **Smoke suites:** all 13 pass on SQLite and on an isolated local Postgres 14.
  - Suites: admin-accounts 114, admin-auth 91 (88 in Postgres mode), ai-profile 121, auth-flow 164, community 206, mobile-readiness 150, moderation-hardening 92 (new), moderator-notifications 67, release-readiness 133, security-hotfix 65, theme, user-identity 109, wildlife 93.
  - The moderation-hardening and moderator-notifications suites each passed 3 times on each database.
- **New tests cover:**
  - Spoofed `X-Forwarded-For` in each IP mode.
  - Malformed, oversized and wrong-content-type bodies; unknown report types.
  - Nonexistent and unapproved posts.
  - Duplicates, including 8 concurrent identical reports (exactly 1 stored).
  - Configurable limits.
  - Storage failure: a generic 500 with the guard row rolled back.
  - A provider outage, which ends in `failed_final` after exactly 4 provider calls.
  - Concurrent sweeps, which send exactly one email.
  - Recovery of stale `sending` rows.
  - Throttled alerts older than 24 h, which become `failed_final`.
  - A new report reclaiming an alert that had given up.
  - No sensitive data in logs.
- **Browser:** 261/261 checks passed across Chromium, Firefox and WebKit, each at desktop, small-iPhone (app user agent) and large-iPhone (app user agent) sizes.
  - Dialog behaviour: focus moves into the dialog, it fits the viewport, Esc closes it and focus returns to the trigger, a reason is required.
  - Results: sent and already-reported messages.
  - Error recovery: network failure, 429 and 500.
  - Pages: Rail composer notices, AI report, profile setup notice, Fish Tank report → block → cancel, block and unblock.
  - No native dialogs or page errors.
- **Against the CI synthetic server** (WebKit, app user agent): 11/11. Rail and AI reports stored with an email sent; repeats show "already reported".
- **GitHub web-tests** run 50926393439 on 3c4e9ee passed on SQLite and Postgres, $0.

### 4.2 Partially validated

- a6f0691 (X-Real-IP fallback and the admin IP check) is covered by local
  suites only. It came after the web-tests run, and no further CI was
  authorized.
- iOS-specific behaviour was exercised through WebKit with the app user agent,
  not the real WKWebView.

### 4.3 iOS simulator acceptance: pending

- **Scheduled:** one dispatch at 2026-12-23 07:00 UTC.
- **Inputs:** tag `ci-hardening-f423124`, standard `xcode-27` runner, both
  iPhones, `relaunch_block_repeat=3`, `relaunch_report_repeat=2`, 60-minute
  cap, $0.
- **Pass criteria:**
  - 26/26 scenarios on each phone. These include all 24 original scenarios, plus RAIL-REPORT-1 and AI-REPORT-1.
  - 6/6 relaunch-and-block rounds and 4/4 relaunch-and-report rounds.
  - The keep-alive check passes.
  - No native dialog freezes.
- **Earlier attempts:** the last three never got a runner (2026-12-21 20:49
  and 22:40 UTC; 2026-12-22 03:00 UTC). None ran a step, none cost anything.
- **Earlier runs that did start:** the most recent (50908634372, Block fix)
  passed 24/24 on the small phone and 22/24 on the large one. The two large
  failures were a test-harness keep-alive race, since fixed (9046c2c).
- **If this attempt doesn't get a runner either, there will be no further
  attempt.** See §10.

### 4.4 Not verified, and not verifiable before deploy

- That Railway's proxy sets `X-Real-IP` to the real client address. Verify it
  on production (§6).
- Real counts of raw IPs in the production database. See
  RAW-IP-RETENTION-PROPOSAL.md.
- How Resend behaves on a real outage. It was tested with a stub.
- Physical iPhone and Android devices, and TestFlight (§8).
- Behaviour with more than one Railway instance. The design supports it, but it
  was not tested.

## 5. Production prerequisites

| Variable | Required | Value |
|---|---|---|
| `REPORTER_HMAC_KEY` | **Yes** | 64 random hex characters, e.g. `openssl rand -hex 32`. Set it in Railway only; never commit it. If it's missing, the server uses a temporary key that changes on every restart, and anonymous duplicate detection resets each deploy. A `[reports] REPORTER_HMAC_KEY is not set` warning appears at startup. |
| `CLIENT_IP_SOURCE` | No | Leave unset. On Railway it defaults to `x-real-ip`. Change it only if the check in §6 fails. |
| `RAIL_/AI_/COMMUNITY_REPORT_LIMIT_PER_HOUR` | No | Default 20. |
| `MODERATOR_EMAIL_RETRY_MS` | No | Default 60000. |
| Resend, moderator email | Already set | No change. |

Key handling:
- The same key must be used on every instance.
- Rotating it is safe. The only effect is that an anonymous person can report
  the same item once more.
- If the key leaks, it doesn't expose IPs directly, but it lets someone test
  guessed IPs against stored ids. Rotate it if that happens.

## 6. Verifying Railway's trusted proxy (right after deploy)

1. Startup logs must not contain `[client-ip]` or `[reports] REPORTER_HMAC_KEY`
   warnings.
2. Signed in as admin, open
   `https://www.atmwithnopin.com/api/admin/client-ip-check`. Expect:
   - `source: "x-real-ip"`
   - `x_real_ip` equal to your own public IP, as shown by your router or any
     "what is my IP" page
   - not a private or proxy address (`10.*`, `100.64.*`, `172.16–31.*`)
3. Send the same request with a forged header, using your admin cookie:
   `curl -H 'X-Forwarded-For: 203.0.113.9' -H 'Cookie: admin_session=…' https://www.atmwithnopin.com/api/admin/client-ip-check`.
   `resolved_ip` must not change and must not be 203.0.113.9.
4. Repeat from a phone on mobile data. It should show a different
   `resolved_ip`, which proves different users aren't merged.

If step 2 shows a proxy address or step 3 shows 203.0.113.9:
- Roll back (§7), or set `CLIENT_IP_SOURCE` once the right header is known.
- Until it's fixed, all anonymous users share one limit. That fails safe (too
  strict), not open.

## 7. Database, deployment and rollback

**Schema.** The change is additive and uses `CREATE … IF NOT EXISTS` at startup,
so no migration step is needed:
- New table `report_guard (scope, target_id, reporter_key, bucket, created_at)`.
  Its primary key covers all four key columns and serves the duplicate lookup.
- New index `idx_report_guard_reporter (scope, reporter_key, created_at)` serves
  the hourly count.
- `moderator_notifications` gains new status values. Its columns are unchanged.
- No existing row is rewritten. Legacy `content_reports` ids and stored
  `rail_reports.reporterIp` values stay as they are until the raw-IP proposal
  is approved.

**`report_guard` retention and growth.**
- One row per accepted Rail report, about 150 bytes.
- Rows older than 3 days are deleted, at most once every 10 minutes, when a
  Rail report comes in.
- The table can't grow without new reports.
- Worst case: one reporter adds at most 20 rows an hour.
- The purge filters on `created_at` without its own index. That's fine below
  roughly 100k rows; add `CREATE INDEX ON report_guard (created_at)` if it ever
  gets bigger.

**Multiple instances and shared IPs.**
- Report limits, duplicates and notification claims all live in the database,
  so they are safe across instances.
- Other in-memory limits (sign-in codes, AI generation) are unchanged and still
  per instance.
- Anonymous reporters behind one carrier NAT share the 20-per-hour Rail limit.
  Signed-in reporters are counted per account. Raise the variable if real
  users hit the limit.

**Moderator notification reliability.**
- Delivery is at least once. A crash between Resend accepting a message and
  the row being marked `sent` re-sends it after 10 minutes.
- The cap of 20 emails an hour is counted from `sent` rows. It's approximate,
  and generous.
- The admin dashboard shows how many alerts are retrying, waiting on the
  hourly limit, or gave up in the last 24 hours.
- Retried emails use a generic subject ("delayed alert").

**Deployment sequence** (each step needs your go-ahead):
1. Confirm a current Railway Postgres backup.
2. Set `REPORTER_HMAC_KEY` in Railway. Changing a variable can trigger a
   redeploy of the current code, which is harmless.
3. Merge `hardening/moderation-release` into `main` with `--no-ff` and push.
   Railway deploys in about 60 seconds.
4. Check the startup logs and run the §6 proxy checks.
5. Run the smoke checklist below.
6. Watch `[moderation]`, `[client-ip]` and `[reports]` log lines for 24 hours.

**Rollback.**
- Redeploy Railway deployment `5644197c` (e0b5453) from the dashboard, or
  revert the merge commit and push.
- Old code ignores `report_guard`. The table can stay, or be dropped later.
- Old code treats any existing `moderator_notifications` row as already
  claimed for that item and UTC day. After a rollback, an item whose alert was
  mid-retry gets no further alert that day. Its open report still shows on the
  admin dashboard.
- Rows that new code stored with HMAC reporter ids remain valid for old code.
- No data has to be restored.

## 8. Production smoke checklist

Use a test post you create and delete afterwards; never a real member's
content.

- [ ] `/`, `/rail`, `/community`, `/account` and `/admin` load. Admin sign-in works.
- [ ] `/api/admin/client-ip-check` passes the §6 checks.
- [ ] The Rail report dialog opens and requires a reason. It shows "Thanks. Our moderators review reports…" the first time and "already reported" the second.
- [ ] The report is listed in Admin → Reports, and one moderator email arrives.
- [ ] Reporting a nonexistent post id returns 404 with a generic message (`curl`).
- [ ] An AI report on your own test profile shows sent, then already reported.
- [ ] Fish Tank report and block work. Cancelling returns focus to the trigger. Unblock works.
- [ ] In the app or on a phone browser, no native pop-up appears for any of these actions.
- [ ] The admin dashboard alert banner reads normally, with no "UNDELIVERED".
- [ ] Afterwards, resolve the test reports and delete the test post.

**Physical devices and TestFlight.**
- The app shell is unchanged, so this release needs no new app build.
- Existing installs get the changes as soon as the site deploys.
- Before App Store submission you still need, as required in DEVICE-TESTING.md:
  - On a physical iPhone, through TestFlight: Rail, AI and Fish Tank reporting;
    block and unblock; the keyboard over the report note; and relaunch.
  - The same on one Android phone.
- TestFlight is still blocked on the Apple Developer account.

## 9. Outstanding risks

| Risk | Severity | Status / mitigation |
|---|---|---|
| Railway's `X-Real-IP` not as expected | Medium | Fails safe: everyone shares one limit. Verified in §6, with a clear rollback. |
| Real WKWebView differences (dialog focus, keyboard, safe areas) | Medium until the iOS run | WebKit and app-UA checks passed. The iOS simulator run and a physical device are still needed. |
| Raw IPs still stored in Rail likes, Rail posts, consent records, `visitor_log` and Firestore `visits`; legacy rows in `rail_reports` | Privacy, medium | Outside the approved scope. Covered in RAW-IP-RETENTION-PROPOSAL.md, which needs its own approval. |
| `ip-api.com` geolocation over plain HTTP | Privacy, low | Unchanged. Listed in the proposal. |
| `REPORTER_HMAC_KEY` missing in production | Low | Startup warning; anonymous duplicate detection resets on deploy. |
| Duplicate moderator email after a crash | Low | At-least-once by design. |
| Shared-NAT anonymous reporters hitting 20/h | Low | Configurable. |
| a6f0691 not run in GitHub CI | Low | Local suites pass on both databases. The iOS run includes it. |

## 10. If iOS CI can't get a runner

The standard `xcode-27` runner is the only free GitHub runner with Xcode 27.
The larger `xcode-27-xlarge` runner needs a GitHub organization on Team or
Enterprise, which a personal account doesn't have. A separate comparison of
lasting iOS CI options (an organization with Team, third-party macOS CI,
cloud-hosted Macs, a self-hosted Mac) will come with the final report.
