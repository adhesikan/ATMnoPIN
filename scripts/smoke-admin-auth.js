#!/usr/bin/env node
/*
 * Admin authentication configuration regression test (hotfix 2026-12, part 2).
 *
 * Covers:
 *   A. resolveAdminAuthConfig() / checkPassword() / checkAdminEmail() as pure
 *      functions: production requires ADMIN_EMAIL + a valid SHA-256
 *      ADMIN_PASSWORD_HASH, plaintext is dev-only, published passwords and
 *      placeholders are refused, and hashes made with the documented
 *      `printf '%s' … | shasum -a 256` command are accepted.
 *   B. Real server processes (`node server.js`) in several configurations:
 *      fail-closed 503 login, no session accepted, Secure/HttpOnly/
 *      SameSite=Strict cookie in production, logout, rate limit still on,
 *      startup log line without secrets.
 *   C. Env-file loading on a temporary copy of server.js: `.env.example` is
 *      never read; `.env` is read in development only.
 *
 * Database: throwaway SQLite by default; set SMOKE_PG_URL (local/CI host only)
 * to run every server process against a fresh, isolated Postgres database.
 * In Postgres mode DATABASE_URL is set, so server processes are always in
 * production mode (the dev-mode server scenario runs in SQLite mode only).
 * Never touches production; makes no network calls beyond 127.0.0.1.
 *
 * Usage:  node scripts/smoke-admin-auth.js       (exit 0 = all passed)
 */
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-auth-smoke-'));
const DB_FILE = path.join(TMP, 'smoke.sqlite');

for (const k of ['RAILWAY_ENVIRONMENT', 'RAILWAY_PROJECT_ID', 'RAILWAY_SERVICE_ID', 'NODE_ENV', 'OPENAI_API_KEY', 'RESEND_API_KEY', 'ADMIN_EMAIL', 'ADMIN_PASSWORD', 'ADMIN_PASSWORD_HASH']) delete process.env[k];
process.env.SQLITE_DB_FILE = DB_FILE;
// Tests stand in for distinct clients with X-Forwarded-For (one trusted proxy).
process.env.CLIENT_IP_SOURCE = 'x-forwarded-for';
const testDb = require('./lib/test-db');
const dbInfo = testDb.configure('adminauth');
const PG_MODE = dbInfo.mode === 'postgres';
global.fetch = async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' });

const app = require(path.join(ROOT, 'server.js'));

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}
const sha = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');

const EMAIL = 'owner-smoke@atmwithnopin.test';
const PASSWORD = 'Correct-Horse-Battery-Staple-42';
const HASH = sha(PASSWORD);

