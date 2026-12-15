#!/usr/bin/env node
/*
 * Release-readiness smoke test (mobile app store blockers).
 *
 * Self-contained: loads server.js as a module against a throwaway database
 * (SQLite by default, a fresh local Postgres DB when SMOKE_PG_URL is set),
 * listens on an ephemeral port and drives it over HTTP with synthetic users.
 * Global fetch is stubbed (OpenAI, Cloudinary, Resend), so nothing leaves the
 * machine. Never touches data/blog-posts.sqlite, production or Firebase.
 *
 * Covers: updated-terms gate for existing users, explicit OpenAI consent,
 * in-app AI output reports, complete account deletion (legacy same-email
 * profiles), the durable media deletion queue, the profile save/delete race,
 * and restricted app-review accounts + passes (content hidden from others).
 *
 * Usage:  node scripts/smoke-release-readiness.js
 * Exit code 0 = all checks passed, 1 = at least one failure.
 */

const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');

const DB_FILE = path.join(os.tmpdir(), `release-readiness-smoke-${Date.now()}.sqlite`);
const ADMIN_EMAIL = 'smoke-admin@example.com';
const ADMIN_PASSWORD = 'smoke-admin-pass-123';

process.env.SQLITE_DB_FILE = DB_FILE;
process.env.ADMIN_EMAIL = ADMIN_EMAIL;
// Postgres runs set DATABASE_URL, i.e. production mode, where only the SHA-256 hash is accepted.
process.env.ADMIN_PASSWORD_HASH = require('crypto').createHash('sha256').update(ADMIN_PASSWORD).digest('hex');
delete process.env.ADMIN_PASSWORD;
const testDb = require('./lib/test-db');
testDb.configure('release-readiness');
delete process.env.RAILWAY_ENVIRONMENT;
delete process.env.RAILWAY_PROJECT_ID;
delete process.env.RAILWAY_SERVICE_ID;
delete process.env.NODE_ENV;
delete process.env.RESEND_API_KEY;
delete process.env.CLOUDINARY_API_KEY;
delete process.env.CLOUDINARY_API_SECRET;
process.env.OPENAI_API_KEY = 'sk-test-not-real';
process.env.CLOUDINARY_CLOUD_NAME = 'smokecloud';

const calls = { openai: 0, cloudinary: [], resend: 0, other: 0 };
let cloudinaryResult = 'ok';
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('https://api.openai.com/')) {
    calls.openai++;
    const content = JSON.stringify({ text: 'A bio.', tagline: 'Tag', style: 'Tight', strengths: ['a'], weaknesses: ['b'], suggested_nickname: null, suggested_badges: [], signature_tell: 't', threat_level: '5/10', table_quote: '"q"', hall_of_fame_potential: 'maybe' });
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) };
  }
  if (u.startsWith('https://api.cloudinary.com/')) {
    calls.cloudinary.push({ url: u, body: String(opts.body || '') });
    return { ok: true, status: 200, json: async () => ({ result: cloudinaryResult }) };
  }
  if (u.includes('resend.com')) { calls.resend++; return { ok: true, status: 200, json: async () => ({ id: 'x' }) }; }
  calls.other++;
  return { ok: false, status: 404, json: async () => ({}) };
};

const app = require(path.join(__dirname, '..', 'server.js'));

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

