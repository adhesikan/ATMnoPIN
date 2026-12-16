#!/usr/bin/env node
/*
 * Mobile app readiness smoke test (Phase 1 of the ATM with No PIN apps).
 *
 * Self-contained: loads server.js as a module against a throwaway SQLite
 * database, listens on an ephemeral port and drives it over HTTP with
 * synthetic users. Global fetch is stubbed, so nothing leaves the machine.
 * Never touches data/blog-posts.sqlite, production, Firebase or OpenAI.
 *
 * Covers: static file allowlist, in-app exclusions (chat/admin/analytics),
 * app shell markup, 21+/Terms acceptance, objectionable-term filter, content
 * reports + admin review, user blocks, account deletion, AI disclosures,
 * legal pages and native share markup.
 *
 * Usage:  node scripts/smoke-mobile-readiness.js
 * Exit code 0 = all checks passed, 1 = at least one failure.
 */

const http = require('http');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const DB_FILE = path.join(os.tmpdir(), `mobile-readiness-smoke-${Date.now()}.sqlite`);
const ADMIN_EMAIL = 'smoke-admin@example.com';
const ADMIN_PASSWORD = 'smoke-admin-pass-123';

process.env.SQLITE_DB_FILE = DB_FILE;
process.env.ADMIN_EMAIL = ADMIN_EMAIL;
// Postgres runs set DATABASE_URL, i.e. production mode, where only the SHA-256 hash is accepted.
process.env.ADMIN_PASSWORD_HASH = require('crypto').createHash('sha256').update(ADMIN_PASSWORD).digest('hex');
delete process.env.ADMIN_PASSWORD;
const testDb = require('./lib/test-db');
testDb.configure('mobile-readiness'); // SQLite by default; fresh Postgres DB when SMOKE_PG_URL is set
delete process.env.RAILWAY_ENVIRONMENT;
delete process.env.RAILWAY_PROJECT_ID;
delete process.env.RAILWAY_SERVICE_ID;
delete process.env.NODE_ENV;
delete process.env.OPENAI_API_KEY;
delete process.env.RESEND_API_KEY;

global.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

const Database = require('better-sqlite3');
const app = require(path.join(__dirname, '..', 'server.js'));

const APP_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 ATMwithNoPINApp/1.0';
const WEB_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1';

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

