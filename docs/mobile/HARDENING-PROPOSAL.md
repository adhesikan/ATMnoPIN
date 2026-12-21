# Proposal: Moderation and Mobile Release Hardening

Status: **proposal, for approval. Nothing here is implemented.** Prepared 2026-12-21.
Baseline: production `main` = e0b5453, plus the Block dialog fix
`fix/block-confirm-dialog` @ 16c62b1 (awaiting final iOS acceptance and merge
approval). Line references are to `server.js` at 16c62b1. This builds on
`docs/mobile/NATIVE-DIALOG-RISKS.md`.

## 1. Summary

The Fish Tank reporting path is already in good shape. It requires sign-in,
validates the reason, checks the target exists (404), rate-limits at 20 an hour
per user, detects duplicate reports (`already_reported`), and its dialog is
in-page. The **AI report endpoint** is also sound: it validates the feature,
rate-limits at 20 an hour per IP, and stores the reporter as a hash.

The gaps are in **The Rail** (a public page, linked from the home page and the
Community Guidelines, so reachable in the apps) and in the
**client-side native dialogs** that remain on pages the apps can open. In the
iOS app, a native dialog can leave the page frozen after a relaunch (see the
risk register). Since reporting is required for App Store review (Guideline
1.2), a frozen or misleading report flow blocks release.

## 2. Findings and classification

### Release blockers (fix before store submission)

| ID | Finding | Evidence |
|---|---|---|
| **B1** | **Block uses `window.confirm()`.** It can freeze after a relaunch, so Block never completes. | Fixed in 16c62b1. Validated in run 50908634372 (BLOCK-1 plus 6/6 relaunch-and-block rounds, both phones). Awaiting the final green run and merge approval. |
| **B2** | **Rail report uses `prompt()` and `alert()`** (`railReport`, ~8392). The reason is typed as a number 1–7. | Same WebKit dialog path as B1. A freeze makes the store-required report flow unusable. |
| **B3** | **Rail report shows false success.** The client never checks the response. It says "Report submitted" on 4xx/5xx, and swallows network errors. | `railReport`: `await fetch(...)`, then an unconditional `alert('Report submitted…')`; `catch(e) {}`. |
| **B4** | **AI content report uses `prompt()` and `alert()`** (`AI_REPORT_SCRIPT`, ~1711–1735). Used on the AI profile generator, `/profile/setup` and The Rail's AI rewrite. | Same freeze risk on a reporting flow for AI-generated content. |

*Cheaper alternative for B2–B3 only:* hide The Rail in the apps (add `/rail`
to `handleNativeAppExclusions`, as with chat and admin, and drop the
home-page/guidelines links in-app). That's about 1 h, but the website's Rail
still keeps the false-success bug, and Rail content disappears from the apps.
I recommend fixing the flow instead.

### Mandatory production hardening (do in the same release)

| ID | Finding | Evidence |
|---|---|---|
| **M1** | **Rail report type isn't validated.** Any string is stored as `reportType`. | `reportRailPost(postId, body.reportType \|\| 'other', …)`. No check against `RAIL_REPORT_TYPES`. |
| **M2** | **Reported content isn't checked to exist.** Reports for made-up post IDs are stored, and only the email is skipped. | `reportRailPost` inserts first, then checks `rail_posts` only for the email. |
| **M3** | **Rail reports have no rate limit or abuse protection**, and the endpoint doesn't require `Content-Type: application/json` or a body-size cap. | No `AUTH_RATE_LIMITS` entry; `parseJsonBody` errors fall back to `{}`. |
| **M4** | **Rail reports have no duplicate handling.** The same person can report the same post again and again; the dashboard count inflates. | No dedupe. The moderator *email* is deduped per post per day, but the report rows aren't. |
| **M5** | **The raw reporter IP is stored** in `rail_reports.data` (personal data). The AI reports already store a salted hash. | `data: { …, reporterIp }`. |
| **M6** | **Errors leak internals and use the wrong status:** 500 with `err.message`. | `res.end(JSON.stringify({ error: err.message }))`. |
| **M7** | **Moderator alerts can get stuck.** A claim left in `sending` (process restart during the 60 s retry wait), `failed` or `throttled` keeps blocking alerts for that Fish Tank item until moderators close its reports. Nothing retries later. The hourly cap is in-memory per instance and resets on deploy. | `notifyModeratorsOfReport`: claim row by `dedupe_key`, released only on resolve. The dashboard count is the only backstop. |
| **M8** | **The remaining user-facing `alert()` calls on in-app pages:** Unblock failure (~13724), Rail composer age check, AI consent, AI errors and photo errors (~8258–8304), profile setup validation and errors (~10505–10660). | Same freeze risk; failures would be hidden. |
| **M9** | **No regression guard.** Nothing stops a new `alert(`/`confirm(`/`prompt(` from reaching an in-app page. | Missing test. |

