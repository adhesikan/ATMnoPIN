#!/usr/bin/env node
/*
 * Moderator report-notification smoke test.
 *
 * Self-contained: loads server.js as a module against a throwaway database
 * (SQLite by default, a fresh local Postgres DB when SMOKE_PG_URL is set),
 * listens on an ephemeral port and drives it over HTTP with synthetic users.
 * Global fetch is stubbed: Resend calls are recorded (and can be made to fail),
 * nothing leaves the machine. Never touches data/blog-posts.sqlite or production.
 *
 * Covers: email on a new Fish Tank / profile / AI / Rail report; contents
 * (category, item, time, admin link) and what must NOT be in it (reported
 * text, reporter, note, ids); no duplicates (repeat reports, parallel reports,
 * already-reported); claim released when reports are resolved; Rail one per
 * post per day; Rail validation (404 / 400 / duplicates, keyed reporter id,
 * no raw IP); reports saved when the email provider fails or is not
 * configured; bounded retries with backoff via the sweep (concurrent sweeps,
 * compare-and-set claims, stale 'sending' recovery, failed_final reclaimed by
 * a new report); hourly cap; admin summary API + dashboard banner.
 *
 * Usage:  node scripts/smoke-moderator-notifications.js
 * Exit code 0 = all checks passed, 1 = at least one failure.
 */

const http = require('http');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const DB_FILE = path.join(os.tmpdir(), `moderator-notify-smoke-${Date.now()}.sqlite`);
const ADMIN_EMAIL = 'smoke-admin@example.com';
const ADMIN_PASSWORD = 'smoke-admin-pass-123';

process.env.SQLITE_DB_FILE = DB_FILE;
process.env.ADMIN_EMAIL = ADMIN_EMAIL;
process.env.ADMIN_PASSWORD_HASH = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest('hex');
delete process.env.ADMIN_PASSWORD;
const testDb = require('./lib/test-db');
testDb.configure('moderator-notify');
for (const k of ['RAILWAY_ENVIRONMENT', 'RAILWAY_PROJECT_ID', 'RAILWAY_SERVICE_ID', 'NODE_ENV', 'OPENAI_API_KEY', 'MODERATOR_EMAIL']) delete process.env[k];
process.env.RESEND_API_KEY = 're_test_not_real';
process.env.AUTH_EMAIL_FROM = 'ATM <no-reply@example.com>';
process.env.MODERATOR_EMAIL_RETRY_MS = '20';
process.env.CLIENT_IP_SOURCE = 'x-forwarded-for';
process.env.REPORTER_HMAC_KEY = 'smoke-reporter-hmac-key-0123456789abcdef';

const sent = [];
let resendMode = 'ok'; // ok | fail | fail_once | throw
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('https://api.resend.com/')) {
    const body = JSON.parse(String(opts.body || '{}'));
    if (resendMode === 'throw') { const e = new Error('boom'); e.name = 'TypeError'; throw e; }
    if (resendMode === 'fail' || resendMode === 'fail_once') {
      if (resendMode === 'fail_once') resendMode = 'ok';
      sent.push({ failed: true, body });
      return { ok: false, status: 500, json: async () => ({}) };
    }
    sent.push({ body, auth: (opts.headers || {}).Authorization });
    return { ok: true, status: 200, json: async () => ({ id: 'email_1' }) };
  }
  return { ok: false, status: 404, json: async () => ({}) };
};

const app = require(path.join(__dirname, '..', 'server.js'));

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

let BASE = '';
function request(method, urlPath, { cookie, body, ip } = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const headers = {};
    if (ip) headers['X-Forwarded-For'] = ip;
    if (data != null) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    if (cookie) headers.Cookie = cookie;
    const req = http.request(BASE + urlPath, { method, headers }, (res) => {
      let chunks = '';
      res.on('data', (c) => chunks += c);
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(chunks); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text: chunks, json });
      });
    });
    req.on('error', reject);
    if (data != null) req.write(data);
    req.end();
  });
}

async function makeUser(email, username) {
  const user = await app.createUser({ email, username, display_name: username, status: 'active', email_verified_at: new Date().toISOString() });
  await app.recordUserTermsAcceptance(user.id);
  const token = app.createSessionToken();
  await app.createUserSession({ userId: user.id, tokenHash: app.hashAuthToken(token) });
  return { user, cookie: `${app.USER_SESSION_COOKIE}=${token}` };
}