let BASE = '';
function request(method, urlPath, { cookie, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const headers = {};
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

async function makeUser(email, { username = null, display_name = '', terms = true } = {}) {
  const user = await app.createUser({ email, username, display_name, status: 'active', email_verified_at: new Date().toISOString() });
  if (username && terms) await app.recordUserTermsAcceptance(user.id);
  const token = app.createSessionToken();
  await app.createUserSession({ userId: user.id, tokenHash: app.hashAuthToken(token) });
  return { user, cookie: `${app.USER_SESSION_COOKIE}=${token}` };
}

function profile(overrides = {}) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  return {
    id, name: 'Test Player', nickname: 'Testy', email: 'nobody@example.com', slug: `p-${id.slice(0, 8)}`,
    status: 'approved', edit_token: crypto.randomBytes(24).toString('hex'), created_at: now, updated_at: now,
    approved_at: now, ...overrides,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cookieFrom = (r) => ((r.headers['set-cookie'] || [])[0] || '').split(';')[0];

async function main() {
  console.log(`Release readiness smoke — ${testDb.isPostgresMode() ? 'Postgres' : 'SQLite ' + DB_FILE}`);
  await app.initializeDatabase();
  await app.seedCommunityChannels();
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  BASE = `http://127.0.0.1:${app.server.address().port}`;
  const db = testDb.openTestDb(DB_FILE);
  const count = (sql, ...p) => Number(db.prepare(sql).get(...p).n);
  let r;

  r = await request('POST', '/api/admin/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  const admin = cookieFrom(r);
  check('admin login', r.status === 200 && /^admin_session=/.test(admin));

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nUpdated Terms: NOT enforced on existing users by default (pending legal review)');
  const alice = await makeUser('alice@example.com', { username: 'alice', display_name: 'Alice' });
  const old = await makeUser('olduser@example.com', { username: 'olduser', display_name: 'Old', terms: false });
  delete process.env.ATM_ENFORCE_TERMS_REACCEPTANCE;
  check('enforcement is off by default', app.termsReacceptanceEnforced() === false);
  r = await request('POST', '/api/community/posts', { cookie: old.cookie, body: { channel: 'general', body: 'pre-update user posts while enforcement is off' } });
  const oldFreePost = r.json && r.json.post;
  check('enforcement off: pre-update user can post', r.status === 201 || r.status === 200, `${r.status} ${JSON.stringify(r.json)}`);
  r = await request('POST', `/api/community/posts/${oldFreePost && oldFreePost.id}/like`, { cookie: old.cookie, body: {} });
  check('enforcement off: pre-update user can like', r.status === 200, String(r.status));
  r = await request('GET', '/community', { cookie: old.cookie });
  check('enforcement off: composer shown, no terms invite', r.text.includes('<textarea') && !r.text.includes('/account/terms'));
  r = await request('GET', '/account', { cookie: old.cookie });
  check('enforcement off: no "Updated Terms" prompt in My ATM', r.status === 200 && !r.text.includes('Updated Terms:'));
  r = await request('GET', '/ai-profile-generator', { cookie: old.cookie });
  check('enforcement off: AI profile generator not redirected to terms', !(r.status === 302 && /\/account\/terms/.test(r.headers.location || '')), `${r.status} ${r.headers.location}`);
  check('enforcement off: no acceptance row was created', (await app.getUserTermsVersion(old.user.id)) === null);

  console.log('\nUpdated Terms gate (existing users) with ATM_ENFORCE_TERMS_REACCEPTANCE=1');
  process.env.ATM_ENFORCE_TERMS_REACCEPTANCE = '1';
  check('enforcement switch is read per request', app.termsReacceptanceEnforced() === true);
  r = await request('POST', '/api/community/posts', { cookie: old.cookie, body: { channel: 'general', body: 'hello' } });
  check('pre-update user: post → 403 terms_required', r.status === 403 && r.json.code === 'terms_required' && /\/account\/terms/.test(r.json.setup_url || ''), `${r.status} ${JSON.stringify(r.json)}`);
  r = await request('POST', '/api/community/posts', { cookie: alice.cookie, body: { channel: 'general', body: 'Alice first' } });
  const alicePost = r.json && r.json.post;
  check('current-terms user can post', r.status === 201 || r.status === 200, String(r.status));
  r = await request('POST', `/api/community/posts/${alicePost.id}/replies`, { cookie: old.cookie, body: { body: 'reply' } });
  check('pre-update user: reply → 403 terms_required', r.status === 403 && r.json.code === 'terms_required');
  r = await request('POST', `/api/community/posts/${alicePost.id}/like`, { cookie: old.cookie, body: {} });
  check('pre-update user: like → 403 terms_required', r.status === 403 && r.json.code === 'terms_required');
  r = await request('POST', `/api/community/posts/${alicePost.id}/report`, { cookie: old.cookie, body: { reason: 'spam' } });
  check('pre-update user can still report (safety)', r.status === 200 || r.status === 201, String(r.status));
  r = await request('GET', '/community', { cookie: old.cookie });
  check('feed shows updated-terms invite, no composer', r.text.includes('/account/terms') && !r.text.includes('<textarea'));
  r = await request('GET', '/ai-profile-generator', { cookie: old.cookie });
  check('AI profile generator redirects to terms', r.status === 302 && /\/account\/terms/.test(r.headers.location || ''), `${r.status} ${r.headers.location}`);
  r = await request('GET', '/account/terms?next=/community', { cookie: old.cookie });
  check('/account/terms page renders 21+ checkbox', r.status === 200 && r.text.includes("21 or older") && r.text.includes('/terms'));
  r = await request('GET', '/account/terms');
  check('/account/terms signed out → login', r.status === 302 && /\/login/.test(r.headers.location || ''));
  r = await request('POST', '/api/account/accept-terms', { cookie: old.cookie, body: {} });
  check('accept-terms without checkbox → 400', r.status === 400);
  r = await request('POST', '/api/account/accept-terms', { cookie: old.cookie, body: { accept_terms: true } });
  check('accept-terms → 200', r.status === 200);
  check('acceptance stored at current version', (await app.getUserTermsVersion(old.user.id)) === app.ACCOUNT_TERMS_VERSION);
  r = await request('POST', '/api/community/posts', { cookie: old.cookie, body: { channel: 'general', body: 'now allowed' } });
  check('after accepting: post allowed', r.status === 201 || r.status === 200, String(r.status));
  await sleep(100);
  check('terms update logged in consent_log', count("SELECT COUNT(*) AS n FROM consent_log WHERE consent_type = 'account_terms_age21' AND source_feature = 'terms_update'") === 1);
  delete process.env.ATM_ENFORCE_TERMS_REACCEPTANCE;

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nExplicit OpenAI consent');
  r = await request('POST', '/api/rail/ai-rewrite', { body: { content: 'I flopped a set', tone: 'punchy' } });
  check('Rail rewrite without consent → 400 ai_consent_required', r.status === 400 && r.json.code === 'ai_consent_required');
  const openaiBefore = calls.openai;
  r = await request('POST', '/api/rail/ai-rewrite', { body: { content: 'I flopped a set', tone: 'punchy', ai_consent: 'yes' } });
  check('consent must be boolean true', r.status === 400 && calls.openai === openaiBefore);
  r = await request('POST', '/api/rail/ai-rewrite', { body: { content: 'I flopped a set', tone: 'punchy', ai_consent: true } });
  check('Rail rewrite with consent → 200 (stubbed OpenAI)', r.status === 200 && calls.openai === openaiBefore + 1);

  const legacy = profile({ email: 'legacy-ai@example.com', status: 'pending', city: 'Boston', favorite_casino: 'Somewhere', favorite_game: 'NLH', playing_style: 'tight', funniest_habit: 'x', funny_story: 'y', bad_beat_story: 'z', permission_granted: true });
  await app.insertPlayerSubmissionRow(legacy);
  r = await request('POST', `/api/profile/${legacy.edit_token}/ai-personality`, { body: {} });
  check('setup AI personality without consent → 400', r.status === 400 && r.json.code === 'ai_consent_required', `${r.status} ${r.text.slice(0, 120)}`);
  r = await request('POST', '/api/admin/generate-player-profile', { cookie: admin, body: { submissionId: legacy.id } });
  check('admin AI generation refused without player consent (409)', r.status === 409, String(r.status));
  r = await request('POST', `/api/profile/${legacy.edit_token}/ai-personality`, { body: { ai_consent: true } });
  check('setup AI personality with consent → 200', r.status === 200, `${r.status} ${r.text.slice(0, 160)}`);
  const legacyAfter = (await app.loadSubmissions()).find((s) => s.id === legacy.id);
  check('ai_consent_at stamped on profile', legacyAfter && !!legacyAfter.ai_consent_at);
  r = await request('POST', `/api/profile/${legacy.edit_token}/ai-chronicle`, { body: { story: 'Long story about a river card that changed everything for me.' } });
  check('AI chronicle without consent → 400', r.status === 400 && /OpenAI/.test(r.json.error || ''), `${r.status} ${r.text.slice(0, 160)}`);
  r = await request('GET', `/profile/setup/${legacy.edit_token}`);
  check('setup page has AI consent checkboxes + report button', r.text.includes('id="aiGenConsent"') && r.text.includes('id="chronicleConsent"') && r.text.includes('data-ai-report'));
  r = await request('POST', '/api/account/wildlife-alter-ego', { cookie: alice.cookie, body: { mode: 'surprise' } });
  check('Wildlife alter-ego without consent rejected', r.status === 400 || r.status === 404 || r.status === 409, String(r.status));

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nIn-app AI output reports');
  r = await request('POST', '/api/ai/report', { body: { feature: 'nope', content: 'x' } });
  check('unknown feature → 400', r.status === 400);
  r = await request('POST', '/api/ai/report', { body: { feature: 'rail_rewrite', content: '' } });
  check('empty content → 400', r.status === 400);
  r = await request('POST', '/api/ai/report', { body: { feature: 'ai_profile_draft', content: 'Generated bio that is offensive', details: 'rude' } });
  check('anonymous AI report accepted', r.status === 200 && /24 hours/.test(r.json.message || ''));
  r = await request('POST', '/api/ai/report', { cookie: alice.cookie, body: { feature: 'rail_rewrite', content: 'Another output' } });
  check('signed-in AI report accepted', r.status === 200);
  r = await request('GET', '/api/admin/reports', { cookie: admin });
  const aiItems = (r.json.items || []).filter((i) => i.target_type === 'ai_output');
  check('admin sees AI reports', aiItems.length === 2, JSON.stringify(aiItems.map((i) => i.target_type)));
  check('AI report preview has feature + excerpt, no reporter email', aiItems.some((i) => i.target && /offensive/.test(i.target.body || '')) && !JSON.stringify(aiItems).includes('alice@example.com'));
  r = await request('POST', '/api/admin/reports/resolve', { cookie: admin, body: { target_type: 'ai_output', target_id: aiItems[0].target_id, action: 'dismiss' } });
  check('admin marks AI report reviewed', r.status === 200, `${r.status} ${r.text.slice(0, 120)}`);
  r = await request('GET', '/rail');
  check('Rail composer has AI report button', r.text.includes('id="railAIReport"'));

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nComplete account deletion + media queue');
  const uploadName = `smoke-release-${Date.now()}.jpg`;
  const uploadPath = path.join(__dirname, '..', 'uploads', uploadName);
  const sharedName = `smoke-shared-${Date.now()}.jpg`;
  const sharedPath = path.join(__dirname, '..', 'uploads', sharedName);
  fs.mkdirSync(path.dirname(uploadPath), { recursive: true });
  fs.writeFileSync(uploadPath, 'x');
  fs.writeFileSync(sharedPath, 'x');
  try {
    const dan = await makeUser('Dan@Example.com', { username: 'dan', display_name: 'Dan' });
    const other = await makeUser('dan-other@example.com', { username: 'danother', display_name: 'Other' });
    const linked = profile({ email: 'dan@example.com', photo_url: 'https://res.cloudinary.com/smokecloud/image/upload/v1/atm/dan-linked.jpg', slug: 'dan-linked' });
    const oldA = profile({ email: 'DAN@example.com', photo_url: `/uploads/${uploadName}`, slug: 'dan-old-a', status: 'pending' });
    const oldB = profile({ email: 'dan@example.com', photo_url: `/uploads/${sharedName}`, gallery: [{ url: 'https://res.cloudinary.com/othercloud/image/upload/v1/x.jpg' }], slug: 'dan-old-b' });
    const claimedByOther = profile({ email: 'dan@example.com', slug: 'claimed-by-other' });
    const stranger = profile({ email: 'stranger@example.com', photo_url: `/uploads/${sharedName}`, slug: 'stranger' });
    for (const p of [linked, oldA, oldB, claimedByOther, stranger]) await app.insertPlayerSubmissionRow(p);
    await app.createUserProfileLink(dan.user.id, linked.id);
    await app.createUserProfileLink(other.user.id, claimedByOther.id);
    const owned = await app.profilesOwnedForDeletion(await app.getUserById(dan.user.id));
    check('owned profiles = linked + unclaimed same-email (case-insensitive)', owned.length === 3 && [linked.id, oldA.id, oldB.id].every((id) => owned.includes(id)), JSON.stringify(owned));
    check('profile claimed by another account is not owned', !owned.includes(claimedByOther.id));
    await request('POST', '/api/community/posts', { cookie: dan.cookie, body: { channel: 'general', body: 'Dan post' } });
    r = await request('GET', '/account/delete', { cookie: dan.cookie });
    check('delete page explains older profiles + photo removal', r.text.includes('older Poker Profiles submitted with your verified email') && r.text.includes('removed from our image storage within 30 days'));
    r = await request('POST', '/api/account/delete', { cookie: dan.cookie, body: { confirm: 'DELETE' } });
    check('account deletion → 200', r.status === 200, `${r.status} ${r.text.slice(0, 120)}`);
    const remaining = new Set((await app.loadSubmissions()).map((s) => s.id));
    check('linked + older same-email profiles deleted', ![linked.id, oldA.id, oldB.id].some((id) => remaining.has(id)));
    check('other account\'s profile and stranger kept', remaining.has(claimedByOther.id) && remaining.has(stranger.id));
    check('tombstones written', count('SELECT COUNT(*) AS n FROM player_submission_tombstones') === 3);
    check('user + posts gone', count("SELECT COUNT(*) AS n FROM users WHERE email_normalized = 'dan@example.com'") === 0 && count("SELECT COUNT(*) AS n FROM community_posts WHERE body = 'Dan post'") === 0);
    await sleep(200);
    await app.processMediaDeletionQueue({ now: Date.now() + 1000 });
    const q = await app.listMediaDeletionQueue();
    const byUrl = Object.fromEntries(q.items.map((i) => [i.url, i]));
    check('local photo deleted from disk', !fs.existsSync(uploadPath));
    check('shared photo kept (still used by another profile)', fs.existsSync(sharedPath) && byUrl[`/uploads/${sharedName}`] && byUrl[`/uploads/${sharedName}`].status === 'in_use', JSON.stringify(byUrl[`/uploads/${sharedName}`]));
    const cl = byUrl[linked.photo_url];
    check('Cloudinary photo pending without API keys (no call made)', cl && cl.status === 'pending' && /CLOUDINARY_API_KEY/.test(cl.last_error || '') && calls.cloudinary.length === 0, JSON.stringify(cl));
    check('foreign-cloud URL never queued for our account', !q.items.some((i) => i.url.includes('othercloud')) || q.items.filter((i) => i.url.includes('othercloud')).every((i) => i.status !== 'pending'));
    process.env.CLOUDINARY_API_KEY = 'k-test';
    process.env.CLOUDINARY_API_SECRET = 's-test';
    r = await request('POST', `/api/admin/media-deletions/${encodeURIComponent(cl.id)}/retry`, { cookie: admin, body: {} });
    check('admin retry → 200', r.status === 200, `${r.status} ${r.text.slice(0, 100)}`);
    check('signed Cloudinary destroy sent (public_id, signature, no secret)', calls.cloudinary.length === 1 && calls.cloudinary[0].body.includes('public_id=atm%2Fdan-linked') && /signature=[0-9a-f]{40}/.test(calls.cloudinary[0].body) && !calls.cloudinary[0].body.includes('s-test'), JSON.stringify(calls.cloudinary));
    r = await request('GET', '/api/admin/media-deletions', { cookie: admin });
    check('admin queue list: Cloudinary item done', r.status === 200 && !r.json.items.some((i) => i.url === linked.photo_url) && r.json.counts.done >= 2, JSON.stringify(r.json.counts));
    r = await request('POST', '/api/admin/media-deletions/nope/explode', { cookie: admin, body: {} });
    check('invalid queue action → 404', r.status === 404);
    r = await request('GET', '/api/admin/media-deletions');
    check('queue API requires admin', r.status === 401);
    // Failure path: backoff + retry state.
    await db.prepare("INSERT INTO media_deletion_queue (id, url, storage, reason, status, attempts, next_attempt_at, created_at, updated_at) VALUES ('mq-fail', 'https://res.cloudinary.com/smokecloud/image/upload/v1/bad.jpg', 'cloudinary', 'test', 'pending', 0, '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z')").run();
    cloudinaryResult = 'error';
    await app.processMediaDeletionQueue();
    const failed = db.prepare("SELECT status, attempts, next_attempt_at FROM media_deletion_queue WHERE id = 'mq-fail'").get();
    check('failed destroy stays pending with backoff', failed.status === 'pending' && Number(failed.attempts) === 1 && new Date(failed.next_attempt_at).getTime() > Date.now(), JSON.stringify(failed));
    r = await request('POST', '/api/admin/media-deletions/mq-fail/mark_removed', { cookie: admin, body: {} });
    check('admin mark removed → done', r.status === 200 && db.prepare("SELECT status FROM media_deletion_queue WHERE id = 'mq-fail'").get().status === 'done');
    cloudinaryResult = 'ok';
    r = await request('GET', '/admin', { cookie: admin });
    check('admin page has photo cleanup + review access blocks', r.text.includes('id="mqList"') && r.text.includes('id="reviewAccess"'));
    // Regression (production 2026-12-15): the review-access block was rendered after
    // the ATM Accounts panel's closing </div>, so it showed under every tab but only
    // loaded when ATM Accounts was opened ("Loading…" forever on Reports).
    const panelOf = (html, id) => {
      const at = html.indexOf(`id="${id}"`);
      if (at < 0) return 'missing';
      const re = /<div\b[^>]*>|<\/div>/g;
      const stack = [];
      let m;
      while ((m = re.exec(html)) && m.index < at) {
        if (m[0] === '</div>') stack.pop();
        else { const pm = m[0].match(/id="([A-Za-z]+Panel)"/); stack.push(pm ? pm[1] : null); }
      }
      const owner = stack.filter(Boolean).pop();
      return owner || 'none';
    };
    check('review access sits inside the ATM Accounts panel (loads when that tab opens)', panelOf(r.text, 'reviewAccess') === 'accountsPanel', panelOf(r.text, 'reviewAccess'));
    check('review access list inside the ATM Accounts panel', panelOf(r.text, 'raList') === 'accountsPanel', panelOf(r.text, 'raList'));
    check('reports list + photo cleanup inside the Reports panel', panelOf(r.text, 'rpList') === 'reportsPanel' && panelOf(r.text, 'mqList') === 'reportsPanel', `${panelOf(r.text, 'rpList')} ${panelOf(r.text, 'mqList')}`);
    check('accounts list inside the ATM Accounts panel', panelOf(r.text, 'aaList') === 'accountsPanel');
    check('moderation banner is outside the panels (always visible)', panelOf(r.text, 'modSummary') === 'none');
    check('opening ATM Accounts loads review access', /window\.aaShowAccounts = function \(\) \{[^}]*window\.raLoad\(\)/.test(r.text));
  } finally {
    for (const f of [uploadPath, sharedPath]) { try { fs.unlinkSync(f); } catch {} }
    delete process.env.CLOUDINARY_API_KEY;
    delete process.env.CLOUDINARY_API_SECRET;
  }

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nProfile save/delete race');
  const erin = await makeUser('erin@example.com', { username: 'erin', display_name: 'Erin' });
  const erinProfile = profile({ email: 'erin@example.com', slug: 'erin' });
  await app.insertPlayerSubmissionRow(erinProfile);
  await app.createUserProfileLink(erin.user.id, erinProfile.id);
  const stale = await app.loadSubmissions(); // an admin edit started before deletion
  await app.deleteUserAccount(erin.user.id);
  const fresh = profile({ email: 'new@example.com', slug: 'brand-new' });
  await app.insertPlayerSubmissionRow(fresh); // a signup that lands mid-edit
  await app.saveSubmissions(stale.map((s) => ({ ...s, updated_at: new Date().toISOString() })));
  let ids = new Set((await app.loadSubmissions()).map((s) => s.id));
  check('stale save does not resurrect a deleted profile', !ids.has(erinProfile.id));
  check('stale save does not drop a concurrently inserted profile', ids.has(fresh.id));
  const results = await Promise.allSettled([
    app.saveSubmissions(stale),
    app.insertPlayerSubmissionRow(profile({ email: 'c1@example.com', slug: 'c1' })),
    app.saveSubmissions(stale),
  ]);
  ids = new Set((await app.loadSubmissions()).map((s) => s.slug));
  check('concurrent saves + insert all succeed, nothing lost', results.every((x) => x.status === 'fulfilled') && ids.has('c1') && ids.has('brand-new') && !ids.has('erin'));

  console.log('\nConcurrent profile saves: no lost updates, no delete-all');
  const px = profile({ email: 'px@example.com', slug: 'px' });
  const py = profile({ email: 'py@example.com', slug: 'py' });
  await app.insertPlayerSubmissionRow(px);
  await app.insertPlayerSubmissionRow(py);
  const rowOf = async (id) => (await app.loadSubmissions()).find((s) => s.id === id);
  const editIn = (list, id, patch) => list.map((s) => (s.id === id ? { ...s, ...patch } : s));
  const total = async () => (await app.loadSubmissions()).length;
  // Two requests load, then edit DIFFERENT rows.
  let A = await app.loadSubmissions(); let B = await app.loadSubmissions();
  await app.saveSubmissions(editIn(A, px.id, { city: 'Ledyard' }));
  await app.saveSubmissions(editIn(B, py.id, { city: 'Mashantucket' }));
  check('different rows: both edits kept', (await rowOf(px.id)).city === 'Ledyard' && (await rowOf(py.id)).city === 'Mashantucket');
  // Two requests edit DIFFERENT fields of the SAME row.
  A = await app.loadSubmissions(); B = await app.loadSubmissions();
  await app.saveSubmissions(editIn(A, px.id, { favorite_casino: 'Foxwoods' }));
  await app.saveSubmissions(editIn(B, px.id, { nickname: 'River Rat' }));
  let x = await rowOf(px.id);
  check('same row, different fields: both edits kept (three-way merge)', x.favorite_casino === 'Foxwoods' && x.nickname === 'River Rat' && x.city === 'Ledyard', JSON.stringify({ c: x.favorite_casino, n: x.nickname, city: x.city }));
  // A stale, unchanged copy never overwrites a newer edit.
  A = await app.loadSubmissions();
  B = await app.loadSubmissions();
  await app.saveSubmissions(editIn(B, px.id, { tagline: 'newer edit' }));
  await app.saveSubmissions(A);
  check('stale unchanged save does not revert a newer edit', (await rowOf(px.id)).tagline === 'newer edit');
  // The same thing in parallel.
  A = await app.loadSubmissions(); B = await app.loadSubmissions();
  const par = await Promise.allSettled([
    app.saveSubmissions(editIn(A, px.id, { bio: 'parallel A' })),
    app.saveSubmissions(editIn(B, py.id, { bio: 'parallel B' })),
    app.insertPlayerSubmissionRow(profile({ email: 'pz@example.com', slug: 'pz' })),
  ]);
  ids = new Set((await app.loadSubmissions()).map((s) => s.slug));
  check('parallel saves of different rows + insert: all kept', par.every((p) => p.status === 'fulfilled') && (await rowOf(px.id)).bio === 'parallel A' && (await rowOf(py.id)).bio === 'parallel B' && ids.has('pz'));
  // No delete-all fallback.
  let n0 = await total();
  await app.saveSubmissions([]);
  check('saving an empty list deletes nothing', (await total()) === n0, `${n0} -> ${await total()}`);
  await app.saveSubmissions([profile({ email: 'seedish@example.com', slug: 'seedish' })]);
  check('saving only new (untagged) rows deletes nothing', (await total()) === n0 + 1);
  // Admin delete removes exactly one row, even with a concurrent insert.
  n0 = await total();
  const [delRes] = await Promise.all([
    request('DELETE', `/api/admin/submissions/${py.id}`, { cookie: admin }),
    app.insertPlayerSubmissionRow(profile({ email: 'during-delete@example.com', slug: 'during-delete' })),
  ]);
  ids = new Set((await app.loadSubmissions()).map((s) => s.slug));
  check('admin delete removes only that profile; concurrent insert kept', delRes.status === 200 && !ids.has('py') && ids.has('during-delete') && ids.has('px') && (await total()) === n0, `${delRes.status} ${n0} -> ${await total()}`);
  // An edit that loaded before the delete does not bring the profile back.
  await app.saveSubmissions(editIn(B, py.id, { bio: 'edited after delete' }));
  check('stale edit does not resurrect an admin-deleted profile', !(await rowOf(py.id)));

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nApp-review accounts + passes');
  r = await request('POST', '/api/admin/review-accounts', { body: { email: 'reviewer@example.com' } });
  check('review admin API requires admin', r.status === 401);
  r = await request('POST', '/api/admin/review-accounts', { cookie: admin, body: { email: 'alice@example.com' } });
  check('cannot turn an established account into a review account (409)', r.status === 409);
  r = await request('POST', '/api/admin/review-accounts', { cookie: admin, body: { email: 'Reviewer@Example.com', label: 'Apple 1.0' } });
  check('create review account', r.status === 200 && r.json.account.email === 'reviewer@example.com');
  r = await request('POST', '/api/admin/review-accounts/passes', { cookie: admin, body: { email: 'reviewer@example.com', days: 31 } });
  check('pass longer than 30 days rejected', r.status === 400);
  r = await request('POST', '/api/admin/review-accounts/passes', { cookie: admin, body: { email: 'nobody-review@example.com', days: 7 } });
  check('pass for non-review email rejected', r.status === 404);
  r = await request('POST', '/api/admin/review-accounts/passes', { cookie: admin, body: { email: 'reviewer@example.com', days: 14 } });
  const reviewPass = r.json && r.json.pass;
  check('issue pass: 16 digits, returned once', r.status === 200 && /^[0-9]{16}$/.test(reviewPass || ''));
  check('only the hash is stored', count('SELECT COUNT(*) AS n FROM review_passes WHERE pass_hash = ?', reviewPass) === 0 && count('SELECT COUNT(*) AS n FROM review_passes') === 1);
  r = await request('GET', '/api/admin/review-accounts', { cookie: admin });
  check('list shows pass metadata, never the pass or hash', r.status === 200 && r.json.items[0].passes.length === 1 && !r.text.includes(reviewPass) && !r.text.includes('pass_hash'));

  app.resetAuthRateLimits();
  const resendBefore = calls.resend;
  r = await request('POST', '/api/auth/request-code', { body: { email: 'reviewer@example.com' } });
  check('request-code for review account: generic 200, no email, no code row', r.status === 200 && calls.resend === resendBefore && count("SELECT COUNT(*) AS n FROM email_verification_codes") === 0, `${r.status}`);
  r = await request('POST', '/api/auth/verify-code', { body: { email: 'reviewer@example.com', code: '0000000000000000' } });
  check('wrong pass → generic 400', r.status === 400 && !r.headers['set-cookie']);
  r = await request('POST', '/api/auth/verify-code', { body: { email: 'alice@example.com', code: reviewPass } });
  check('pass is bound to its review email', r.status === 400);
  r = await request('POST', '/api/auth/verify-code', { body: { email: 'reviewer@example.com', code: reviewPass.replace(/(\d{4})/g, '$1 ').trim() } });
  const reviewer = cookieFrom(r);
  check('correct pass (spaces allowed) signs in', r.status === 200 && /^atm_session=/.test(reviewer) && r.json.needs_username === true, `${r.status} ${r.text}`);
  check('pass use recorded', count('SELECT COUNT(*) AS n FROM review_passes WHERE use_count = 1 AND last_used_at IS NOT NULL') === 1);
  r = await request('GET', '/api/auth/me', { cookie: reviewer });
  check('reviewer is a normal (non-admin) signed-in user', r.json.authenticated === true && r.json.user.email === 'reviewer@example.com');
  r = await request('GET', '/api/admin/users', { cookie: reviewer });
  check('reviewer has no admin access', r.status === 401);
  r = await request('POST', '/api/account/username', { cookie: reviewer, body: { username: 'appreviewer', display_name: 'App Reviewer', accept_terms: true } });
  check('reviewer completes setup', r.status === 200);
  r = await request('POST', '/api/community/posts', { cookie: reviewer, body: { channel: 'general', body: 'REVIEWER TEST POST' } });
  const revPost = r.json && r.json.post;
  check('reviewer can post', !!revPost);
  r = await request('POST', `/api/community/posts/${alicePost.id}/replies`, { cookie: reviewer, body: { body: 'REVIEWER TEST REPLY' } });
  check('reviewer can reply to others', r.status === 201 || r.status === 200, String(r.status));
  r = await request('POST', `/api/community/posts/${alicePost.id}/like`, { cookie: reviewer, body: {} });
  check('reviewer like: own view counts it', r.json && r.json.liked === true && r.json.like_count === 1, JSON.stringify(r.json));
  r = await request('POST', `/api/community/posts/${revPost.id}/replies`, { cookie: reviewer, body: { body: 'reply to self' } });
  check('reviewer can reply to own hidden post', r.status === 201 || r.status === 200, String(r.status));

  r = await request('GET', '/api/community/posts');
  check('anonymous feed hides reviewer post', !r.text.includes('REVIEWER TEST POST'));
  r = await request('GET', '/api/community/posts', { cookie: alice.cookie });
  const aliceView = (r.json.posts || []).find((p) => p.id === alicePost.id);
  check('other users: reviewer post hidden', !r.text.includes('REVIEWER TEST POST'));
  check('other users: reviewer like + reply not counted', aliceView && aliceView.like_count === 0 && aliceView.reply_count === 0, JSON.stringify(aliceView));
  r = await request('GET', `/api/community/posts/${alicePost.id}`, { cookie: alice.cookie });
  check('other users: reviewer reply hidden on post', r.status === 200 && !r.text.includes('REVIEWER TEST REPLY'));
  r = await request('GET', `/community/post/${alicePost.id}`);
  check('public post page hides reviewer reply', !r.text.includes('REVIEWER TEST REPLY'));
  r = await request('GET', `/api/community/posts/${revPost.id}`);
  check('reviewer post 404 for others', r.status === 404);
  r = await request('POST', `/api/community/posts/${revPost.id}/replies`, { cookie: alice.cookie, body: { body: 'hi' } });
  check('others cannot reply to reviewer post', r.status === 404);
  r = await request('GET', '/api/community/posts', { cookie: reviewer });
  const revView = (r.json.posts || []).find((p) => p.id === alicePost.id);
  check('reviewer sees own post + own like/reply counts', r.text.includes('REVIEWER TEST POST') && revView && revView.like_count === 1 && revView.reply_count === 1, JSON.stringify(revView));
  r = await request('GET', '/community', { cookie: reviewer });
  check('reviewer sees own post on /community', r.text.includes('REVIEWER TEST POST'));

  const reviewerUser = await app.getUserByNormalizedEmail('reviewer@example.com');
  const revProfile = profile({ email: 'reviewer@example.com', slug: 'app-reviewer', nickname: 'ReviewerNick' });
  await app.insertPlayerSubmissionRow(revProfile);
  await app.createUserProfileLink(reviewerUser.id, revProfile.id);
  r = await request('GET', '/players/app-reviewer');
  check('reviewer profile 404 publicly', r.status === 404);
  r = await request('GET', '/players/app-reviewer', { cookie: reviewer });
  check('reviewer sees own profile page', r.status === 200);
  r = await request('GET', '/players/app-reviewer/card');
  check('reviewer trading card 404 publicly', r.status === 404);
  r = await request('GET', '/community-wall');
  check('community wall excludes reviewer', !r.text.includes('ReviewerNick') && !r.text.includes('app-reviewer'));

  const passId = (await app.listReviewAccounts())[0].passes[0].id;
  r = await request('POST', `/api/admin/review-passes/${passId}/revoke`, { cookie: admin, body: {} });
  check('admin revokes pass', r.status === 200);
  r = await request('GET', '/api/auth/me', { cookie: reviewer });
  check('revocation ends the reviewer session', r.json.authenticated === false);
  r = await request('POST', '/api/auth/verify-code', { body: { email: 'reviewer@example.com', code: reviewPass } });
  check('revoked pass no longer signs in', r.status === 400);
  r = await request('POST', '/api/admin/review-accounts/passes', { cookie: admin, body: { email: 'reviewer@example.com', days: 1 } });
  const pass2 = r.json.pass;
  db.prepare("UPDATE review_passes SET expires_at = '2000-01-01T00:00:00.000Z' WHERE revoked_at IS NULL").run();
  r = await request('POST', '/api/auth/verify-code', { body: { email: 'reviewer@example.com', code: pass2 } });
  check('expired pass rejected', r.status === 400);
  r = await request('POST', '/api/admin/review-accounts/passes', { cookie: admin, body: { email: 'reviewer@example.com', days: 7 } });
  const pass3 = r.json.pass;
  r = await request('POST', '/api/auth/verify-code', { body: { email: 'reviewer@example.com', code: pass3 } });
  const reviewer2 = cookieFrom(r);
  check('new pass signs in again', r.status === 200 && !!reviewer2);
  const sessionsOk = await request('GET', '/api/auth/me', { cookie: reviewer2 });
  db.prepare("UPDATE review_passes SET expires_at = '2000-01-01T00:00:00.000Z'").run();
  r = await request('GET', '/api/auth/me', { cookie: reviewer2 });
  check('session ends once every pass has expired', sessionsOk.json.authenticated === true && r.json.authenticated === false);
  db.prepare("UPDATE review_passes SET expires_at = '2099-01-01T00:00:00.000Z' WHERE revoked_at IS NULL").run();
  app.resetAuthRateLimits();
  let limited = false;
  for (let i = 0; i < 12; i++) {
    r = await request('POST', '/api/auth/verify-code', { body: { email: 'reviewer@example.com', code: String(1000000000000000 + i) } });
    if (r.status === 429) { limited = true; break; }
  }
  check('wrong-pass attempts rate limited per review account', limited);
  app.resetAuthRateLimits();
  r = await request('POST', '/api/auth/verify-code', { body: { email: 'reviewer@example.com', code: pass3 } });
  const reviewer3 = cookieFrom(r);
  r = await request('POST', '/api/account/delete', { cookie: reviewer3, body: { confirm: 'DELETE' } });
  check('reviewer can test in-app account deletion', r.status === 200);
  check('review account flag survives reviewer deleting the account', (await app.getReviewAccess('reviewer@example.com')).is_review_account === true);
  r = await request('POST', '/api/auth/verify-code', { body: { email: 'reviewer@example.com', code: pass3 } });
  check('reviewer can sign in again after deleting (fresh account)', r.status === 200 && r.json.needs_username === true);
  r = await request('POST', '/api/admin/review-accounts/revoke', { cookie: admin, body: { email: 'reviewer@example.com' } });
  check('revoke all → 200', r.status === 200 && (await app.getReviewAccess('reviewer@example.com')).has_active_pass === false);

  const loginPage = await request('GET', '/login');
  check('login code box accepts a 16-digit pass', loginPage.text.includes('maxlength="24"') && loginPage.text.includes('code.length !== 16'));
  check('no network calls escaped the stubs', calls.other === 0, String(calls.other));

  db.close();
  app.server.close();
  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nStore listing text fits the store limits (docs/mobile/STORE-LISTING.md)');
  {
    const md = require('fs').readFileSync(require('path').join(__dirname, '..', 'docs', 'mobile', 'STORE-LISTING.md'), 'utf8');
    const block = (heading) => { const m = md.match(new RegExp('\\*\\*' + heading + '\\*\\*[^\\n]*\\n\\n```\\n([\\s\\S]*?)\\n```')); return m ? m[1] : null; };
    const inline = (heading) => { const m = md.match(new RegExp('\\*\\*' + heading + '\\*\\*[^`\\n]*`([^`]+)`')); return m ? m[1] : null; };
    const len = (t) => [...String(t)].length;
    const limits = [['Name', inline('Name'), 30], ['Subtitle', inline('Subtitle'), 30], ['Promotional text', block('Promotional text'), 170],
      ['Keywords', block('Keywords'), 100], ['Description', block('Description'), 4000], ['Short description', block('Short description'), 80], ['App name', inline('App name'), 30]];
    for (const [label, text, max] of limits) check(`${label}: ${text === null ? 'missing' : len(text) + '/' + max} chars`, text !== null && len(text) <= max);
    const kw = block('Keywords') || '';
    check('keywords: comma-separated, no spaces after commas', !/,\s/.test(kw));
    check('listing URLs use www only', !/https:\/\/atmwithnopin\.com/.test(md));
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error('Smoke test crashed:', err);
  process.exit(1);
});