let BASE = '';
function request(method, urlPath, { cookie, body, ua = WEB_UA, contentType } = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const headers = { 'User-Agent': ua };
    if (data != null || contentType) headers['Content-Type'] = contentType || 'application/json';
    if (data != null) headers['Content-Length'] = Buffer.byteLength(data);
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

async function makeUser(email, { username = null, display_name = '' } = {}) {
  const user = await app.createUser({ email, username, display_name, status: 'active', email_verified_at: new Date().toISOString() });
  // Accounts with a @username have accepted the current 21+/Terms (set at /account/setup).
  if (user.username) await app.recordUserTermsAcceptance(user.id);
  const token = app.createSessionToken();
  await app.createUserSession({ userId: user.id, tokenHash: app.hashAuthToken(token) });
  return { user, cookie: `${app.USER_SESSION_COOKIE}=${token}` };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log(`Mobile readiness smoke — temp DB ${DB_FILE}`);
  await app.initializeDatabase();
  await app.seedCommunityChannels();
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  BASE = `http://127.0.0.1:${app.server.address().port}`;
  const db = testDb.openTestDb(DB_FILE);
  let r;

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nDatabase');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
  check('content_reports + user_blocks tables exist', tables.includes('content_reports') && tables.includes('user_blocks'));
  await app.initializeDatabase();
  check('schema init is idempotent', true);

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nStatic files: only public assets are served');
  for (const p of ['/server.js', '/.env.example', '/package.json', '/package-lock.json', '/CLAUDE.md', '/README.md', '/data/blog-posts.sqlite', '/data/blog-posts.json', '/scripts/smoke-community.js', '/node_modules/pg/package.json', '/mobile/capacitor.config.ts', '/.git/config', '/docs/mobile/README.md']) {
    r = await request('GET', p);
    check(`${p} → 404`, r.status === 404 && !r.text.includes('require(') , String(r.status));
  }
  for (const [p, type] of [['/app-shell.js', 'text/javascript'], ['/account-nav.js', 'text/javascript'], ['/visitor-tracker.js', 'text/javascript'], ['/logo.svg', 'image/svg+xml'], ['/favicon.ico', 'image/x-icon'], ['/shop.html', 'text/html'], ['/chat.html', 'text/html']]) {
    r = await request('GET', p);
    check(`${p} served (${type})`, r.status === 200 && String(r.headers['content-type']).startsWith(type), `${r.status} ${r.headers['content-type']}`);
  }

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nApp shell markup (inert on the web)');
  for (const p of ['/', '/shop.html', '/community', '/blog', '/login']) {
    r = await request('GET', p);
    const headEnd = r.text.indexOf('</head>');
    check(`${p}: app-shell head snippet in <head>`, r.text.indexOf("classList.add('atm-app')") > 0 && r.text.indexOf("classList.add('atm-app')") < headEnd);
    check(`${p}: /app-shell.js included`, r.text.includes('<script src="/app-shell.js" defer></script>'));
    check(`${p}: no viewport-fit in served HTML (added only in-app)`, !/<meta name="viewport"[^>]*viewport-fit/.test(r.text));
  }

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nIn-app exclusions (presentation only)');
  r = await request('GET', '/chat.html', { ua: APP_UA });
  check('app: /chat.html → "Not available in the app"', r.status === 404 && r.text.includes('Not available in the app') && !r.text.includes('firebase'), String(r.status));
  r = await request('GET', '/chat.html');
  check('web: /chat.html unchanged', r.status === 200 && r.text.includes('visitor-tracker.js'));
  r = await request('GET', '/admin', { ua: APP_UA });
  check('app: /admin → not available', r.status === 404 && r.text.includes('Site administration is only available on the website'));
  r = await request('GET', '/admin/rail', { ua: APP_UA });
  check('app: /admin/rail → not available', r.status === 404);
  r = await request('GET', '/admin');
  check('web: /admin login still served', r.status === 200 && !r.text.includes('Not available in the app'));
  r = await request('GET', '/api/admin/users', { ua: APP_UA });
  check('app: /api/admin/* → 403', r.status === 403);
  r = await request('GET', '/api/admin/users');
  check('web: /api/admin/* still requires admin session (401)', r.status === 401);
  r = await request('GET', '/', { ua: APP_UA });
  check('app: homepage omits visitor tracker', r.status === 200 && !r.text.includes('/visitor-tracker.js'));
  r = await request('GET', '/');
  check('web: homepage keeps visitor tracker', r.text.includes('<script type="module" src="/visitor-tracker.js"></script>'));
  const visits = () => db.prepare('SELECT COUNT(*) AS n FROM visitor_log').get().n;
  await sleep(150);
  const v0 = visits();
  await request('GET', '/community', { ua: APP_UA });
  await request('GET', '/blog', { ua: APP_UA });
  await sleep(300);
  check('app: no server visitor-log rows written', visits() === v0, `${v0} → ${visits()}`);
  await request('GET', '/community');
  await sleep(300);
  check('web: visitor log unchanged behaviour (row written)', visits() === v0 + 1, `${v0} → ${visits()}`);
  check('isNativeAppRequest only matches the marker', app.isNativeAppRequest({ headers: { 'user-agent': APP_UA } }) && !app.isNativeAppRequest({ headers: { 'user-agent': WEB_UA } }) && !app.isNativeAppRequest({ headers: {} }));

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nAccount setup (default: updated Terms not yet in force): 21+ and Community Guidelines');
  delete process.env.ATM_ENFORCE_TERMS_REACCEPTANCE;
  const newbie = await makeUser('newbie@example.com');
  r = await request('GET', '/account/setup', { cookie: newbie.cookie });
  check('setup page shows 21+ / Guidelines checkbox', r.status === 200 && r.text.includes('id="acceptTerms"') && r.text.includes("I'm 21 or older") && r.text.includes('/community-guidelines'));
  check('setup page does NOT ask to agree to the unapproved Terms/Privacy', !/agree to the <a href="\/terms"/.test(r.text) && !r.text.includes('href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>.</span></label>'));
  r = await request('POST', '/api/account/username', { cookie: newbie.cookie, body: { username: 'newbie', display_name: 'Newbie' } });
  check('username without the 21+ confirmation → 400 terms_required', r.status === 400 && r.json.code === 'terms_required');
  r = await request('POST', '/api/account/username', { cookie: newbie.cookie, body: { username: 'newbie', display_name: 'Newbie', accept_terms: 'yes' } });
  check('confirmation must be boolean true', r.status === 400);
  r = await request('POST', '/api/account/username', { cookie: newbie.cookie, body: { username: 'newbie', display_name: 'Newbie', accept_terms: true } });
  check('username with the 21+ confirmation → 200', r.status === 200);
  await sleep(100);
  let consent = db.prepare("SELECT consent_type, consent_version, source_feature, email_address FROM consent_log WHERE email_address = 'newbie@example.com'").get();
  check('21+/Guidelines confirmation logged (not a Terms acceptance)', consent && consent.consent_type === 'account_age21_guidelines' && consent.source_feature === 'account_setup', JSON.stringify(consent));
  check('no Terms acceptance recorded', (await app.getUserTermsVersion(newbie.user.id)) === null);
  r = await request('GET', '/account/terms?next=/community', { cookie: newbie.cookie });
  check('/account/terms redirects while the updated Terms are not in force', r.status === 302 && r.headers.location === '/community', `${r.status} ${r.headers.location}`);
  r = await request('POST', '/api/account/accept-terms', { cookie: newbie.cookie, body: { accept_terms: true } });
  check('accept-terms → 409 terms_not_in_force', r.status === 409 && r.json.code === 'terms_not_in_force');

  console.log('\nAccount setup with ATM_ENFORCE_TERMS_REACCEPTANCE=1 (after legal approval): Terms + Privacy');
  process.env.ATM_ENFORCE_TERMS_REACCEPTANCE = '1';
  const newbie2 = await makeUser('newbie2@example.com');
  r = await request('GET', '/account/setup', { cookie: newbie2.cookie });
  check('setup page asks to agree to Terms, Guidelines and Privacy', r.status === 200 && /agree to the <a href="\/terms"/.test(r.text) && r.text.includes('/privacy'));
  r = await request('POST', '/api/account/username', { cookie: newbie2.cookie, body: { username: 'newbie2', display_name: 'Newbie Two', accept_terms: true } });
  check('username with accept_terms → 200', r.status === 200);
  await sleep(100);
  consent = db.prepare("SELECT consent_type, consent_version, source_feature FROM consent_log WHERE email_address = 'newbie2@example.com'").get();
  check('Terms acceptance logged at the current version', consent && consent.consent_type === 'account_terms_age21' && consent.consent_version === app.ACCOUNT_TERMS_VERSION && consent.source_feature === 'account_setup', JSON.stringify(consent));
  check('Terms acceptance stored', (await app.getUserTermsVersion(newbie2.user.id)) === app.ACCOUNT_TERMS_VERSION);
  delete process.env.ATM_ENFORCE_TERMS_REACCEPTANCE;

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nObjectionable-term filter');
  const alice = await makeUser('alice@example.com', { username: 'alice', display_name: 'Alice' });
  const bob = await makeUser('bob@example.com', { username: 'bob', display_name: 'Bob' });
  const carol = await makeUser('carol@example.com', { username: 'carol', display_name: 'Carol' });
  r = await request('POST', '/api/community/posts', { cookie: alice.cookie, body: { channel: 'general', body: 'you are a f.a.g.g.o.t' } });
  check('slur rejected (400), nothing stored', r.status === 400 && /isn't allowed/.test(r.json.error) && db.prepare('SELECT COUNT(*) AS n FROM community_posts').get().n === 0);
  check('ordinary poker talk passes the filter', ['Spiked a two-outer on the river', 'Chinese poker tonight?', 'I specked the flop', 'Scunthorpe home game'].every((t) => !app.containsBlockedCommunityTerm(t)));

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nReports');
  r = await request('POST', '/api/community/posts', { cookie: alice.cookie, body: { channel: 'general', body: 'Alice post one' } });
  const alicePost = r.json.post;
  r = await request('POST', '/api/community/posts', { cookie: carol.cookie, body: { channel: 'general', body: 'Carol post' } });
  const carolPost = r.json.post;
  r = await request('POST', `/api/community/posts/${carolPost.id}/replies`, { cookie: alice.cookie, body: { body: 'Alice reply to Carol' } });
  const aliceReply = r.json.reply;
  check('setup content created', alicePost && carolPost && aliceReply);

  r = await request('GET', '/community', { cookie: bob.cookie });
  check('feed shows ⋯ menu with Report/Block for others', r.text.includes(`data-report-url="/api/community/posts/${alicePost.id}/report"`) && r.text.includes('data-block-user="alice"'));
  check('feed renders the report dialog', r.text.includes('id="atmReportDlg"') && r.text.includes('Hate speech or slurs'));
  check('feed renders the in-page block confirmation dialog', r.text.includes('id="atmBlockDlg"') && r.text.includes('id="atmBlockConfirm"') && r.text.includes('id="atmBlockCancel"') && r.text.includes('aria-labelledby="atmBlockTitle"'));
  check('block no longer uses window.confirm/alert (iOS WebView can leave them unanswered)', !/window\.confirm\('Block @/.test(r.text) && !r.text.includes("window.alert(res.data.error || 'Could not block"));
  r = await request('GET', '/community', { cookie: alice.cookie });
  check('no Report/Block menu on your own post', !r.text.includes(`data-report-url="/api/community/posts/${alicePost.id}/report"`) && r.text.includes(`data-report-url="/api/community/posts/${carolPost.id}/report"`));
  r = await request('GET', '/community');
  check('signed-out feed still shows Report (sign-in on use), no composer', r.text.includes('data-report-url=') && !r.text.includes('<textarea'));
  r = await request('GET', `/community/post/${carolPost.id}`, { cookie: bob.cookie });
  check('post page: reply has Report menu', r.text.includes(`data-report-url="/api/community/replies/${aliceReply.id}/report"`));
  check('post page: native share button hidden on web', /<button type="button" class="cm-like cm-share" data-native-share data-app-only hidden data-share-url="\/community\/post\//.test(r.text));

  const rep = (cookie, kind, id, body) => request('POST', `/api/community/${kind}/${id}/report`, { cookie, body });
  r = await rep(null, 'posts', alicePost.id, { reason: 'spam' });
  check('signed-out report → 401 with login_url', r.status === 401 && r.json.code === 'auth_required');
  r = await rep(newbie.cookie, 'posts', alicePost.id, {});
  check('missing reason → 400', r.status === 400);
  r = await rep(bob.cookie, 'posts', alicePost.id, { reason: 'bogus' });
  check('invalid reason → 400', r.status === 400);
  r = await request('POST', `/api/community/posts/${alicePost.id}/report`, { cookie: bob.cookie, body: undefined, contentType: 'text/plain' });
  check('non-JSON report → 400', r.status === 400);
  r = await rep(bob.cookie, 'posts', alicePost.id, { reason: 'harassment', details: '<b>rude</b> to me' });
  check('report post → 200', r.status === 200 && r.json.already_reported === false && /24 hours/.test(r.json.message));
  const stored = db.prepare("SELECT * FROM content_reports WHERE target_id = ?").get(alicePost.id);
  check('report stored with target owner, tags stripped', stored && stored.target_user_id === alice.user.id && stored.reporter_user_id === bob.user.id && stored.details === 'rude to me' && stored.status === 'open', JSON.stringify(stored));
  r = await rep(bob.cookie, 'posts', alicePost.id, { reason: 'spam' });
  check('duplicate report → 200 already_reported', r.status === 200 && r.json.already_reported === true && db.prepare('SELECT COUNT(*) AS n FROM content_reports').get().n === 1);
  r = await rep(carol.cookie, 'posts', alicePost.id, { reason: 'hate' });
  check('second reporter → 200', r.status === 200 && r.json.already_reported === false);
  r = await rep(alice.cookie, 'posts', alicePost.id, { reason: 'spam' });
  check("can't report own post → 400", r.status === 400);
  r = await rep(bob.cookie, 'replies', aliceReply.id, { reason: 'spam' });
  check('report reply → 200', r.status === 200);
  r = await rep(bob.cookie, 'posts', crypto.randomUUID(), { reason: 'spam' });
  check('report missing post → 404', r.status === 404);
  r = await rep(bob.cookie, 'replies', 'not-a-uuid', { reason: 'spam' });
  check('report bad id → 404', r.status === 404);
  r = await rep(bob.cookie, 'posts', alicePost.id, { reason: 'other', details: 'x'.repeat(501) });
  check('details over 500 chars → 400', r.status === 400);

  // Poker Profile report (approved profile owned by alice).
  const profileId = crypto.randomUUID();
  db.prepare('INSERT INTO player_submissions (id, data) VALUES (?, ?)').run(profileId, JSON.stringify({ id: profileId, slug: 'alice-the-shark', name: 'Alice', nickname: 'The Shark', status: 'approved', bio: 'Synthetic test profile.', email: 'alice@example.com', edit_token: crypto.randomUUID() }));
  db.prepare('INSERT INTO user_profile_links (user_id, player_submission_id) VALUES (?, ?)').run(alice.user.id, profileId);
  r = await request('GET', '/players/alice-the-shark');
  check('player page: Report this profile + dialog + native share', r.status === 200 && r.text.includes('data-report-url="/api/community/profiles/alice-the-shark/report"') && r.text.includes('id="atmReportDlg"') && r.text.includes('data-native-share'), String(r.status));
  r = await rep(bob.cookie, 'profiles', 'alice-the-shark', { reason: 'personal_info' });
  check('report profile → 200', r.status === 200);
  r = await rep(alice.cookie, 'profiles', 'alice-the-shark', { reason: 'spam' });
  check("can't report own profile → 400", r.status === 400);
  r = await rep(bob.cookie, 'profiles', 'no-such-player', { reason: 'spam' });
  check('report unknown profile → 404', r.status === 404);

  // Admin review.
  r = await request('GET', '/api/admin/reports');
  check('admin reports API requires admin session', r.status === 401);
  r = await request('POST', '/api/admin/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  const adminCookie = ((r.headers['set-cookie'] || [])[0] || '').split(';')[0];
  r = await request('GET', '/admin', { cookie: adminCookie });
  check('/admin has Reports tab + panel', r.text.includes('data-panel="reportsPanel">Reports</button>') && r.text.includes('id="reportsPanel"'));
  r = await request('GET', '/api/admin/reports', { cookie: adminCookie });
  const items = (r.json && r.json.items) || [];
  const postItem = items.find((i) => i.target_type === 'community_post');
  check('queue groups reports per target', r.status === 200 && items.length === 3 && postItem && postItem.report_count === 2, JSON.stringify(items.map((i) => [i.target_type, i.report_count])));
  check('queue shows content preview + reasons, no emails or ids', postItem.target.body === 'Alice post one' && postItem.target.author_username === 'alice' && postItem.reports.some((x) => x.reason_label === 'Harassment or bullying') && !r.text.includes('@example.com') && !r.text.includes(bob.user.id));
  r = await request('POST', '/api/admin/reports/resolve', { cookie: adminCookie, body: { target_type: 'community_post', target_id: alicePost.id, action: 'remove' } });
  check('admin remove → post hidden + 2 reports closed', r.status === 200 && r.json.reports_closed === 2 && db.prepare('SELECT deleted_at FROM community_posts WHERE id = ?').get(alicePost.id).deleted_at);
  r = await request('GET', `/community/post/${alicePost.id}`);
  check('removed post → 404 page', r.status === 404);
  r = await request('POST', '/api/admin/reports/resolve', { cookie: adminCookie, body: { target_type: 'community_reply', target_id: aliceReply.id, action: 'dismiss' } });
  check('admin dismiss → reply stays visible', r.status === 200 && r.json.reports_closed === 1 && db.prepare('SELECT deleted_at FROM community_replies WHERE id = ?').get(aliceReply.id).deleted_at === null);
  r = await request('POST', '/api/admin/reports/resolve', { cookie: adminCookie, body: { target_type: 'community_post', target_id: alicePost.id, action: 'explode' } });
  check('invalid admin action → 400', r.status === 400);
  r = await request('GET', '/api/admin/reports', { cookie: adminCookie });
  check('queue now has only the profile report', r.json.items.length === 1 && r.json.items[0].target_type === 'player_profile');

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nBlocks');
  r = await request('POST', '/api/community/posts', { cookie: alice.cookie, body: { channel: 'general', body: 'Alice post two' } });
  const alicePost2 = r.json.post;
  const block = (cookie, u, verb = 'block') => request('POST', `/api/community/users/${u}/${verb}`, { cookie, body: {} });
  r = await block(null, 'alice');
  check('signed-out block → 401', r.status === 401);
  r = await block(bob.cookie, 'bob');
  check('self-block → 400', r.status === 400);
  r = await block(bob.cookie, 'nobody_here');
  check('unknown user → 404', r.status === 404);
  r = await block(bob.cookie, '@Alice');
  check('block @Alice → 200 (case/@ insensitive)', r.status === 200 && r.json.blocked === true && r.json.username === 'alice');
  r = await block(bob.cookie, 'alice');
  check('blocking twice is idempotent', r.status === 200 && db.prepare('SELECT COUNT(*) AS n FROM user_blocks').get().n === 1);
  r = await request('GET', '/api/community/posts', { cookie: bob.cookie });
  check("blocker's feed hides blocked author's posts", !r.json.posts.some((p) => p.author.username === 'alice') && r.json.posts.some((p) => p.author.username === 'carol'));
  r = await request('GET', '/api/community/posts', { cookie: carol.cookie });
  check("other users still see the author's posts", r.json.posts.some((p) => p.id === alicePost2.id));
  r = await request('GET', `/api/community/posts/${carolPost.id}`, { cookie: bob.cookie });
  check("blocker doesn't see blocked author's replies", r.json.replies.every((x) => x.author.username !== 'alice'));
  r = await request('GET', `/api/community/posts/${alicePost2.id}`, { cookie: bob.cookie });
  check("blocked author's post page → 404 for blocker", r.status === 404);
  r = await request('GET', '/api/community/blocks', { cookie: bob.cookie });
  check('GET blocks lists username only', r.status === 200 && r.json.blocked.length === 1 && r.json.blocked[0].username === 'alice' && !r.text.includes('@example.com'));
  r = await request('GET', '/account', { cookie: bob.cookie });
  check('My ATM lists blocked account with Unblock + delete link', r.text.includes('BLOCKED ACCOUNTS') && r.text.includes('data-unblock-user="alice"') && r.text.includes('href="/account/delete"'));
  r = await block(bob.cookie, 'alice', 'unblock');
  check('unblock → visible again', r.status === 200 && (await request('GET', '/api/community/posts', { cookie: bob.cookie })).json.posts.some((p) => p.id === alicePost2.id));
  await block(bob.cookie, 'alice');

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nAccount deletion');
  r = await request('GET', '/account/delete');
  check('signed-out /account/delete explains + sign-in link (public URL for stores)', r.status === 200 && r.text.includes('/login?next=/account/delete') && r.text.includes('hello@atmwithnopin.com'));
  r = await request('GET', '/account/delete', { cookie: alice.cookie });
  check('signed-in /account/delete shows confirmation form', r.text.includes('id="deleteForm"') && r.text.includes('PERMANENTLY DELETE MY ACCOUNT') && r.text.includes('@alice'));
  r = await request('GET', '/login?next=/account/delete');
  check('/login accepts next=/account/delete', r.status === 200 && r.text.includes('/account/delete'));
  r = await request('POST', '/api/account/delete', { body: { confirm: 'DELETE' } });
  check('signed-out delete → 401', r.status === 401);
  r = await request('POST', '/api/account/delete', { cookie: alice.cookie, body: { confirm: 'delete' } });
  check('wrong confirmation → 400, nothing deleted', r.status === 400 && app.getUserById && (await app.getUserById(alice.user.id)));
  await request('POST', `/api/community/posts/${carolPost.id}/like`, { cookie: alice.cookie, body: {} });
  await request('POST', `/api/community/posts/${alicePost2.id}/like`, { cookie: carol.cookie, body: {} });
  await rep(carol.cookie, 'posts', alicePost2.id, { reason: 'spam' });
  await rep(alice.cookie, 'posts', carolPost.id, { reason: 'spam' });
  r = await request('POST', '/api/account/delete', { cookie: alice.cookie, body: { confirm: 'DELETE' } });
  const setCookie = (r.headers['set-cookie'] || []).join(';');
  check('delete → 200 + clears session cookie', r.status === 200 && /atm_session=;/.test(setCookie) && /Max-Age=0/i.test(setCookie), setCookie);
  const uid = alice.user.id;
  const count = (sql, ...a) => db.prepare(sql).get(...a).n;
  check('user row deleted', count('SELECT COUNT(*) AS n FROM users WHERE id = ?', uid) === 0);
  check('posts + replies deleted', count('SELECT COUNT(*) AS n FROM community_posts WHERE user_id = ?', uid) === 0 && count('SELECT COUNT(*) AS n FROM community_replies WHERE user_id = ?', uid) === 0);
  check('likes by + on their posts deleted', count('SELECT COUNT(*) AS n FROM community_likes WHERE user_id = ?', uid) === 0 && count('SELECT COUNT(*) AS n FROM community_likes WHERE post_id = ?', alicePost2.id) === 0);
  check('sessions + codes deleted', count('SELECT COUNT(*) AS n FROM user_sessions WHERE user_id = ?', uid) === 0 && count('SELECT COUNT(*) AS n FROM email_verification_codes WHERE user_id = ?', uid) === 0);
  check('profile link + Poker Profile deleted', count('SELECT COUNT(*) AS n FROM user_profile_links WHERE user_id = ?', uid) === 0 && count('SELECT COUNT(*) AS n FROM player_submissions WHERE id = ?', profileId) === 0);
  check('blocks involving them deleted', count('SELECT COUNT(*) AS n FROM user_blocks WHERE blocker_user_id = ? OR blocked_user_id = ?', uid, uid) === 0);
  check('reports they filed deleted', count('SELECT COUNT(*) AS n FROM content_reports WHERE reporter_user_id = ?', uid) === 0);
  check('open reports about them closed as account_deleted', count("SELECT COUNT(*) AS n FROM content_reports WHERE target_user_id = ? AND status = 'open'", uid) === 0 && count("SELECT COUNT(*) AS n FROM content_reports WHERE target_user_id = ? AND resolution = 'account_deleted'", uid) >= 1);
  check('other users untouched', count('SELECT COUNT(*) AS n FROM users WHERE id IN (?, ?)', bob.user.id, carol.user.id) === 2 && count('SELECT COUNT(*) AS n FROM community_posts WHERE id = ?', carolPost.id) === 1);
  r = await request('GET', '/api/auth/me', { cookie: alice.cookie });
  check('old cookie no longer authenticates', r.json && r.json.authenticated === false);
  r = await request('GET', '/players/alice-the-shark');
  check('deleted Poker Profile no longer public', r.status === 404 || !r.text.includes('Synthetic test profile.'), String(r.status));
  check('consent_log kept (legal record)', count('SELECT COUNT(*) AS n FROM consent_log') >= 1);

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nAI disclosure + legal pages');
  const creator = await makeUser('creator@example.com', { username: 'creator', display_name: 'Creator' });
  r = await request('GET', '/ai-profile-generator', { cookie: creator.cookie });
  check('AI-first consent names OpenAI + what is sent', r.status === 200 && r.text.includes('are sent to OpenAI, a third-party AI service') && r.text.includes('My email is not shared') && r.text.includes('/privacy#ai'));
  r = await request('POST', '/api/account/generate-poker-profile', { cookie: creator.cookie, body: { game_type: 'cash', playing_style: 'tight' } });
  check('AI generation without consent still rejected (400)', r.status === 400);
  r = await request('GET', '/rail');
  check('Rail AI rewrite asks for explicit OpenAI consent', r.text.includes('id="railAIConsent"') && r.text.includes('the story I typed is sent to <strong>OpenAI</strong>'));
  r = await request('GET', '/privacy');
  check('privacy: apps, OpenAI section, no tracking in apps, deletion URL', r.text.includes('id="ai"') && r.text.includes('OpenAI') && r.text.includes('The apps do not run these analytics') && r.text.includes('/account/delete') && r.text.includes('21'));
  r = await request('GET', '/terms');
  check('terms: 21+ for accounts, zero tolerance, report/block, deletion', r.text.includes('21 years of age to create an ATM account') && r.text.includes('zero tolerance') && r.text.includes('/account/delete'));
  r = await request('GET', '/community-guidelines');
  check('guidelines: zero tolerance, 24h review, blocking', r.text.includes('Zero tolerance') && r.text.includes('within 24 hours') && r.text.includes('block any account'));
  r = await request('GET', '/community', { cookie: bob.cookie });
  check('composer notes guideline agreement', r.text.includes('By posting you agree to the <a href="/community-guidelines">Community Guidelines</a>'));

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nSupport page + canonical host (www; the bare domain has no HTTPS)');
  r = await request('GET', '/support');
  check('/support 200 with contact email, deletion, privacy, terms, guidelines', r.status === 200 && r.text.includes('mailto:hello@atmwithnopin.com') && r.text.includes('/account/delete') && r.text.includes('href="/privacy"') && r.text.includes('href="/terms"') && r.text.includes('/community-guidelines'));
  r = await request('GET', '/support', { ua: APP_UA });
  check('/support works in-app', r.status === 200 && r.text.includes('Delete my account'));
  const barePages = ['/', '/blog', '/stories/poker-wildlife', '/community', '/community-wall', '/privacy', '/terms', '/support', '/shop.html', '/account/delete'];
  for (const pth of barePages) {
    r = await request('GET', pth);
    check(`${pth}: no https://atmwithnopin.com links`, !/https?:\/\/atmwithnopin\.com/.test(r.text), (r.text.match(/https?:\/\/atmwithnopin\.com[^"'\s<]*/) || [])[0]);
  }
  r = await request('GET', '/stories/poker-wildlife');
  check('wildlife canonical uses https://www.atmwithnopin.com', r.text.includes('<link rel="canonical" href="https://www.atmwithnopin.com/stories/poker-wildlife"'));
  const pub = db.prepare("SELECT data FROM player_submissions").all().map((x) => JSON.parse(x.data)).find((d) => d.status === 'approved' && d.slug);
  if (pub) {
    r = await request('GET', `/players/${pub.slug}`);
    check('player page share URL uses www', r.status === 200 && r.text.includes(`https://www.atmwithnopin.com/players/${pub.slug}`) && !/https:\/\/atmwithnopin\.com\/players/.test(r.text));
  }
  const shell = require('fs').readFileSync(require('path').join(__dirname, '..', 'app-shell.js'), 'utf8');
  check('app-shell.js rewrites bare-domain links to www in-app', shell.includes("u.hostname === 'atmwithnopin.com'") && shell.includes("'https://www.atmwithnopin.com' + u.pathname"));

  db.close();
  app.server.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error('Smoke test crashed:', err);
  process.exit(1);
});
