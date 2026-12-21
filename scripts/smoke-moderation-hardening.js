#!/usr/bin/env node
/*
 * Moderation + mobile release hardening smoke test.
 *
 * Self-contained: loads server.js as a module against a throwaway database
 * (SQLite by default, a fresh local Postgres DB when SMOKE_PG_URL is set),
 * listens on an ephemeral port and drives it over HTTP. Global fetch is
 * stubbed; nothing leaves the machine. Never touches data/ or production.
 *
 * Covers:
 *  - trusted client IP (CLIENT_IP_SOURCE modes; spoofed X-Forwarded-For
 *    entries cannot change the identity used for limits)
 *  - keyed HMAC reporter ids (REPORTER_HMAC_KEY), no raw IP stored or logged
 *  - Rail reports: 415 / 400 / 413 / 404, duplicates, concurrent duplicates,
 *    configurable DB-counted hourly limit, signed-in users keyed by account,
 *    generic 500 on storage failure with the duplicate guard rolled back
 *  - AI reports: validation, duplicates (content-derived id), concurrency,
 *    limit, anonymous HMAC reporter id
 *  - Fish Tank report limit configurable
 *  - M9: no native alert/confirm/prompt in any app-accessible page or the
 *    static app files; report dialogs wired on /rail, /profile/setup,
 *    /ai-profile-generator
 *
 * Usage:  node scripts/smoke-moderation-hardening.js
 * Exit code 0 = all checks passed, 1 = at least one failure.
 */

const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const DB_FILE = path.join(os.tmpdir(), `moderation-hardening-smoke-${Date.now()}.sqlite`);
process.env.SQLITE_DB_FILE = DB_FILE;
const testDb = require('./lib/test-db');
testDb.configure('moderation-hardening');
for (const k of ['RAILWAY_ENVIRONMENT', 'RAILWAY_PROJECT_ID', 'RAILWAY_SERVICE_ID', 'NODE_ENV', 'OPENAI_API_KEY', 'RESEND_API_KEY', 'MODERATOR_EMAIL',
  'CLIENT_IP_SOURCE', 'RAIL_REPORT_LIMIT_PER_HOUR', 'AI_REPORT_LIMIT_PER_HOUR', 'COMMUNITY_REPORT_LIMIT_PER_HOUR']) delete process.env[k];
process.env.REPORTER_HMAC_KEY = 'smoke-reporter-hmac-key-0123456789abcdef';
process.env.ADMIN_EMAIL = 'smoke-admin@example.com';
process.env.ADMIN_PASSWORD_HASH = crypto.createHash('sha256').update('smoke-admin-pass-123').digest('hex');
delete process.env.ADMIN_PASSWORD;

global.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

// Everything the server logs, to prove reporter IPs never appear in logs.
const logged = [];
for (const level of ['log', 'warn', 'error']) {
  const orig = console[level].bind(console);
  console[level] = (...args) => { logged.push(args.map(String).join(' ')); orig(...args); };
}

const app = require(path.join(ROOT, 'server.js'));

const APP_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 ATMwithNoPINApp/1.0';
const TEST_IPS = ['198.51.100.21', '198.51.100.22', '203.0.113.50', '203.0.113.51', '192.0.2.77'];

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