### Optional improvements (later)

| ID | Improvement |
|---|---|
| O1 | Record the signed-in reporter on Rail reports (when present) for moderator context, keeping anonymous reporting allowed. |
| O2 | A moderation-action history log (already documented as a future enhancement in MODERATION.md). |
| O3 | Admin-only pages (`/admin`, `/admin/rail`) still use `confirm()`/`alert()`. They're web-only and excluded in the apps, so leave them as they are or convert later for consistency. |
| O4 | The chat room (`chat.html`) is web-only and excluded in the apps; no change. |
| O5 | Block for Rail authors, if Rail posts carry an identity a user could block (confirm the product rules first). |

## 3. Proposed design

**Authentication and authorization.** Keep **anonymous Rail reporting**: The
Rail is public, and anyone who can see content should be able to report it.
Protect it with abuse controls (below) instead of requiring sign-in. When a
signed-in user reports, record their user ID as well (O1). Fish Tank reporting
stays signed-in only (unchanged). No admin auth changes.

**Rail report endpoint** (`POST /api/rail/posts/:id/report`), following the
Fish Tank report pattern:
- Require `Content-Type: application/json`, and use the existing size-capped
  JSON reader (`readCommunityJsonBody`). Return 400 or 413 on bad input.
- Validate the reason against `RAIL_REPORT_TYPES`; return 400 "Pick a reason".
  Clean the optional details (500 characters).
- 404 if the post doesn't exist or isn't approved/visible; nothing is stored.
- Reporter key: the user ID when signed in, otherwise
  `anon:sha256(rail-report:<ip>)`. Raw IPs are no longer stored (M5).
- Duplicates: one open report per (post, reporter key). A repeat returns 200
  `{ already_reported: true }` without a new row and doesn't count against the
  rate limit.
- Rate limit `rail_report_ip`: 20 an hour per client IP (matches
  `ai_report_ip`). Return 429 with a friendly message; server failures release
  the hit.
- Errors: a generic 500 message, details only in the server log.
- Database: no schema change needed (the reporter key and reason go in
  `data`, and `post_id` is already a column). A one-off cleanup of existing
  raw IPs in `rail_reports.data` is optional; it needs a separate decision
  because it touches production data.

**Client dialogs.**
- **Rail report:** reuse the Fish Tank Report dialog (`#atmReportDlg`):
  radio reasons from `RAIL_REPORT_TYPES`, optional details, the result shown in
  the dialog, 429/404/400/500 shown inline, and network errors shown. The
  Rail's "Report" button moves to a `data-report-url` attribute, so the
  existing widget handles it.
- **AI report:** the same dialog, with an optional details field and the AI
  text attached as now.
- **The remaining `alert()` calls (M8):** inline `role="status"` messages next
  to the control. Error text stays the same.
- All dialogs: labelled and described, focus starts on the safe action and
  returns afterwards, Escape and Cancel send nothing, Confirm is disabled while
  the request runs, and errors are announced (`aria-live`).

**Moderator notification reliability (M7).**
- Treat `sending` claims older than 10 minutes as stale. A small sweep (run on
  startup and before each new claim attempt) retries them, together with
  `failed` and `throttled` rows, once, subject to the hourly cap.
- Show a "notifications not delivered" count on the admin moderation panel
  (status counts are already queried in `getModerationSummary`).
- Keep the per-item dedupe and the 20-per-hour cap. Document that the cap is
  per instance.

## 4. Testing and App Store readiness