const okSent = () => sent.filter((s) => !s.failed);
const settle = () => app.waitForModeratorNotifications();

async function main() {
  console.log(`Moderator notifications smoke — ${testDb.isPostgresMode() ? 'Postgres' : 'SQLite ' + DB_FILE}`);
  await app.initializeDatabase();
  await app.seedCommunityChannels();
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  BASE = `http://127.0.0.1:${app.server.address().port}`;
  const db = testDb.openTestDb(DB_FILE);
  const count = (sql, ...p) => Number(db.prepare(sql).get(...p).n);
  let r;

  r = await request('POST', '/api/admin/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  const admin = ((r.headers['set-cookie'] || [])[0] || '').split(';')[0];
  check('admin login', r.status === 200 && /^admin_session=/.test(admin));

  const alice = await makeUser('alice@example.com', 'alice');
  const bob = await makeUser('bob@example.com', 'bob');
  const carol = await makeUser('carol@example.com', 'carol');
  const post = await app.createCommunityPost({ userId: alice.user.id, channelSlug: 'general', body: 'SECRET-POST-TEXT about the river' });
  const post2 = await app.createCommunityPost({ userId: alice.user.id, channelSlug: 'general', body: 'second post' });

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nRecipients');
  check('falls back to ADMIN_EMAIL', JSON.stringify(app.moderatorRecipients()) === JSON.stringify([ADMIN_EMAIL]));
  process.env.MODERATOR_EMAIL = ' Mods@Example.com, second@example.com ,not-an-email, mods@example.com';
  check('MODERATOR_EMAIL: comma list, normalized, deduplicated, invalid dropped', JSON.stringify(app.moderatorRecipients()) === JSON.stringify(['mods@example.com', 'second@example.com']));

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nNew Fish Tank report → one email');
  r = await request('POST', `/api/community/posts/${post.id}/report`, { cookie: bob.cookie, body: { reason: 'harassment', details: 'SECRET-NOTE from bob' } });
  check('report saved (200)', r.status === 200 && r.json.ok === true && !r.json.already_reported);
  await settle();
  check('exactly one email sent', okSent().length === 1, String(okSent().length));
  const mail = okSent()[0] && okSent()[0].body;
  check('sent to the configured moderators via Resend', mail && JSON.stringify(mail.to) === JSON.stringify(['mods@example.com', 'second@example.com']) && mail.from === process.env.AUTH_EMAIL_FROM && okSent()[0].auth === 'Bearer re_test_not_real');
  check('subject names the category', mail && mail.subject === '[ATM moderation] New report: Harassment or bullying', mail && mail.subject);
  check('body: category, item type, UTC time', mail && /Category: Harassment or bullying/.test(mail.text) && /Item: Fish Tank post/.test(mail.text) && /Submitted: \d{4}-\d\d-\d\d \d\d:\d\d UTC/.test(mail.text));
  check('body: secure admin link (https www, sign-in required)', mail && mail.text.includes('https://www.atmwithnopin.com/admin#reports') && mail.html.includes('href="https://www.atmwithnopin.com/admin#reports"'));
  check('body: open-report backlog count', mail && /Open reports: 1 on 1 item\b/.test(mail.text), mail && mail.text);
  const everything = mail ? mail.subject + mail.text + mail.html : '';
  check('no reported content in the email', !everything.includes('SECRET-POST-TEXT'));
  check('no reporter note in the email', !everything.includes('SECRET-NOTE'));
  check('no reporter / author identity in the email', !/bob|alice|@example\.com/i.test(mail.text + mail.html));
  check('no ids in the email', !everything.includes(post.id) && !everything.includes(bob.user.id));

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nNo duplicates');
  r = await request('POST', `/api/community/posts/${post.id}/report`, { cookie: bob.cookie, body: { reason: 'spam' } });
  await settle();
  check('same reporter again: already_reported, no email', r.json.already_reported === true && okSent().length === 1);
  r = await request('POST', `/api/community/posts/${post.id}/report`, { cookie: carol.cookie, body: { reason: 'spam' } });
  await settle();
  check('another reporter, item still open: report saved, no second email', r.status === 200 && !r.json.already_reported && okSent().length === 1);
  check('both reports stored', count("SELECT COUNT(*) AS n FROM content_reports WHERE target_id = ? AND status = 'open'", post.id) === 2);
  const before = okSent().length;
  const par = await Promise.all([bob, carol].map((u) => request('POST', `/api/community/posts/${post2.id}/report`, { cookie: u.cookie, body: { reason: 'spam' } })));
  await settle();
  check('two parallel first reports of one item: one email', par.every((x) => x.status === 200) && okSent().length === before + 1, `${okSent().length - before}`);
  const direct = await Promise.all([1, 2, 3].map(() => app.notifyModeratorsOfReport({ targetType: 'community_post', targetId: post2.id, category: 'Spam or scam' })));
  check('concurrent notify calls for one item: none sent again (claim row)', direct.every((d) => d.reason === 'duplicate') && okSent().length === before + 1);

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nResolving releases the item');
  r = await request('POST', '/api/admin/reports/resolve', { cookie: admin, body: { target_type: 'community_post', target_id: post2.id, action: 'dismiss' } });
  check('dismiss → 200', r.status === 200 && r.json.reports_closed === 2);
  const dave = await makeUser('dave@example.com', 'dave');
  r = await request('POST', `/api/community/posts/${post2.id}/report`, { cookie: dave.cookie, body: { reason: 'hate' } });
  await settle();
  check('new report after dismissal → a new email', r.status === 200 && okSent().length === before + 2 && okSent()[okSent().length - 1].body.subject.endsWith('Hate speech or slurs'));

  // ─────────────────────────────────────────────────────────────────────────
  // Regression (production acceptance test 2026-12-15): a member reported a
  // post, the admin dismissed it, and the SAME member reported the same post
  // again. The unique (reporter, target) index swallowed the second report as
  // "already reported": nothing stored, no email, dashboard "No open reports".
  console.log('\nRegression: same member re-reports the same post after dismissal');
  const frank = await makeUser('frank@example.com', 'frank');
  const rp = await app.createCommunityPost({ userId: alice.user.id, channelSlug: 'general', body: 'regression post' });
  let m0 = okSent().length;
  r = await request('POST', `/api/community/posts/${rp.id}/report`, { cookie: frank.cookie, body: { reason: 'spam', details: 'first' } });
  await settle();
  check('1st report: saved, email sent', r.status === 200 && r.json.already_reported === false && okSent().length === m0 + 1);
  r = await request('POST', '/api/admin/reports/resolve', { cookie: admin, body: { target_type: 'community_post', target_id: rp.id, action: 'dismiss' } });
  check('admin dismisses it', r.status === 200 && r.json.reports_closed === 1);
  r = await request('GET', '/api/admin/reports/summary', { cookie: admin });
  const openBefore = r.json.open_reports;
  m0 = okSent().length;
  r = await request('POST', `/api/community/posts/${rp.id}/report`, { cookie: frank.cookie, body: { reason: 'harassment', details: 'second time' } });
  await settle();
  check('2nd report by the SAME member: accepted as a new report (not "already reported")', r.status === 200 && r.json.already_reported === false, JSON.stringify(r.json));
  const row = db.prepare('SELECT status, reason, details, resolved_at, resolution FROM content_reports WHERE reporter_user_id = ? AND target_id = ?').get(frank.user.id, rp.id);
  check('report is open again with the new reason/note (resolution cleared)', row && row.status === 'open' && row.reason === 'harassment' && row.details === 'second time' && !row.resolved_at && !row.resolution, JSON.stringify(row));
  check('still one row per member + post (unique index kept)', count('SELECT COUNT(*) AS n FROM content_reports WHERE reporter_user_id = ? AND target_id = ?', frank.user.id, rp.id) === 1);
  check('moderator email sent for the re-report', okSent().length === m0 + 1 && okSent()[m0].body.subject === '[ATM moderation] New report: Harassment or bullying');
  r = await request('GET', '/api/admin/reports/summary', { cookie: admin });
  check('dashboard summary shows it (open count +1)', r.json.open_reports === openBefore + 1);
  r = await request('GET', '/api/admin/reports', { cookie: admin });
  check('admin Reports queue lists the post again', (r.json.items || []).some((it) => it.target_id === rp.id));
  m0 = okSent().length;
  r = await request('POST', `/api/community/posts/${rp.id}/report`, { cookie: frank.cookie, body: { reason: 'spam' } });
  await settle();
  check('3rd report while still open: already_reported, no email', r.json.already_reported === true && okSent().length === m0);
  r = await request('POST', '/api/admin/reports/resolve', { cookie: admin, body: { target_type: 'community_post', target_id: rp.id, action: 'dismiss' } });
  m0 = okSent().length;
  const race = await Promise.all([1, 2].map(() => request('POST', `/api/community/posts/${rp.id}/report`, { cookie: frank.cookie, body: { reason: 'spam' } })));
  await settle();
  check('two simultaneous re-reports after a 2nd dismissal: one reopens, one is a duplicate, one email',
    race.filter((x) => x.json.already_reported === false).length === 1 && race.filter((x) => x.json.already_reported === true).length === 1 && okSent().length === m0 + 1);
  // Same for a Poker Profile.
  const prof2 = { id: crypto.randomUUID(), slug: 'reprofile', name: 'Re', email: 're@example.com', status: 'approved', edit_token: crypto.randomBytes(16).toString('hex'), created_at: new Date().toISOString() };
  await app.insertPlayerSubmissionRow(prof2);
  await request('POST', '/api/community/profiles/reprofile/report', { cookie: frank.cookie, body: { reason: 'spam' } });
  await settle();
  await request('POST', '/api/admin/reports/resolve', { cookie: admin, body: { target_type: 'player_profile', target_id: prof2.id, action: 'dismiss' } });
  m0 = okSent().length;
  r = await request('POST', '/api/community/profiles/reprofile/report', { cookie: frank.cookie, body: { reason: 'personal_info' } });
  await settle();
  check('Poker Profile: same member re-reports after dismissal → open + email', r.json.already_reported === false && okSent().length === m0 + 1
    && count("SELECT COUNT(*) AS n FROM content_reports WHERE reporter_user_id = ? AND target_id = ? AND status = 'open'", frank.user.id, prof2.id) === 1);

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nOther report types');
  const prof = { id: crypto.randomUUID(), slug: 'moddy', name: 'Moddy', email: 'm@example.com', status: 'approved', edit_token: crypto.randomBytes(16).toString('hex'), created_at: new Date().toISOString() };
  await app.insertPlayerSubmissionRow(prof);
  let n0 = okSent().length;
  r = await request('POST', '/api/community/profiles/moddy/report', { cookie: bob.cookie, body: { reason: 'personal_info' } });
  await settle();
  check('Poker Profile report → email "Poker Profile"', r.status === 200 && okSent().length === n0 + 1 && /Item: Poker Profile/.test(okSent()[n0].body.text));
  n0 = okSent().length;
  r = await request('POST', '/api/ai/report', { body: { feature: 'rail_rewrite', content: 'SECRET-AI-TEXT', details: 'SECRET-AI-NOTE' } });
  await settle();
  const aiMail = okSent()[n0] && okSent()[n0].body;
  check('AI output report (signed out) → email', r.status === 200 && okSent().length === n0 + 1);
  check('AI email: category names the feature, no AI text or note', aiMail && aiMail.subject === '[ATM moderation] New report: AI-generated content (Rail AI rewrite)' && !(aiMail.text + aiMail.html).includes('SECRET-AI'));
  db.prepare("INSERT INTO rail_posts (id, status, data) VALUES (?, 'approved', ?)").run('rail-post-1', JSON.stringify({ id: 'rail-post-1', content: 'x' }));
  db.prepare("INSERT INTO rail_posts (id, status, data) VALUES (?, 'approved', ?)").run('rail-post-2', JSON.stringify({ id: 'rail-post-2', content: 'x' }));
  db.prepare("INSERT INTO rail_posts (id, status, data) VALUES (?, 'pending', ?)").run('rail-pending', JSON.stringify({ id: 'rail-pending', content: 'x' }));
  n0 = okSent().length;
  r = await request('POST', '/api/rail/posts/no-such-post/report', { ip: '198.51.100.7', body: { reportType: 'spam' } });
  await settle();
  check('Rail report of a post that does not exist: 404, not stored, no email', r.status === 404 && okSent().length === n0 && count("SELECT COUNT(*) AS n FROM rail_reports WHERE post_id = 'no-such-post'") === 0);
  r = await request('POST', '/api/rail/posts/rail-pending/report', { ip: '198.51.100.7', body: { reportType: 'spam' } });
  check('Rail report of an unpublished post: 404', r.status === 404 && count("SELECT COUNT(*) AS n FROM rail_reports WHERE post_id = 'rail-pending'") === 0);
  r = await request('POST', '/api/rail/posts/rail-post-1/report', { ip: '198.51.100.7', body: { reportType: 'harassment', details: 'SECRET-RAIL-NOTE' } });
  await settle();
  const railMail = okSent()[n0] && okSent()[n0].body;
  check('Rail report → email linking to /admin/rail', r.status === 200 && r.json.already_reported === false && railMail && railMail.text.includes('https://www.atmwithnopin.com/admin/rail') && /Item: Rail post/.test(railMail.text) && !(railMail.text + railMail.html).includes('SECRET-RAIL'));
  check('Rail report stored with its post id', count("SELECT COUNT(*) AS n FROM rail_reports WHERE post_id = 'rail-post-1' AND status = 'pending'") === 1);
  const railRow = db.prepare("SELECT data FROM rail_reports WHERE post_id = 'rail-post-1'").get();
  check('Rail report stores a keyed reporter id, never the IP', railRow && !railRow.data.includes('198.51.100.7') && !/reporterIp/.test(railRow.data) && /"reporterKey":"[0-9a-f]{32}"/.test(railRow.data));
  r = await request('POST', '/api/rail/posts/rail-post-1/report', { ip: '198.51.100.7', body: { reportType: 'spam' } });
  check('same reporter, same post, same day: already_reported, not stored again', r.status === 200 && r.json.already_reported === true && count("SELECT COUNT(*) AS n FROM rail_reports WHERE post_id = 'rail-post-1'") === 1);
  r = await request('POST', '/api/rail/posts/rail-post-1/report', { ip: '203.0.113.9', body: { reportType: 'spam' } });
  await settle();
  check('second reporter of the same post today: stored, no second email', r.status === 200 && r.json.already_reported === false && okSent().length === n0 + 1 && count("SELECT COUNT(*) AS n FROM rail_reports WHERE post_id = 'rail-post-1'") === 2);
  r = await request('POST', '/api/rail/posts/rail-post-2/report', { ip: '198.51.100.7', body: { reportType: 'not-a-type' } });
  check('unknown Rail type → 400, not stored', r.status === 400 && count("SELECT COUNT(*) AS n FROM rail_reports WHERE post_id = 'rail-post-2'") === 0);
  r = await request('POST', '/api/rail/posts/rail-post-2/report', { ip: '198.51.100.7', body: { reportType: 'other', details: '<script>x</script>' } });
  await settle();
  const odd = okSent()[okSent().length - 1].body;
  check('Rail "other" → email category "Other", no raw input in the email', r.status === 200 && odd.subject.endsWith('New report: Other') && !/<script/i.test(odd.text + odd.html));

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nEmail failures never affect reports');
  const erin = await makeUser('erin@example.com', 'erin');
  const p3 = await app.createCommunityPost({ userId: alice.user.id, channelSlug: 'general', body: 'third' });
  resendMode = 'fail_once';
  n0 = okSent().length;
  r = await request('POST', `/api/community/posts/${p3.id}/report`, { cookie: erin.cookie, body: { reason: 'violence' } });
  check('provider 500 on first try: report still saved, 200', r.status === 200 && count('SELECT COUNT(*) AS n FROM content_reports WHERE target_id = ?', p3.id) === 1);
  await settle();
  check('first attempt failed: queued for retry (attempt 1)', count("SELECT COUNT(*) AS n FROM moderator_notifications WHERE dedupe_key = ? AND status = 'retry' AND attempts = 1", `community_post:${p3.id}`) === 1);
  check('backoff: base, 4x, 16x', app.moderatorRetryDelayMs(1) === 20 && app.moderatorRetryDelayMs(2) === 80 && app.moderatorRetryDelayMs(3) === 320);
  process.env.MODERATOR_EMAIL_RETRY_MS = '600000'; // deterministic "too early", whatever the DB speed
  await app.runModeratorNotificationSweep();
  check('sweep before the backoff has passed: nothing sent', okSent().length === n0);
  process.env.MODERATOR_EMAIL_RETRY_MS = '20';
  await new Promise((r2) => setTimeout(r2, 40));
  const sweeps = await Promise.all([app.runModeratorNotificationSweep(), app.runModeratorNotificationSweep()]);
  check('two concurrent sweeps: retried once, then sent (one email)', okSent().length === n0 + 1 && sweeps.reduce((t, x) => t + x.processed, 0) === 1
    && count("SELECT COUNT(*) AS n FROM moderator_notifications WHERE dedupe_key = ? AND status = 'sent' AND attempts = 2", `community_post:${p3.id}`) === 1);
  const p4 = await app.createCommunityPost({ userId: alice.user.id, channelSlug: 'general', body: 'fourth' });
  resendMode = 'fail';
  const failedBefore = sent.filter((x) => x.failed).length;
  r = await request('POST', `/api/community/posts/${p4.id}/report`, { cookie: erin.cookie, body: { reason: 'violence' } });
  await settle();
  for (let i = 0; i < app.MODERATOR_EMAIL_MAX_ATTEMPTS; i++) { await new Promise((r2) => setTimeout(r2, 20 * Math.pow(4, i) + 30)); await app.runModeratorNotificationSweep(); }
  check('provider down: report saved; bounded retries, then failed_final', r.status === 200 && count('SELECT COUNT(*) AS n FROM content_reports WHERE target_id = ?', p4.id) === 1
    && count("SELECT COUNT(*) AS n FROM moderator_notifications WHERE dedupe_key = ? AND status = 'failed_final' AND attempts = ?", `community_post:${p4.id}`, app.MODERATOR_EMAIL_MAX_ATTEMPTS) === 1
    && sent.filter((x) => x.failed).length - failedBefore === app.MODERATOR_EMAIL_MAX_ATTEMPTS, String(sent.filter((x) => x.failed).length - failedBefore));
  r = await request('GET', '/api/admin/reports/summary', { cookie: admin });
  check('admin summary shows the undelivered alert', r.json && r.json.email_alerts.failed_24h >= 1);
  resendMode = 'ok';
  n0 = okSent().length;
  const gina = await makeUser('gina@example.com', 'gina');
  r = await request('POST', `/api/community/posts/${p4.id}/report`, { cookie: gina.cookie, body: { reason: 'spam' } });
  await settle();
  check('a new report after a failed alert is not suppressed: email sent', r.status === 200 && okSent().length === n0 + 1
    && count("SELECT COUNT(*) AS n FROM moderator_notifications WHERE dedupe_key = ? AND status = 'sent'", `community_post:${p4.id}`) === 1);
  // A worker that crashed mid-send leaves a stale 'sending' row: it is recovered.
  const stale = new Date(Date.now() - 11 * 60 * 1000).toISOString();
  db.prepare("INSERT INTO moderator_notifications (dedupe_key, target_type, status, attempts, created_at, updated_at) VALUES ('ai_output:stale-1', 'ai_output', 'sending', 0, ?, ?)").run(stale, stale);
  n0 = okSent().length;
  await app.runModeratorNotificationSweep();
  check('stale "sending" row (crashed worker) is retried and sent', okSent().length === n0 + 1 && count("SELECT COUNT(*) AS n FROM moderator_notifications WHERE dedupe_key = 'ai_output:stale-1' AND status = 'sent'") === 1);
  const fresh = new Date().toISOString();
  db.prepare("INSERT INTO moderator_notifications (dedupe_key, target_type, status, attempts, created_at, updated_at) VALUES ('ai_output:busy-1', 'ai_output', 'sending', 0, ?, ?)").run(fresh, fresh);
  await app.runModeratorNotificationSweep();
  check('a "sending" row owned by a live worker is left alone', count("SELECT COUNT(*) AS n FROM moderator_notifications WHERE dedupe_key = 'ai_output:busy-1' AND status = 'sending'") === 1);
  check('claims are compare-and-set: a stale read cannot take the row', (await app.claimModeratorNotification({ dedupe_key: 'ai_output:busy-1', status: 'sending', updated_at: '2000-01-01T00:00:00.000Z' }, new Date().toISOString())) === false);
  const old = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
  db.prepare("INSERT INTO moderator_notifications (dedupe_key, target_type, status, attempts, created_at, updated_at) VALUES ('ai_output:old-throttle', 'ai_output', 'throttled', 0, ?, ?)").run(old, old);
  await app.runModeratorNotificationSweep();
  check('throttled for over 24 h → failed_final (visible, reclaimable)', count("SELECT COUNT(*) AS n FROM moderator_notifications WHERE dedupe_key = 'ai_output:old-throttle' AND status = 'failed_final'") === 1);
  const p5 = await app.createCommunityPost({ userId: alice.user.id, channelSlug: 'general', body: 'fifth' });
  resendMode = 'throw';
  r = await request('POST', `/api/community/posts/${p5.id}/report`, { cookie: erin.cookie, body: { reason: 'spam' } });
  await settle();
  check('network error: report saved, 200', r.status === 200 && count('SELECT COUNT(*) AS n FROM content_reports WHERE target_id = ?', p5.id) === 1);
  resendMode = 'ok';
  const key = process.env.RESEND_API_KEY;
  delete process.env.RESEND_API_KEY;
  const p6 = await app.createCommunityPost({ userId: alice.user.id, channelSlug: 'general', body: 'sixth' });
  n0 = sent.length;
  r = await request('POST', `/api/community/posts/${p6.id}/report`, { cookie: erin.cookie, body: { reason: 'spam' } });
  await settle();
  check('email not configured: report saved, nothing sent, no claim', r.status === 200 && sent.length === n0 && count('SELECT COUNT(*) AS n FROM moderator_notifications WHERE dedupe_key = ?', `community_post:${p6.id}`) === 0);
  process.env.RESEND_API_KEY = key;
  const failedLog = count("SELECT COUNT(*) AS n FROM moderator_notifications WHERE last_error LIKE '%re_test%'");
  check('stored errors never contain the API key', failedLog === 0);

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nHourly cap');
  n0 = okSent().length;
  const res = [];
  for (let i = 0; i < app.MODERATOR_EMAIL_HOURLY_MAX + 3; i++) res.push(await app.notifyModeratorsOfReport({ targetType: 'ai_output', targetId: `cap-${i}`, category: 'AI-generated content' }));
  const throttled = res.filter((x) => x.reason === 'throttled').length;
  check('emails stop at the hourly cap; the rest are marked throttled', okSent().length - n0 <= app.MODERATOR_EMAIL_HOURLY_MAX && throttled >= 3 && count("SELECT COUNT(*) AS n FROM moderator_notifications WHERE status = 'throttled'") === throttled, `${okSent().length - n0} sent, ${throttled} throttled`);

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nAdmin dashboard: pending count');
  r = await request('GET', '/api/admin/reports/summary');
  check('summary requires admin (401)', r.status === 401);
  r = await request('GET', '/api/admin/reports/summary', { cookie: admin });
  const open = count("SELECT COUNT(*) AS n FROM content_reports WHERE status = 'open'");
  check('summary: open report + item counts match the database', r.status === 200 && r.json.open_reports === open && r.json.open_items > 0 && r.json.oldest_open_at, JSON.stringify(r.json));
  check('summary: Rail reports (7 days)', r.json.rail_reports_7d === 3);
  check('summary: email alert status, recipients counted not listed', r.json.email_alerts.configured === true && r.json.email_alerts.recipients === 2 && r.json.email_alerts.failed_24h >= 1 && !JSON.stringify(r.json).includes('mods@example.com'));
  check('summary is no-store', /no-store/.test(r.headers['cache-control'] || ''));
  r = await request('GET', '/admin', { cookie: admin });
  check('dashboard has the moderation banner and #reports deep link', r.status === 200 && r.text.includes('id="modSummary"') && r.text.includes('/api/admin/reports/summary') && r.text.includes("location.hash === '#reports'"));
  r = await request('GET', '/admin');
  check('signed-out /admin login keeps #reports after sign-in', r.status === 200 && r.text.includes("(location.hash === '#reports' ? '#reports' : '')"));

  db.close();
  app.server.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error('Smoke test crashed:', err);
  process.exit(1);
});