let BASE = '';
function request(method, urlPath, { cookie, body, raw, contentType, xff, realIp, ua } = {}) {
  return new Promise((resolve, reject) => {
    const data = raw != null ? raw : (body !== undefined ? JSON.stringify(body) : null);
    const headers = {};
    if (ua) headers['User-Agent'] = ua;
    if (data != null) { headers['Content-Type'] = contentType || 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    if (cookie) headers.Cookie = cookie;
    if (xff) headers['X-Forwarded-For'] = xff;
    if (realIp) headers['X-Real-IP'] = realIp;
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
  const user = await app.createUser({ email, username, display_name: username || '', status: 'active', email_verified_at: new Date().toISOString() });
  if (username) await app.recordUserTermsAcceptance(user.id);
  const token = app.createSessionToken();
  await app.createUserSession({ userId: user.id, tokenHash: app.hashAuthToken(token) });
  return { user, cookie: `${app.USER_SESSION_COOKIE}=${token}` };
}

const fakeReq = (headers, remoteAddress = '10.0.0.9') => ({ headers, socket: { remoteAddress } });

// Native dialog calls in executable code: inline <script> blocks and on*
// handler attributes (prose is not scanned, so "prompt (optional)" is fine).
const NATIVE_DIALOG_RE = /(^|[^\w$.])(alert|confirm|prompt)\s*\(|\bwindow\s*\.\s*(alert|confirm|prompt)\s*\(/;
function executableParts(html) {
  const parts = [];
  const scriptRe = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = scriptRe.exec(html))) parts.push(m[1]);
  const attrRe = /\son[a-z]+\s*=\s*("([^"]*)"|'([^']*)')/gi;
  while ((m = attrRe.exec(html))) parts.push(m[2] != null ? m[2] : m[3]);
  return parts;
}
function nativeDialogHits(code) {
  return code.split('\n').filter((line) => NATIVE_DIALOG_RE.test(line)).map((l) => l.trim().slice(0, 120));
}

async function main() {
  console.log(`Moderation hardening smoke — ${testDb.isPostgresMode() ? 'Postgres' : 'SQLite ' + DB_FILE}`);
  await app.initializeDatabase();
  await app.seedCommunityChannels();
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  BASE = `http://127.0.0.1:${app.server.address().port}`;
  const db = testDb.openTestDb(DB_FILE);
  const count = (sql, ...p) => Number(db.prepare(sql).get(...p).n);
  const railPost = (id, status = 'approved') => db.prepare('INSERT INTO rail_posts (id, status, data) VALUES (?, ?, ?)').run(id, status, JSON.stringify({ id, content: `Synthetic Rail post ${id}`, authorName: 'Tester', postType: 'bad_beat', createdAt: new Date().toISOString() }));
  let r;

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nTrusted client IP');
  delete process.env.CLIENT_IP_SOURCE;
  check('default (not on Railway): socket address; forwarding headers ignored', app.getClientIp(fakeReq({ 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' })) === '10.0.0.9');
  process.env.RAILWAY_ENVIRONMENT = 'production';
  check('on Railway (default): X-Real-IP', app.getClientIp(fakeReq({ 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' })) === '5.6.7.8');
  check('on Railway, X-Real-IP missing: right-most X-Forwarded-For (proxy-added), not the first entry', app.getClientIp(fakeReq({ 'x-forwarded-for': '6.6.6.6, 1.2.3.4' })) === '1.2.3.4');
  check('… and a one-time warning without addresses', logged.filter((l) => l.startsWith('[client-ip]')).length === 1 && !logged.some((l) => l.startsWith('[client-ip]') && l.includes('1.2.3.4')));
  app.getClientIp(fakeReq({}));
  check('on Railway, no headers at all: socket address; warning not repeated', app.getClientIp(fakeReq({})) === '10.0.0.9' && logged.filter((l) => l.startsWith('[client-ip]')).length === 1);
  check('on Railway, junk X-Real-IP rejected', app.getClientIp(fakeReq({ 'x-real-ip': '<script>' })) === '10.0.0.9');
  delete process.env.RAILWAY_ENVIRONMENT;
  process.env.CLIENT_IP_SOURCE = 'x-forwarded-for';
  check('x-forwarded-for mode: right-most entry (added by the trusted proxy)', app.getClientIp(fakeReq({ 'x-forwarded-for': '6.6.6.6, 7.7.7.7, 9.9.9.9' })) === '9.9.9.9');
  check('x-forwarded-for mode: a client-prepended entry cannot change the result', app.getClientIp(fakeReq({ 'x-forwarded-for': '1.1.1.1, 9.9.9.9' })) === app.getClientIp(fakeReq({ 'x-forwarded-for': '2.2.2.2, 9.9.9.9' })));
  process.env.CLIENT_IP_SOURCE = 'socket';
  check('socket mode', app.getClientIp(fakeReq({ 'x-real-ip': '5.6.7.8' }, '::ffff:10.1.1.1')) === '10.1.1.1');
  process.env.CLIENT_IP_SOURCE = 'nonsense';
  check('unknown CLIENT_IP_SOURCE falls back to the safe default', app.getClientIp(fakeReq({ 'x-forwarded-for': '1.2.3.4' })) === '10.0.0.9');
  delete process.env.CLIENT_IP_SOURCE;

  r = await request('GET', '/api/admin/client-ip-check');
  check('client IP check is admin-only (401 signed out)', r.status === 401);
  const adminLogin = await request('POST', '/api/admin/login', { body: { email: process.env.ADMIN_EMAIL, password: 'smoke-admin-pass-123' } });
  const adminCookie = String([].concat(adminLogin.headers['set-cookie'] || [])[0] || '').split(';')[0];
  process.env.CLIENT_IP_SOURCE = 'x-forwarded-for';
  r = await request('GET', '/api/admin/client-ip-check', { cookie: adminCookie, xff: '6.6.6.6, 198.51.100.200' });
  check('client IP check: shows source and the resolved (right-most) address', r.status === 200 && r.json.source === 'x-forwarded-for' && r.json.resolved_ip === '198.51.100.200' && r.json.x_forwarded_for_entries === 2 && /no-store/.test(r.headers['cache-control'] || ''));
  delete process.env.CLIENT_IP_SOURCE;

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nKeyed reporter ids');
  const k1 = app.reporterKey('ip', '198.51.100.21');
  check('HMAC id: 32 hex chars, stable, not the IP', /^[0-9a-f]{32}$/.test(k1) && k1 === app.reporterKey('ip', '198.51.100.21') && !k1.includes('198'));
  check('different values → different ids; kinds are separated', k1 !== app.reporterKey('ip', '198.51.100.22') && app.reporterKey('ip', 'x') !== app.reporterKey('user', 'x'));
  check('not a plain hash of the IP', k1 !== crypto.createHash('sha256').update('ip:198.51.100.21').digest('hex').slice(0, 32));
  const savedKey = process.env.REPORTER_HMAC_KEY;
  process.env.REPORTER_HMAC_KEY = 'a-different-but-equally-long-key-0123456789';
  check('depends on REPORTER_HMAC_KEY', app.reporterKey('ip', '198.51.100.21') !== k1);
  process.env.REPORTER_HMAC_KEY = 'short';
  const e1 = app.reporterKey('ip', '198.51.100.21');
  check('key under 32 chars: per-process random key used (with one warning)', e1 !== k1 && e1 === app.reporterKey('ip', '198.51.100.21') && logged.filter((l) => l.includes('REPORTER_HMAC_KEY is not set')).length === 1);
  process.env.REPORTER_HMAC_KEY = savedKey;
  check('source code holds no reporter key', !fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8').includes(savedKey));

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nRail reports: validation');
  railPost('rp-1'); railPost('rp-2'); railPost('rp-3'); railPost('rp-4'); railPost('rp-5'); railPost('rp-pending', 'pending'); railPost('rp-race');
  process.env.CLIENT_IP_SOURCE = 'x-forwarded-for';
  const rrep = (id, body, opts = {}) => request('POST', `/api/rail/posts/${id}/report`, { body, xff: TEST_IPS[0], ...opts });
  r = await rrep('rp-1', undefined, { raw: 'reportType=spam', contentType: 'application/x-www-form-urlencoded' });
  check('form-encoded body → 415', r.status === 415 && r.json && typeof r.json.error === 'string');
  r = await rrep('rp-1', undefined, { raw: '{"reportType": "spam"' });
  check('malformed JSON → 400', r.status === 400);
  r = await rrep('rp-1', undefined, { raw: '["spam"]' });
  check('JSON array → 400', r.status === 400);
  r = await rrep('rp-1', undefined, { raw: JSON.stringify({ reportType: 'spam', details: 'x'.repeat(9000) }) });
  check('oversized body → 413', r.status === 413);
  r = await rrep('rp-1', {});
  check('missing report type → 400 with a generic message', r.status === 400 && r.json.error === 'Pick a reason for your report.');
  r = await rrep('rp-1', { reportType: '__proto__' });
  check('prototype key as report type → 400', r.status === 400);
  r = await rrep('rp-1', { reportType: 'spam', details: 'y'.repeat(501) });
  check('details over 500 chars → 400', r.status === 400);
  r = await rrep('no-such-post', { reportType: 'spam' });
  check('nonexistent post → 404', r.status === 404 && r.json.error === 'That post is no longer available.');
  r = await rrep('rp-pending', { reportType: 'spam' });
  check('unpublished post → 404', r.status === 404);
  r = await rrep('%E0%A4%A', { reportType: 'spam' });
  check('malformed id encoding → 404', r.status === 404);
  r = await rrep('x'.repeat(150), { reportType: 'spam' });
  check('overlong id → 404', r.status === 404);
  check('nothing stored by rejected requests', count('SELECT COUNT(*) AS n FROM rail_reports') === 0 && count('SELECT COUNT(*) AS n FROM report_guard') === 0);

  console.log('\nRail reports: storage, duplicates, concurrency');
  r = await rrep('rp-1', { reportType: 'harassment', details: '  <b>rude</b> comment ' });
  check('valid report → 200, not a duplicate', r.status === 200 && r.json.ok === true && r.json.already_reported === false && /no-store/.test(r.headers['cache-control'] || ''));
  const row = db.prepare("SELECT data FROM rail_reports WHERE post_id = 'rp-1'").get();
  const d = row ? JSON.parse(row.data) : {};
  check('stored: type, cleaned details, HMAC reporter key; no IP anywhere', d.reportType === 'harassment' && !/[<>]/.test(d.description) && d.reporterKey === app.reporterKey('ip', TEST_IPS[0]) && !('reporterIp' in d) && !TEST_IPS.some((ip) => row.data.includes(ip)));
  r = await rrep('rp-1', { reportType: 'spam' });
  check('same reporter + post + day → 200 already_reported, no new row', r.status === 200 && r.json.already_reported === true && count("SELECT COUNT(*) AS n FROM rail_reports WHERE post_id = 'rp-1'") === 1);
  r = await rrep('rp-1', { reportType: 'spam' }, { xff: `${TEST_IPS[4]}, ${TEST_IPS[0]}` });
  check('spoofed leading X-Forwarded-For entry: still the same reporter', r.json.already_reported === true);
  r = await rrep('rp-1', { reportType: 'spam' }, { xff: TEST_IPS[1] });
  check('different reporter → stored', r.status === 200 && r.json.already_reported === false && count("SELECT COUNT(*) AS n FROM rail_reports WHERE post_id = 'rp-1'") === 2);
  const race = await Promise.all(Array.from({ length: 8 }, () => rrep('rp-race', { reportType: 'spam' }, { xff: TEST_IPS[2] })));
  check('8 concurrent identical reports → all 200, exactly one stored', race.every((x) => x.status === 200) && race.filter((x) => x.json.already_reported === false).length === 1
    && count("SELECT COUNT(*) AS n FROM rail_reports WHERE post_id = 'rp-race'") === 1, race.map((x) => x.status + ':' + (x.json && x.json.already_reported)).join(','));
  r = await rrep('rp-2', { reportType: 'other', description: 'legacy field' }, { xff: TEST_IPS[1] });
  check('legacy "description" field still accepted', r.status === 200 && JSON.parse(db.prepare("SELECT data FROM rail_reports WHERE post_id = 'rp-2'").get().data).description === 'legacy field');

  console.log('\nRail reports: rate limit (configurable, database-counted)');
  process.env.RAIL_REPORT_LIMIT_PER_HOUR = '3';
  const ipL = TEST_IPS[3];
  const lim = [];
  for (const id of ['rp-1', 'rp-2', 'rp-3', 'rp-4']) lim.push((await rrep(id, { reportType: 'spam' }, { xff: ipL })).status);
  check('4th report in an hour with limit 3 → 429', lim.join(',') === '200,200,200,429', lim.join(','));
  r = await rrep('rp-1', { reportType: 'spam' }, { xff: ipL });
  check('a repeat of an earlier report while limited → still already_reported (200)', r.status === 200 && r.json.already_reported === true);
  r = await rrep('rp-5', { reportType: 'spam' }, { xff: `${TEST_IPS[4]}, ${ipL}` });
  check('prepending a fake X-Forwarded-For entry does not bypass the limit', r.status === 429);
  process.env.CLIENT_IP_SOURCE = 'socket';
  r = await rrep('rp-5', { reportType: 'spam' }, { xff: '203.0.113.200' });
  const socketKeyLimited = r.status;
  check('socket mode: a forged X-Forwarded-For is ignored (all local requests are one reporter)', socketKeyLimited === 200);
  const forged = [];
  for (const fake of ['203.0.113.201', '203.0.113.202', '203.0.113.203']) forged.push((await rrep(['rp-1', 'rp-2', 'rp-3'][forged.length], { reportType: 'spam' }, { xff: fake })).status);
  check('socket mode: rotating forged X-Forwarded-For values still hit the limit', forged.includes(429), forged.join(','));
  process.env.CLIENT_IP_SOURCE = 'x-forwarded-for';
  const carol = await makeUser('carol@example.com', 'carol');
  r = await rrep('rp-4', { reportType: 'spam' }, { xff: ipL, cookie: carol.cookie });
  check('signed-in reporter on a busy shared IP is keyed by account (not limited by others)', r.status === 200 && r.json.already_reported === false);
  delete process.env.RAIL_REPORT_LIMIT_PER_HOUR;
  process.env.RAIL_REPORT_LIMIT_PER_HOUR = 'abc';
  r = await rrep('rp-5', { reportType: 'spam' }, { xff: '192.0.2.1' });
  check('invalid limit value falls back to the default (20)', r.status === 200);
  delete process.env.RAIL_REPORT_LIMIT_PER_HOUR;

  console.log('\nRail reports: storage failure');
  db.exec('ALTER TABLE rail_reports RENAME TO rail_reports_hidden');
  const before = count('SELECT COUNT(*) AS n FROM report_guard');
  r = await rrep('rp-3', { reportType: 'spam' }, { xff: '192.0.2.9' });
  check('database error → generic 500 (no internals)', r.status === 500 && r.json.error === 'Something went wrong. Please try again.' && !/rail_reports|SQL|no such/i.test(r.text));
  check('duplicate guard rolled back after the failed insert', count('SELECT COUNT(*) AS n FROM report_guard') === before);
  db.exec('ALTER TABLE rail_reports_hidden RENAME TO rail_reports');
  r = await rrep('rp-3', { reportType: 'spam' }, { xff: '192.0.2.9' });
  check('retry after recovery → stored (not wrongly "already reported")', r.status === 200 && r.json.already_reported === false);

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nAI reports');
  const air = (body, opts = {}) => request('POST', '/api/ai/report', { body, xff: TEST_IPS[0], ...opts });
  r = await air(undefined, { raw: 'feature=x', contentType: 'text/plain' });
  check('non-JSON → 415', r.status === 415);
  r = await air(undefined, { raw: '{bad' });
  check('malformed JSON → 400', r.status === 400);
  r = await air({ feature: 'not_a_feature', content: 'x' });
  check('unknown feature → 400', r.status === 400);
  r = await air({ feature: 'rail_rewrite', content: '   ' });
  check('empty content → 400', r.status === 400);
  r = await air({ feature: 'rail_rewrite', content: 'x', details: 'z'.repeat(501) });
  check('details over 500 → 400', r.status === 400);
  r = await air({ feature: 'rail_rewrite', content: 'AI TEXT ONE', details: 'bad output' });
  check('valid AI report → 200', r.status === 200 && r.json.already_reported === false);
  const aiRow = db.prepare("SELECT reporter_user_id, target_id FROM content_reports WHERE target_type = 'ai_output'").get();
  check('anonymous reporter id is HMAC-based, never the IP', aiRow && aiRow.reporter_user_id === `anon:${app.reporterKey('ip', TEST_IPS[0])}` && !TEST_IPS.some((ip) => aiRow.reporter_user_id.includes(ip)));
  r = await air({ feature: 'rail_rewrite', content: 'AI TEXT ONE' });
  check('same AI result, same reporter → already_reported', r.status === 200 && r.json.already_reported === true && count("SELECT COUNT(*) AS n FROM content_reports WHERE target_type = 'ai_output'") === 1);
  r = await air({ feature: 'rail_rewrite', content: 'AI TEXT ONE' }, { xff: TEST_IPS[1] });
  check('same AI result, another reporter → stored on the same item', r.json.already_reported === false && count('SELECT COUNT(*) AS n FROM content_reports WHERE target_id = ?', aiRow.target_id) === 2);
  const aiRace = await Promise.all(Array.from({ length: 6 }, () => air({ feature: 'ai_personality', content: 'RACE TEXT' }, { xff: TEST_IPS[2] })));
  check('6 concurrent identical AI reports → one stored', aiRace.every((x) => x.status === 200) && count("SELECT COUNT(*) AS n FROM content_reports WHERE target_type = 'ai_output' AND details LIKE '%RACE TEXT%'") === 1);
  process.env.AI_REPORT_LIMIT_PER_HOUR = '2';
  const aiLim = [];
  for (const t of ['L1', 'L2', 'L3']) aiLim.push((await air({ feature: 'rail_rewrite', content: t }, { xff: TEST_IPS[3] })).status);
  check('AI limit (2/hour) → third is 429', aiLim.join(',') === '200,200,429', aiLim.join(','));
  r = await air({ feature: 'rail_rewrite', content: 'L4' }, { xff: TEST_IPS[3], cookie: carol.cookie });
  check('signed-in AI reporter counted per account', r.status === 200);
  delete process.env.AI_REPORT_LIMIT_PER_HOUR;

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nFish Tank report limit (configurable)');
  const alice = await makeUser('alice@example.com', 'alice');
  const dave = await makeUser('dave@example.com', 'dave');
  process.env.COMMUNITY_REPORT_LIMIT_PER_HOUR = '2';
  const cm = [];
  for (let i = 0; i < 3; i++) {
    const p = await app.createCommunityPost({ userId: alice.user.id, channelSlug: 'general', body: `post ${i}` });
    cm.push((await request('POST', `/api/community/posts/${p.id}/report`, { cookie: dave.cookie, body: { reason: 'spam' } })).status);
  }
  check('Fish Tank limit 2/hour → third is 429', cm.join(',') === '200,200,429', cm.join(','));
  delete process.env.COMMUNITY_REPORT_LIMIT_PER_HOUR;
  r = await request('POST', '/api/community/posts/does-not-exist/report', { cookie: dave.cookie, body: { reason: 'spam' } });
  check('Fish Tank report of missing post → 404', r.status === 404);

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nNo reporter IPs in logs');
  const leaks = logged.filter((l) => TEST_IPS.some((ip) => l.includes(ip)) || l.includes(savedKey));
  check('server logs contain no reporter IP or HMAC key', leaks.length === 0, leaks.slice(0, 2).join(' | '));

  // ─────────────────────────────────────────────────────────────────────────
  console.log('\nM9: no native dialogs on app-accessible pages');
  const profileId = crypto.randomUUID();
  const editToken = 'EDIT' + crypto.randomBytes(12).toString('hex');
  await app.insertPlayerSubmissionRow({ id: profileId, slug: 'shark-smoke', name: 'Shark', nickname: 'The Smoke Shark', status: 'approved', bio: 'Synthetic.', email: 'alice@example.com', edit_token: editToken, city: 'Testville', favorite_casino: 'Test Room', favorite_game: 'NLH', playing_style: 'tight', funny_story: 'Synthetic story.', bad_beat_story: 'Synthetic beat.',
    ai_personality: { status: 'approved', text: 'Synthetic AI personality.' } });
  const fresh = await makeUser('fresh@example.com', 'fresh');
  const post = await app.createCommunityPost({ userId: alice.user.id, channelSlug: 'general', body: 'page check' });
  const pages = [
    ['/', null], ['/blog', null], ['/rail', null], ['/community', null], [`/community/post/${post.id}`, null], ['/community-wall', null],
    ['/players/shark-smoke', null], ['/stories/poker-wildlife', null], ['/privacy', null], ['/terms', null], ['/support', null],
    ['/login', null], ['/account', alice.cookie], ['/account/setup', (await makeUser('nouser@example.com', null)).cookie], ['/account/delete', alice.cookie],
    ['/ai-profile-generator', fresh.cookie], [`/profile/setup/${editToken}`, null], ['/community?channel=general', dave.cookie],
  ];
  for (const [p, cookie] of pages) {
    r = await request('GET', p, { ua: APP_UA, cookie });
    const hits = r.status === 200 ? executableParts(r.text).flatMap(nativeDialogHits) : [];
    check(`${p}: renders, no native alert/confirm/prompt`, r.status === 200 && hits.length === 0, r.status !== 200 ? `HTTP ${r.status}` : hits.slice(0, 2).join(' | '));
  }
  for (const f of ['index.html', 'shop.html', 'app-shell.js', 'account-nav.js']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const hits = (f.endsWith('.js') ? [src] : executableParts(src)).flatMap(nativeDialogHits);
    check(`${f}: no native alert/confirm/prompt`, hits.length === 0, hits.slice(0, 2).join(' | '));
  }
  check('guard regex catches the forms it must', ['alert("x")', 'window.alert(1)', 'x = confirm (q)', 'window . prompt("p")', ';prompt("a")'].every((c) => NATIVE_DIALOG_RE.test(c))
    && !['atmNotify("x")', 'obj.confirm(1)', 'promptText("x")', 'myalert(1)'].some((c) => NATIVE_DIALOG_RE.test(c)));

  console.log('\nReport dialogs are wired where reporting is offered');
  r = await request('GET', '/rail', { ua: APP_UA });
  check('/rail: report buttons open the in-page dialog (Rail reasons, anonymous)', r.text.includes('data-report-kind="rail"') && r.text.includes('data-report-url="/api/rail/posts/rp-1/report"')
    && r.text.includes('id="atmReportDlg"') && r.text.includes('id="atmReasonsRail"') && !r.text.includes('railReport('));
  check('/rail: every Rail reason is offered', ['harassment', 'spam', 'private_info', 'copyright', 'cheating_accusation', 'offensive', 'other'].every((k) => r.text.includes(`name="reason" value="${k}"`)));
  check('/rail: inline notice available for composer errors', r.text.includes('window.atmNotify') && r.text.includes("atmNotify('You must confirm you are at least 21"));
  check('/rail: one report dialog only', (r.text.match(/id="atmReportDlg"/g) || []).length === 1);
  r = await request('GET', `/profile/setup/${editToken}`, { ua: APP_UA });
  check('/profile/setup: AI report uses the shared dialog', r.text.includes('data-ai-report="ai_personality"') && r.text.includes('id="atmReportDlg"') && (r.text.match(/id="atmReportDlg"/g) || []).length === 1);
  r = await request('GET', '/ai-profile-generator', { ua: APP_UA, cookie: fresh.cookie });
  check('/ai-profile-generator: AI report uses the shared dialog', r.text.includes('data-ai-report=') && r.text.includes('id="atmReportDlg"'));
  r = await request('GET', `/community/post/${post.id}`, { ua: APP_UA, cookie: dave.cookie });
  check('Fish Tank post: report + block dialogs present once', (r.text.match(/id="atmReportDlg"/g) || []).length === 1 && (r.text.match(/id="atmBlockDlg"/g) || []).length === 1);

  await new Promise((resolve) => app.server.close(resolve));
  db.close && db.close();
  await testDb.cleanup && testDb.cleanup();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error('Smoke test crashed:', err); process.exit(1); });
