# Raw IP address cleanup and retention: proposal

**Status:** proposal only, awaiting approval. No production data has been read, changed or deleted, and nothing here runs automatically. Prepared on the `hardening/moderation-release` branch, 2026-12-21.

**Readers:** the owner (decisions), whoever runs the migration (steps), and legal counsel (the privacy-policy items).

## 1. Summary

The hardening branch stops storing raw IP addresses in **new Rail reports** and replaces the plain IP hash in **new anonymous AI reports** with a keyed HMAC. Raw IPs are still stored in five other places, and records written before the change still hold them. This proposal covers:

- what is stored, where, and why;
- how to get record counts;
- a retention rule per store;
- a phased, reversible migration;
- the privacy and recovery implications.

Every step needs separate approval.

## 2. Inventory

| # | Store | Field | Written by | Purpose | After hardening |
|---|---|---|---|---|---|
| 1 | `rail_reports` (table, JSON `data`) | `data.reporterIp` (raw) | `POST /api/rail/posts/:id/report` | None in practice: never shown to admins, not used for dedupe | **Stopped.** New rows store `reporterKey` (HMAC). Old rows keep the raw IP. |
| 2 | `content_reports` | `reporter_user_id = 'anon:' + sha256('ai-report:' + ip)[0..24]` | `POST /api/ai/report`, signed out | Duplicate detection per reporter | **Stopped.** New rows use `anon:` + HMAC. Old values are an **unkeyed** hash: anyone with the database can recover the IPv4 address by trying all 2³² addresses. |
| 3 | `rail_likes` | `liker_ip` (raw), `UNIQUE(post_id, liker_ip)` | `POST /api/rail/posts/:id/like` | One like per IP per post | **Still written.** |
| 4 | `rail_posts` (JSON `data`) | `data.submitterIp` (raw) | `POST /api/rail/posts` | Abuse investigation (not used by code) | **Still written.** |
| 5 | `consent_log` | `ip_address` (raw) + `location` | Every consent checkbox (AI consent, 21+/Terms, Rail, profile) | Evidence of consent | **Still written.** The Privacy Policy discloses this and says these records are kept after account deletion. |
| 6 | `player_submissions` (JSON `data`) | `consent_ip`, `consent_city/region/country` | Legacy `/request-feature`, AI-first profile save | Evidence of consent | **Still written.** Removed from public JSON (`delete safe.consent_ip`). Shown to admins. |
| 7 | `visitor_log` (JSON `data`) | `ip` + city/region/country/org/**lat/long** | `logPageVisit` (website only, never in the apps) | Analytics | **Still written.** Disclosed in the Privacy Policy. |
| 8 | Firebase Firestore `visits` (client side) | `ip` + geo, from the visitor's own browser | `visitor-tracker.js` (website only) | Analytics | Unchanged. Outside the app database: cleanup is in the Firebase console. |

**Disclosures to third parties.** IPs from rows 5–7 are sent for geolocation to `ip-api.com` **over plain HTTP** (unencrypted), and from the browser (row 8) to ip-api.com, ipapi.co and freeipapi.com. This is not a storage issue, but it is part of the same privacy exposure (see section 6).

**Logs.** The new code never logs reporter IPs or the HMAC key; `smoke-moderation-hardening.js` asserts this. Whether older Railway logs contain IPs depends on Railway's log retention. Nothing in `server.js` logs them deliberately.

## 3. Record counts

Production counts are **not included**: this session has no production database access by policy (Railway variables are not read). The local development database is effectively empty (`visitor_log` 28 rows, everything else 0), so it says nothing about production.

The owner can get exact counts with these **read-only** queries in Railway → Postgres → Query (`SELECT` only, no locks beyond a normal read):

```sql
SELECT 'rail_reports with reporterIp' AS store, COUNT(*) FROM rail_reports WHERE COALESCE(data->>'reporterIp', '') <> ''
UNION ALL SELECT 'content_reports anon (unkeyed hash)', COUNT(*) FROM content_reports WHERE reporter_user_id LIKE 'anon:%' AND length(reporter_user_id) = 29
UNION ALL SELECT 'rail_likes', COUNT(*) FROM rail_likes
UNION ALL SELECT 'rail_posts with submitterIp', COUNT(*) FROM rail_posts WHERE COALESCE(data->>'submitterIp', '') <> ''
UNION ALL SELECT 'consent_log with ip', COUNT(*) FROM consent_log WHERE COALESCE(ip_address, '') <> ''
UNION ALL SELECT 'player_submissions with consent_ip', COUNT(*) FROM player_submissions WHERE COALESCE(data->>'consent_ip', '') <> ''
UNION ALL SELECT 'visitor_log', COUNT(*) FROM visitor_log
UNION ALL SELECT 'visitor_log older than 90 days', COUNT(*) FROM visitor_log WHERE created_at < now() - interval '90 days';
```

New HMAC ids in `content_reports` are `anon:` + 32 hex characters (37 in total); the old unkeyed ones are `anon:` + 24 (29 in total). That is how the query tells them apart.

## 4. Proposed retention

| Store | Proposal | Reason |
|---|---|---|
| 1. `rail_reports.reporterIp` | **Remove from existing rows.** | No operational use. The admin page never showed it, and duplicate checks for old reports no longer matter. |
| 2. Old `content_reports` anon ids | **Re-key**: replace each with `anon:legacy-` + HMAC(old value). | Breaks the brute-force link to the IP. Rows stay distinct, so the unique index and the admin "N reports" grouping are unchanged. |
| 3. `rail_likes.liker_ip` | **Change the code to store HMAC('ip', ip)**, then convert existing rows the same way. | Keeps one-like-per-IP without the raw IP. |
| 4. `rail_posts.submitterIp` | **Store HMAC going forward; remove from posts older than 90 days.** | 90 days covers a realistic abuse investigation. |
| 5. `consent_log.ip_address` | **Legal decision.** Options: (a) keep as is (current policy); (b) truncate to /24 (IPv4) or /48 (IPv6) after 12 months; (c) HMAC after 12 months. | It is evidence of consent; counsel must confirm what has to be provable. |
| 6. `player_submissions.consent_ip` | **Same decision as 5**, applied together. | Same purpose. |
| 7. `visitor_log` | **Delete rows older than 90 days; going forward store a truncated IP and drop lat/long.** | Analytics do not need full IPs or coordinates. |
| 8. Firestore `visits` | **Same 90-day rule**, set as a Firestore TTL policy on a timestamp field (Firebase console). | Same as 7. |

Implementing items 3, 4 and 7 means code changes outside the approved hardening scope (feature freeze). They are listed so they can be approved together, but are not on this branch.

## 5. Migration approach

All data steps are one-off scripts, reviewed beforehand and run manually by the owner (or with the owner present). None runs at server start.

1. **Backup (before anything else).**
   - Take a Railway Postgres backup or snapshot, plus a `pg_dump` of only the affected tables: `rail_reports`, `content_reports`, `rail_likes`, `rail_posts`, `visitor_log`, and `consent_log`/`player_submissions` if 5/6 are approved.
   - Store it encrypted, outside the repository, with access limited to the owner.
   - **Keep it 30 days, then destroy it.** Until then the "deleted" IPs still exist in the backup, so the privacy benefit only becomes complete when the backup is destroyed.
2. **Deploy the hardening branch first.** No new raw IPs then reach stores 1 and 2, so the cleanup will not need repeating.
3. **Dry run.** Run each script with `--dry-run` against a restored copy of the backup, never against production first. It prints only counts: rows matched and rows that would change.
4. **Run each step in one transaction per table, in batches** (for example, 1000 rows per statement) to keep locks short:
   - Store 1: `UPDATE rail_reports SET data = data - 'reporterIp' WHERE data ? 'reporterIp'`.
   - Store 2: a Node script, because the HMAC key is only in the environment. It reads each old anon id, computes `anon:legacy-` + HMAC, and updates by primary key. It never prints the values.
   - Store 7: `DELETE FROM visitor_log WHERE created_at < now() - interval '90 days'`.
   - Stores 3, 4, 5/6: only after their code change or legal decision is approved.
5. **Verify.**
   - Re-run the section 3 queries: the expected counts are 0 (store 1), 0 old-format ids (store 2), and 0 rows older than 90 days (store 7).
   - Check that the admin Reports and Rail pages still render.
6. **Record** what was run, when, by whom, and the before/after counts in the release notes. Record counts only, never values.

## 6. Privacy considerations

- **Data minimisation.** Stores 1, 2 and 7 have no need for raw or reversible IPs.
- **The old AI-report hash is effectively an IP address.** An unkeyed SHA-256 of an IPv4 address can be reversed in minutes, so it should be treated as personal data until re-keyed.
- **Privacy Policy wording.** For legal review; the policy is still marked as placeholder text:
  - It mentions IPs for consent records, website analytics and signed-out AI reports.
  - It does **not** mention that Rail likes and Rail posts store the IP. Store 4 has no code use, so the recommended fix is to stop storing it rather than disclose it.
  - "One-way hashed identifier derived from your IP address" for AI reports remains accurate, and is stronger with the keyed HMAC.
  - Rail reports could add: "Anonymous Rail reports store only a keyed one-way identifier, never your IP address."
- **Plain-HTTP geolocation.** Calls to `ip-api.com` over HTTP expose visitor IPs on the network path. They are listed here for the owner's decision: switch to an HTTPS provider, or drop server-side geolocation. Either is a code change outside this scope.
- **HMAC key handling.**
  - `REPORTER_HMAC_KEY` lives only in Railway variables.
  - Rotating it does not break anything. Existing keyed ids simply stop matching new ones, so a reporter could report the same post once more that day.
  - If the key leaks, keyed ids become brute-forceable like the old hash. Rotate the key and re-key the stored ids.

## 7. Recovery implications

- **Before the backup is destroyed:** any step can be undone by restoring the affected table from the backup. The current code reads both old and new row shapes. Admin pages never displayed `reporterIp`. Old anon ids and `legacy-` ids are both opaque strings.
- **After the backup is destroyed:** removals and re-keying are **irreversible by design**. Old raw IPs can no longer be produced for an abuse investigation or a legal request, which is the point. The owner should accept this explicitly.
- **Duplicate detection side effect:** after re-keying store 2 (and store 3 later), someone who reported or liked before the change can do so once more. This is low impact.
- **Deleted `visitor_log` rows** remove analytics history older than 90 days. Export an aggregate first (page counts by month) if it matters.

## 8. Decisions needed

1. Approve stores 1, 2 and 7 (data only, no code change) after the hardening deploy.
2. Approve the 30-day encrypted backup and its destruction date.
3. Legal decision on consent IPs (stores 5 and 6).
4. Approve a later code change for stores 3, 4 and 7 (forward-looking), and the geolocation transport.
5. Approve Privacy Policy wording changes, with counsel.

**Effort estimate:** scripts and dry run 3–4 h; production run with verification about 1 h with the owner present; code changes for 3/4/7 (separate scope) 3–5 h plus tests.