// ── A. Pure configuration logic ───────────────────────────────────────────
function partA() {
  const R = app.resolveAdminAuthConfig;
  console.log('\nA. Configuration rules (production)');
  let c = R({}, true);
  check('nothing set → disabled', !c.enabled && /ADMIN_EMAIL is not set/.test(c.reason), c.reason);
  c = R({ ADMIN_EMAIL: EMAIL }, true);
  check('email only → disabled', !c.enabled && /ADMIN_PASSWORD_HASH is not set/.test(c.reason), c.reason);
  c = R({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD: PASSWORD }, true);
  check('plaintext ADMIN_PASSWORD only → disabled (hash required)', !c.enabled && /required in production/.test(c.reason), c.reason);
  c = R({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD_HASH: HASH }, true);
  check('email + valid hash → enabled (sha256)', c.enabled && c.mode === 'sha256' && c.email === EMAIL);
  c = R({ ADMIN_EMAIL: `  ${EMAIL.toUpperCase()} `, ADMIN_PASSWORD_HASH: ` ${HASH.toUpperCase()} ` }, true);
  check('uppercase / padded email + hash accepted and normalised', c.enabled && c.email === EMAIL && c.passwordHash === HASH);
  c = R({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD_HASH: HASH, ADMIN_PASSWORD: 'other-junk-value' }, true);
  check('hash + junk plaintext → hash used, plaintext ignored', c.enabled && c.mode === 'sha256' && !('password' in c));
  for (const [label, h] of [['63 hex chars', HASH.slice(1)], ['65 hex chars', HASH + 'a'], ['non-hex', 'z'.repeat(64)], ['base64 digest', crypto.createHash('sha256').update(PASSWORD).digest('base64')], ['sha256 with "sha256:" prefix', 'sha256:' + HASH]]) {
    c = R({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD_HASH: h }, true);
    check(`malformed hash (${label}) → disabled`, !c.enabled && /64-character hex/.test(c.reason), c.reason);
  }
  check('denylist includes hash of the empty string', app.ADMIN_PASSWORD_HASH_DENYLIST.has(sha('')));
  check('denylist has the published .env.example passwords (≥2 more)', app.ADMIN_PASSWORD_HASH_DENYLIST.size >= 3);
  for (const h of app.ADMIN_PASSWORD_HASH_DENYLIST) {
    c = R({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD_HASH: h.toUpperCase() }, true);
    check(`denylisted hash ${h.slice(0, 8)}… → disabled`, !c.enabled && /empty or published/.test(c.reason), c.reason);
  }
  c = R({ ADMIN_EMAIL: 'admin@example.com', ADMIN_PASSWORD_HASH: HASH }, true);
  check('placeholder email admin@example.com → disabled', !c.enabled && /placeholder/.test(c.reason), c.reason);
  for (const bad of ['not-an-email', 'a@b', 'two words@x.com', `${'x'.repeat(250)}@a.com`]) {
    c = R({ ADMIN_EMAIL: bad, ADMIN_PASSWORD_HASH: HASH }, true);
    check(`invalid email "${bad.slice(0, 20)}" → disabled`, !c.enabled && /valid email/.test(c.reason), c.reason);
  }
  check('no reason string contains the email or hash', [R({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD: PASSWORD }, true), R({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD_HASH: 'g' + HASH.slice(1) }, true)].every((x) => !x.reason.includes(EMAIL) && !x.reason.includes(HASH.slice(1)) && !x.reason.includes(PASSWORD)));

  console.log('\nA. Configuration rules (development)');
  c = R({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD: PASSWORD }, false);
  check('dev plaintext → enabled (plaintext-dev)', c.enabled && c.mode === 'plaintext-dev');
  c = R({ ADMIN_EMAIL: EMAIL }, false);
  check('dev with no password → disabled', !c.enabled);
  c = R({ ADMIN_EMAIL: 'admin@example.com', ADMIN_PASSWORD: PASSWORD }, false);
  check('dev allows an example.com email', c.enabled);
  c = R({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD_HASH: 'bad', ADMIN_PASSWORD: PASSWORD }, false);
  check('dev with malformed hash → disabled (no silent fallback to plaintext)', !c.enabled);

  console.log('\nA. Password / email checks');
  const prod = R({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD_HASH: HASH }, true);
  const off = R({}, true);
  check('right password → true', app.checkPassword(PASSWORD, prod) === true);
  check('wrong password → false', app.checkPassword(PASSWORD + 'x', prod) === false);
  check('the hash itself as password → false (no pass-the-hash)', app.checkPassword(HASH, prod) === false);
  check('non-string password → false', app.checkPassword({ toString: () => PASSWORD }, prod) === false);
  check('empty password → false', app.checkPassword('', prod) === false);
  check('disabled config → right password false', app.checkPassword(PASSWORD, off) === false);
  check('email exact → true', app.checkAdminEmail(EMAIL, prod) === true);
  check('email case-insensitive / trimmed → true', app.checkAdminEmail(` ${EMAIL.toUpperCase()} `, prod) === true);
  check('other email → false', app.checkAdminEmail('someone@atmwithnopin.test', prod) === false);
  check('disabled config → email false', app.checkAdminEmail(EMAIL, off) === false);
  const dev = R({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD: PASSWORD }, false);
  check('dev plaintext right → true / wrong → false', app.checkPassword(PASSWORD, dev) === true && app.checkPassword('nope', dev) === false);

  console.log('\nA. Compatibility with the documented hash command');
  for (const pw of [PASSWORD, 'pässwörd ♠♥ with spaces', "quote'and\"dollar$HOME"]) {
    let shellHash = '';
    try {
      // Same as the runbook: printf '%s' "$P" | shasum -a 256 (sha256sum fallback on Linux).
      shellHash = execFileSync('sh', ['-c', 'if command -v shasum >/dev/null 2>&1; then printf "%s" "$P" | shasum -a 256; else printf "%s" "$P" | sha256sum; fi'], { env: { PATH: process.env.PATH, P: pw }, encoding: 'utf8' }).split(/\s+/)[0];
    } catch (err) { shellHash = 'error: ' + err.message; }
    const cfg = R({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD_HASH: shellHash }, true);
    check(`shell hash of ${JSON.stringify(pw.slice(0, 12))}… accepted and verifies`, shellHash === sha(pw) && cfg.enabled && app.checkPassword(pw, cfg), shellHash.slice(0, 16));
  }

  console.log('\nA. Env-file policy');
  check('envFileLoadingAllowed: plain dev env → true', app.envFileLoadingAllowed({}) === true);
  check('envFileLoadingAllowed: NODE_ENV=production → false', app.envFileLoadingAllowed({ NODE_ENV: 'production' }) === false);
  check('envFileLoadingAllowed: RAILWAY_ENVIRONMENT → false', app.envFileLoadingAllowed({ RAILWAY_ENVIRONMENT: 'production' }) === false);
  check('envFileLoadingAllowed: RAILWAY_SERVICE_ID → false', app.envFileLoadingAllowed({ RAILWAY_SERVICE_ID: 'x' }) === false);
  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  check('server.js never passes .env.example to loadEnvFile', !/loadEnvFile\([^)]*\.env\.example/.test(src));
  check('server.js has no hardcoded admin credential defaults', !/ADMIN_(EMAIL|PASSWORD)\s*=\s*process\.env\.[A-Z_]+\s*\|\|\s*'[^']/.test(src));
  const example = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  const val = (k) => ((example.match(new RegExp(`^${k}=(.*)$`, 'm')) || [])[1] || '').trim();
  check('.env.example ADMIN_EMAIL / ADMIN_PASSWORD / ADMIN_PASSWORD_HASH are empty', val('ADMIN_EMAIL') === '' && val('ADMIN_PASSWORD') === '' && val('ADMIN_PASSWORD_HASH') === '');
  const gi = fs.existsSync(path.join(ROOT, '.gitignore')) ? fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8') : '';
  check('.gitignore ignores .env', /^\.env$/m.test(gi));
}

