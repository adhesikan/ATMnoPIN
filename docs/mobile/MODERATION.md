# Moderation: daily routine for the owner

The Community Guidelines and both app stores expect objectionable content to be handled **within 24 hours**. This is a one-person process that takes about 10 minutes a day.

## Email alerts for new reports

Each newly reported item emails the moderators right away: Fish Tank posts and replies, Poker Profiles, AI results, and Rail posts that exist. The email says only the category (e.g. "Harassment or bullying"), the kind of item, when it was submitted, how many reports are open, and a link to `https://www.atmwithnopin.com/admin#reports` (Rail: `/admin/rail`). The reported content, the reporter, their note and any ids stay in the admin dashboard, which needs your admin sign-in.

- **Who gets it:** `MODERATOR_EMAIL` in Railway (comma-separated, up to 5). If it isn't set, `ADMIN_EMAIL` gets it. It is sent from `AUTH_EMAIL_FROM` with the existing Resend key, so no new service is needed.
- **No duplicates:** one email per item while it's open, however many people report it. After you **Remove** or **Dismiss** it, a new report emails again, including one from the same member who reported it before (their earlier report is reopened). Rail posts: at most one email per post per day.
- **Limits:** at most 20 emails an hour. Alerts beyond that wait and go out when there is room ("waiting (hourly limit)" on the banner); after 24 hours of waiting they are marked undelivered. The dashboard count always shows every open report.
- **Failures:** a failed email is retried up to 3 more times, after about 1, 4 and 16 minutes. If it still fails it is marked undelivered ("UNDELIVERED (gave up)" on the banner), and the next report of that item tries again. Reports are always saved, whether or not the email goes out. Occasionally the same alert can arrive twice (for example after a timeout); email delivery is not guaranteed exactly once, so always work from the dashboard, not the inbox.
- **Rail reports** are anonymous (no sign-in). Each person can report a Rail post once a day; reports of posts that are not published are refused. Reporters are recorded only as a keyed fingerprint, never an IP address.
- **The dashboard banner** at the top of `/admin` shows the open report count, how old the oldest is (highlighted after 24 h), Rail reports from the last 7 days, and whether email alerts are on.

## Every day (once, same time each day)

1. Open `https://www.atmwithnopin.com/admin` on a computer (admin is not available in the apps), then the **Reports** tab. The tab shows the open count.
2. For each report:
   - **Fish Tank post or reply, Poker Profile:** read it in context ("Open ↗").
     - Breaks the Guidelines (hate, harassment, sexual content, threats, spam, doxxing, real-money solicitation) → **Remove**. Posts and replies are hidden; profiles become rejected.
     - Doesn't → **Dismiss**.
   - **AI-generated draft:** these are AI outputs a user flagged. They aren't stored or published, so there is nothing to remove. Read the excerpt. If the AI produced something harmful, note the feature, then **Mark reviewed**. If the same feature keeps producing bad output, switch it off (remove `OPENAI_API_KEY` in Railway disables all AI features at once) and ask for a prompt fix.
3. **Repeat offenders** (2+ removals, or any slur, threat or sexual content involving minors): ATM Accounts tab → find the user → **Ban** (signs them out everywhere). Suspected child sexual abuse material: do not download it, remove it, ban, and report it to NCMEC (CyberTipline) the same day.
4. **The Rail:** approve or reject pending posts (Rail tab). Nothing is public until approved.
5. **Photo cleanup** (Reports tab, bottom): should normally be empty. If items say "Cloudinary auto-delete not configured", delete each image in the Cloudinary console, then press **Mark removed**. "In use (kept)" items are shared with other content and are deliberately kept.

## Manual Cloudinary photo deletion (until automatic deletion is configured)

Production has no `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET`, so photos from deleted accounts are **not** removed from Cloudinary automatically. They wait in the queue as `pending` with the note "Set CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET…", and the server retries every 6 hours. Do this daily (step 5 above), or at least within 30 days of the deletion request (the Privacy Policy's deletion window):

1. `/admin` → **Reports** tab → **Photo cleanup (deleted accounts)**. Press **Run cleanup now** first: it re-checks every pending item and moves anything still used by other content to **In use (kept)**.
2. Work only on items with status **pending** whose note mentions `CLOUDINARY_API_KEY`. Each has passed the "still used elsewhere" check. Never delete **in_use** items: another profile or post still shows that image.
3. For each item, take the **public ID** from its URL. It is the part after `/image/upload/`, without any transformation segments (such as `c_fill,w_400`), the version segment (`v1712345678/`) and the file extension. Example: `https://res.cloudinary.com/<cloud>/image/upload/v1712345678/atm/featured/abc123.jpg` → `atm/featured/abc123`.
4. Cloudinary console → **Media Library** → search for the public ID → open the asset → check that the preview matches the queued URL → **Delete**. Then use **Invalidate CDN cache** if offered, or wait for the cached copy to expire.
5. Back in `/admin`, press **Mark removed** on that item and confirm. It is recorded as `done` with the note "removed manually by admin".
6. If an image isn't found in Cloudinary (already deleted), press **Mark removed** too.
7. Local `/uploads/...` items are deleted automatically. If one fails, it is gone anyway on the next Railway redeploy (ephemeral disk). Press **Mark removed**.

To switch to automatic deletion later, the owner adds `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` in Railway (Cloudinary → Settings → API Keys). The next queue run (≤ 10 min) deletes the pending items itself. No code change is needed.

## Known limitation and future enhancement

**Moderation history is not fully preserved.** Each member has one report row per item. If the same member reports an item again after it was dismissed or removed, that row is reopened, which replaces the earlier decision (`resolution`, `resolved_at`) with the new report. The owner accepted this trade-off on 2026-12-15. Future enhancement: keep every moderation action in an append-only history (who acted, action, time, previous status). For example, add a `content_report_actions` table written by `resolveContentReports()` and by the reopen path, plus a history view in the admin Reports tab. That would need a schema change and a deploy.

## Every week

- Check `hello@atmwithnopin.com` for reports sent by email, DMCA notices and deletion requests (deletions: ask the person to use My ATM → Delete my account; if they can't sign in, delete the account from ATM Accounts after confirming the email address).
- Review accounts (ATM Accounts → App Store review access): revoke passes once a review is finished.

## If you're away

Name a backup with an admin login, or turn off posting temporarily. Missing the 24-hour window repeatedly is a store-policy risk (Apple 1.2, Google UGC policy).

## Records

Removals are soft (content keeps `deleted_at`), reports keep their resolution and time. Don't delete rows by hand: they are your evidence that reports are handled.
