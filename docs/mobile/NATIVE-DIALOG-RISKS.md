# Native browser dialogs in the apps: remaining risks

Status: **documented only, not changed.** Fixing these needs separate approval
(feature freeze). Line numbers refer to `server.js` at commit 16c62b1
(`fix/block-confirm-dialog`).

## Why this matters

In the iOS app, after the app has been relaunched, WebKit could leave a page's
`window.confirm()` unanswered. No dialog was shown and the page stayed frozen.
It was found in iOS acceptance runs 49633150079, 49829448518 and 49856402200
(four of six full-suite phone runs). Diagnostics showed the confirm request
never reached the app's `WKUIDelegate`. Block was moved to an in-page
`<dialog>` (16c62b1).

`alert()` and `prompt()` go through the same WebKit dialog path
(`runJavaScriptAlertPanel`, `runJavaScriptTextInputPanel`). **They were not
tested after a relaunch.** Assume they can freeze the page the same way until
proven otherwise. Even when they work, a native prompt is a poor mobile
experience: a single free-text field, and a typed number for choices.

Out of scope (excluded in the apps by `handleNativeAppExclusions()`): `/admin`,
`/api/admin/*`, and `/chat.html`. Their dialogs (admin moderation, revoke pass,
delete species/submission, points; chat pin/PIN/delete) are web-only.

## Reachable in the apps, by priority

| # | Where | Calls | Why it matters |
|---|---|---|---|
| **1** | **The Rail, Report a post** (`/rail`, `railReport()`, ~8392) | `prompt()` asks for the reason as a typed number 1–7, then `alert('Report submitted…')` | **Store-required safety flow** (UGC reporting, App Review 1.2). A freeze means the user can't report. Also a **separate bug**: it ignores the response, so it says "Report submitted" even when the server rejects the report (401, 429, 5xx), and network errors are silently swallowed. |
| 2 | **AI content report button** (`AI_REPORT_SCRIPT`, ~1711–1735). Used on the AI profile generator (`/ai-profile-generator`: profile draft, Wildlife alter ego), `/profile/setup` (AI personality, AI chronicle) and The Rail's AI rewrite | `alert()` when empty, `prompt()` for the optional reason, `alert()` for the result and errors | Reporting AI-generated content (App Review 1.2 / AI disclosure). Same freeze risk as #1. |
| 3 | **My ATM, Unblock** (`renderSafetyWidget`, ~13724) | `alert()` only when unblock fails | Error path only. A freeze would hide the failure. Low frequency. |
| 4 | **The Rail, composer** (`railAgeConfirm` ~8258, `railAIRewrite` ~8267–8285, `railImagesSelected` ~8293–8304) | `alert()` for the 21+ checkbox, AI consent, AI errors, photo limit/size and upload errors | Validation and errors on a posting flow. A freeze blocks posting. |
| 5 | **Poker Profile setup** (`/profile/setup/<token>`, ~10505–10660) | `alert()` for photo missing, AI consent, story length, submit errors | Validation and errors on optional enrichment. |

The Rail's post-edit functions (`railEdit*`, ~8803–8873, including a
`window.confirm()` at ~8858) are in `renderAdminRailPage`, which is admin-only
and not reachable in the apps.

## Recommended approach (needs approval)

1. **Rail report (#1):** reuse the Fish Tank Report dialog (`renderSafetyWidget`,
   `#atmReportDlg`), with radio reasons instead of a typed number. Check the
   response, show the server's error, and handle 401 by sending the user to
   sign in. Add a CI acceptance scenario for it that runs after a relaunch.
2. **AI report (#2):** the same dialog pattern, with an optional details field.
3. **#3–#5:** replace `alert()` with inline status text (`role="status"`),
   the way the Fish Tank composer already does.
4. Add a smoke check that fails if a page reachable in the apps contains
   `alert(`, `confirm(` or `prompt(`.