// ── B. Real server processes ──────────────────────────────────────────────
function freePort() {
  return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}

async function startServer(extraEnv) {
  const port = await freePort();
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, PORT: String(port), SQLITE_DB_FILE: DB_FILE, CLIENT_IP_SOURCE: 'x-forwarded-for', ...extraEnv };
  if (PG_MODE) env.DATABASE_URL = process.env.DATABASE_URL;
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start:\n' + log)), 30000);
    const iv = setInterval(() => { if (/open on port/.test(log)) { clearTimeout(t); clearInterval(iv); resolve(); } }, 50);
    child.on('exit', (code) => { clearTimeout(t); clearInterval(iv); reject(new Error(`server exited ${code}:\n${log}`)); });
  });
  child.removeAllListeners('exit');
  return { port, child, getLog: () => log, stop: () => new Promise((r) => { child.once('exit', r); child.kill('SIGTERM'); }) };
}

function request(port, method, p, { body, cookie, ip = '198.51.100.7' } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : '';
    const headers = { 'X-Forwarded-For': ip };
    if (body) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(payload); }
    if (cookie) headers.Cookie = cookie;
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}
const setCookie = (r) => [].concat(r.headers['set-cookie'] || []).join('\n');
const PROD = { NODE_ENV: 'production' };

async function partB() {
  console.log(`\nB1. Production, no admin variables (${PG_MODE ? 'Postgres' : 'SQLite'})`);
  let s = await startServer({ ...PROD });
  try {
    check('startup log: "[admin] sign-in DISABLED: ADMIN_EMAIL is not set"', /\[admin\] sign-in DISABLED: ADMIN_EMAIL is not set/.test(s.getLog()));
    let r = await request(s.port, 'POST', '/api/admin/login', { body: { email: 'admin@example.com', password: 'change-me-local-dev-only' } });
    check('old .env.example placeholder login → 503 (not configured)', r.status === 503 && /not configured/.test(r.text) && !setCookie(r), `got ${r.status}`);
    r = await request(s.port, 'POST', '/api/admin/login', { body: { email: EMAIL, password: PASSWORD } });
    check('any login → 503, no cookie', r.status === 503 && !setCookie(r));
    check('503 is no-store', /no-store/.test(r.headers['cache-control'] || ''));
    r = await request(s.port, 'GET', '/api/admin/posts', { cookie: 'admin_session=' + crypto.randomBytes(32).toString('base64url') });
    check('forged session on /api/admin/posts → 401', r.status === 401, `got ${r.status}`);
    r = await request(s.port, 'GET', '/admin');
    check('/admin shows the login form only', r.status === 200 && /Admin login/.test(r.text) && !/ADMIN_PASSWORD/.test(r.text));
    for (let i = 0; i < 12; i++) await request(s.port, 'POST', '/api/admin/login', { body: { email: EMAIL, password: 'x' }, ip: '198.51.100.99' });
    r = await request(s.port, 'POST', '/api/admin/login', { body: { email: EMAIL, password: 'x' }, ip: '198.51.100.99' });
    check('disabled logins do not consume the rate limit (still 503, not 429)', r.status === 503, `got ${r.status}`);
  } finally { await s.stop(); }

  console.log('\nB2. Production, plaintext ADMIN_PASSWORD only');
  s = await startServer({ ...PROD, ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD: PASSWORD });
  try {
    check('startup log says hash required', /sign-in DISABLED: ADMIN_PASSWORD_HASH is required in production/.test(s.getLog()));
    const r = await request(s.port, 'POST', '/api/admin/login', { body: { email: EMAIL, password: PASSWORD } });
    check('correct plaintext credentials → 503', r.status === 503 && !setCookie(r), `got ${r.status}`);
  } finally { await s.stop(); }

  console.log('\nB3. Production, malformed hash and denylisted hash');
  for (const [label, h] of [['malformed', 'abc123'], ['hash of empty password', sha('')]]) {
    s = await startServer({ ...PROD, ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD_HASH: h });
    try {
      check(`${label}: startup log DISABLED`, /\[admin\] sign-in DISABLED:/.test(s.getLog()));
      const r = await request(s.port, 'POST', '/api/admin/login', { body: { email: EMAIL, password: label === 'malformed' ? PASSWORD : 'x' } });
      check(`${label}: login → 503`, r.status === 503, `got ${r.status}`);
    } finally { await s.stop(); }
  }

  console.log('\nB4. Production, ADMIN_EMAIL + ADMIN_PASSWORD_HASH (+ junk ADMIN_PASSWORD, as configured in Railway)');
  s = await startServer({ ...PROD, ADMIN_EMAIL: EMAIL.toUpperCase(), ADMIN_PASSWORD_HASH: HASH, ADMIN_PASSWORD: 'unused-junk-' + crypto.randomBytes(8).toString('hex') });
  try {
    const log0 = s.getLog();
    check('startup log: "[admin] sign-in enabled (sha256)"', /\[admin\] sign-in enabled \(sha256\)/.test(log0));
    let r = await request(s.port, 'POST', '/api/admin/login', { body: { email: EMAIL, password: PASSWORD } });
    const sc = setCookie(r);
    check('correct credentials → 200', r.status === 200, `got ${r.status}`);
    check('cookie HttpOnly', /HttpOnly/i.test(sc));
    check('cookie Secure (production)', /;\s*Secure/i.test(sc));
    check('cookie SameSite=Strict', /SameSite=Strict/i.test(sc));
    check('cookie Path=/ and Max-Age=28800', /Path=\//.test(sc) && /Max-Age=28800/.test(sc));
    const token = (sc.match(/admin_session=([^;]+)/) || [])[1] || '';
    check('session token is 256-bit base64url', /^[A-Za-z0-9_-]{43}$/.test(token), token.length);
    check('login response no-store', /no-store/.test(r.headers['cache-control'] || ''));
    const cookie = `admin_session=${token}`;
    r = await request(s.port, 'GET', '/api/admin/posts', { cookie });
    check('session works on /api/admin/posts → 200', r.status === 200, `got ${r.status}`);
    r = await request(s.port, 'GET', '/admin', { cookie });
    check('/admin dashboard renders with session', r.status === 200 && !/Admin login/.test(r.text));
    r = await request(s.port, 'POST', '/api/admin/login', { body: { email: ` ${EMAIL.toUpperCase()} `, password: PASSWORD } });
    check('email is case-insensitive → 200', r.status === 200, `got ${r.status}`);
    for (const [label, body] of [['wrong password', { email: EMAIL, password: PASSWORD + '!' }], ['wrong email', { email: 'x' + EMAIL, password: PASSWORD }], ['hash as password', { email: EMAIL, password: HASH }], ['junk ADMIN_PASSWORD value is not a password', { email: EMAIL, password: 'unused-junk-' }]]) {
      r = await request(s.port, 'POST', '/api/admin/login', { body, ip: '198.51.100.20' });
      check(`${label} → 401`, r.status === 401 && !setCookie(r), `got ${r.status}`);
    }
    r = await request(s.port, 'POST', '/api/admin/login', { body: { email: EMAIL } });
    check('missing password → 400', r.status === 400, `got ${r.status}`);
    r = await request(s.port, 'POST', '/api/admin/logout', { cookie });
    const lc = setCookie(r);
    check('logout clears cookie with Secure + SameSite=Strict + HttpOnly', r.status === 200 && /Max-Age=0/.test(lc) && /Secure/i.test(lc) && /SameSite=Strict/i.test(lc) && /HttpOnly/i.test(lc));
    r = await request(s.port, 'GET', '/api/admin/posts', { cookie });
    check('session rejected after logout → 401', r.status === 401, `got ${r.status}`);
    let last;
    for (let i = 0; i < 11; i++) last = await request(s.port, 'POST', '/api/admin/login', { body: { email: EMAIL, password: 'wrong' }, ip: '198.51.100.30' });
    check('rate limit still applies (11th failure → 429)', last.status === 429 && last.headers['retry-after'] === '900', `got ${last.status}`);
    const log = s.getLog();
    check('logs never contain the email, hash or password', !log.includes(EMAIL) && !log.toLowerCase().includes(EMAIL) && !log.includes(HASH) && !log.includes(PASSWORD));
  } finally { await s.stop(); }

  console.log('\nB5. Railway-style production (RAILWAY_ENVIRONMENT, no NODE_ENV)');
  s = await startServer({ RAILWAY_ENVIRONMENT: 'production', ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD_HASH: HASH });
  try {
    const r = await request(s.port, 'POST', '/api/admin/login', { body: { email: EMAIL, password: PASSWORD } });
    check('login → 200 with Secure cookie', r.status === 200 && /Secure/i.test(setCookie(r)), `got ${r.status}`);
  } finally { await s.stop(); }

  if (PG_MODE) {
    console.log('\nB6. Development mode: skipped in Postgres mode (DATABASE_URL always means production)');
    return;
  }
  console.log('\nB6. Development (SQLite, plaintext ADMIN_PASSWORD)');
  s = await startServer({ ADMIN_EMAIL: EMAIL, ADMIN_PASSWORD: PASSWORD });
  try {
    check('startup log: enabled (plaintext-dev)', /sign-in enabled \(plaintext-dev\)/.test(s.getLog()));
    const r = await request(s.port, 'POST', '/api/admin/login', { body: { email: EMAIL, password: PASSWORD } });
    const sc = setCookie(r);
    check('login → 200', r.status === 200, `got ${r.status}`);
    check('dev cookie: HttpOnly + SameSite=Strict, no Secure (http://localhost)', /HttpOnly/i.test(sc) && /SameSite=Strict/i.test(sc) && !/Secure/i.test(sc));
  } finally { await s.stop(); }
}

// ── C. Env files, on a throwaway copy of server.js ────────────────────────
function loadCopy(dir, env) {
  const out = execFileSync(process.execPath, ['-e', `
    const a = require(${JSON.stringify(path.join(dir, 'server.js'))});
    const c = a.getAdminAuthConfig();
    process.stdout.write(JSON.stringify({ enabled: c.enabled, mode: c.mode, email: c.email, reason: c.reason }));
    process.exit(0);`], { env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_PATH: path.join(ROOT, 'node_modules'), SQLITE_DB_FILE: path.join(dir, 'x.sqlite'), ...env }, cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return JSON.parse(out);
}

function partC() {
  console.log('\nC. Env files (temporary copy of server.js)');
  const dir = fs.mkdtempSync(path.join(TMP, 'envfiles-'));
  fs.copyFileSync(path.join(ROOT, 'server.js'), path.join(dir, 'server.js'));
  fs.writeFileSync(path.join(dir, '.env.example'), `ADMIN_EMAIL=${EMAIL}\nADMIN_PASSWORD=${PASSWORD}\nADMIN_PASSWORD_HASH=${HASH}\n`);
  let c = loadCopy(dir, {});
  check('dev: credentials only in .env.example → NOT loaded (disabled)', !c.enabled && /ADMIN_EMAIL is not set/.test(c.reason), JSON.stringify(c));
  c = loadCopy(dir, { NODE_ENV: 'production' });
  check('production: credentials only in .env.example → NOT loaded (disabled)', !c.enabled, JSON.stringify(c));
  fs.writeFileSync(path.join(dir, '.env'), `ADMIN_EMAIL=dev-${EMAIL}\nADMIN_PASSWORD=local-dev-pass\n`);
  c = loadCopy(dir, {});
  check('dev: .env is loaded (local development still works)', c.enabled && c.mode === 'plaintext-dev' && c.email === `dev-${EMAIL}`, JSON.stringify(c));
  fs.writeFileSync(path.join(dir, '.env'), `ADMIN_EMAIL=${EMAIL}\nADMIN_PASSWORD_HASH=${HASH}\n`);
  c = loadCopy(dir, { RAILWAY_ENVIRONMENT: 'production' });
  check('Railway: .env is ignored', !c.enabled && /ADMIN_EMAIL is not set/.test(c.reason), JSON.stringify(c));
  c = loadCopy(dir, { NODE_ENV: 'production' });
  check('NODE_ENV=production: .env is ignored', !c.enabled, JSON.stringify(c));
  c = loadCopy(dir, { ADMIN_EMAIL: 'env-wins@atmwithnopin.test', ADMIN_PASSWORD: 'x-dev' });
  check('dev: real environment overrides .env', c.enabled && c.email === 'env-wins@atmwithnopin.test' && c.mode === 'sha256', JSON.stringify(c));
}

(async () => {
  console.log(`Admin auth smoke (${PG_MODE ? `Postgres ${dbInfo.database}` : 'SQLite'})`);
  try {
    partA();
    await partB();
    partC();
  } catch (err) {
    fail++;
    console.error('Unexpected error:', err);
  } finally {
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