- **Unit and smoke (local, then the `web-tests` workflow on the PR):**
  - Rail endpoint: 400 for a bad reason or bad JSON, 413, 404 for a missing
    post, a duplicate gives `already_reported`, 429 after 20, no raw IP stored,
    a generic 500.
  - Notification sweep: stale `sending` and `failed` rows get retried.
  - M9 guard: render every in-app route (app user agent) and fail on
    `alert(`, `confirm(` or `prompt(` outside admin/chat.
- **Browser checks (local, as for Block):** Chromium, Firefox and WebKit, on
  desktop, phone emulation and the app user agent. Cover the Rail report and
  AI report dialogs: success, every error path, a double tap sending one
  request, focus, Escape, and no native dialog.
- **iOS simulator acceptance:** add `RAIL-REPORT-1` (report from The Rail, the
  moderator alert is captured, and an error case shows inline) and include it
  in the relaunch rounds. The AI report needs an AI result; the CI server has
  no OpenAI, so cover it with a stubbed result or leave it to the browser
  checks. The standard suite grows from 24 to 25 scenarios per phone.
- **App Store 1.2 checklist** (re-verify): filtering objectionable content,
  reporting (Fish Tank, profiles, Rail, AI output) with on-screen feedback,
  blocking, a 24 h moderation commitment in the guidelines, contact
  information, and account deletion. Everything except the Rail and AI report
  dialogs is already covered by the existing smoke and acceptance tests.
- Physical-device testing stays pending Apple Developer enrollment.
  Simulator results don't replace it.

## 5. Milestones and effort

Effort assumes the same Claude-assisted workflow used for the Block fix. These
are working hours of implementation plus local testing.

| Milestone | Scope | Estimate |
|---|---|---|
| M0 | Merge and deploy the Block fix (after the green iOS run and your approval) | 1 h, plus your deploy window |
| M1 | B2–B4: Rail report and AI report dialogs, client response handling | 5–7 h |
| M2 | M1–M6: Rail endpoint validation, existence check, dedupe, rate limit, hashed reporter, errors | 4–6 h |
| M3 | M7: notification sweep and admin indicator | 3–4 h |
| M4 | M8–M9: inline messages for the remaining alerts, plus the in-app native-dialog guard | 4–6 h |
| M5 | Tests: smoke additions, browser checks, `RAIL-REPORT-1` scenario, docs (LESSONS, MODERATION, risk register) | 4–6 h |
| M6 | Consolidated validation (section 6) and release recommendation | 1–2 h of work, plus CI wall time |
| **Total** | | **about 21–31 h** (M0 excluded) |

## 6. Consolidated validation strategy (one cloud build)

1. One branch, `hardening/moderation-release`, from `main` after M0, or
   stacked on the Block fix if M0 is still pending. All of M1–M5 go on that
   branch.
2. Everything runs locally first: all smoke suites, the M9 guard, and the
   browser matrix. Nothing goes to the cloud until it's green.
3. One `web-tests` run on the PR (standard Ubuntu runner).
4. **One full iOS acceptance run** (both phones, 25 scenarios each, plus
   relaunch rounds that also include the Rail report), on a tag, during
   03:00–06:00 UTC because of the xcode-27 allocation gaps. No other iOS
   builds. Re-runs only with approval.
5. Optional: one Android emulator job (`mobile-native-build`), if you want
   Android evidence for the same release.

## 7. CI expenditure

- The repo is public and uses **standard** GitHub-hosted runners
  (`xcode-27`, Ubuntu). GitHub bills nothing for these (`billable: {}` on every
  run so far). **Expected cost: $0.**
- Worst-case ceiling, if billing ever applied at the larger arm64 macOS rate
  ($0.102/min): one iOS run is capped at 50 min, so $5.10; `web-tests` and
  Android run on Ubuntu (a standard Linux runner is free in public repos).
- Risk: xcode-27 runner allocation. Two of three dispatches on 2026-12-21
  weren't acquired. There's no standard fallback with Xcode 27. A paid
  `xcode-27-xlarge` or a self-hosted Mac would need separate approval.

## 8. Decisions needed

1. Approve the scope (B2–B4 + M1–M9), or the cheaper "hide The Rail in the
   apps" option for B2–B3.
2. Keep Rail reporting anonymous (recommended), or require sign-in.
3. Whether to clean up raw IPs already stored in production `rail_reports`
   (this changes production data).
4. Timing relative to M0 (the Block fix merge).
