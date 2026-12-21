#!/usr/bin/env node
/*
 * Security hotfix regression test: static-file allowlist, admin login rate
 * limiting, constant-time admin checks and an empty, never-loaded .env.example.
 *
 * Self-contained: loads server.js as a module against a throwaway SQLite
 * database, listens on an ephemeral port and sends raw HTTP requests (paths
 * are sent byte-for-byte, so traversal payloads are not normalised by the
 * client). Global fetch is stubbed. Never touches production or real data.
 *
 * Usage:  node scripts/smoke-security-hotfix.js     (exit 0 = all passed)
 */
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DB_FILE = path.join(os.tmpdir(), `security-hotfix-smoke-${Date.now()}.sqlite`);
const ADMIN_EMAIL = 'smoke-admin@example.com';
const ADMIN_PASSWORD = 'smoke-admin-pass-123';
process.env.SQLITE_DB_FILE = DB_FILE;
// Tests stand in for distinct clients with X-Forwarded-For (one trusted proxy).
process.env.CLIENT_IP_SOURCE = 'x-forwarded-for';
process.env.ADMIN_EMAIL = ADMIN_EMAIL;
// Postgres runs set DATABASE_URL, i.e. production mode, where only the SHA-256 hash is accepted.
process.env.ADMIN_PASSWORD_HASH = require('crypto').createHash('sha256').update(ADMIN_PASSWORD).digest('hex');
delete process.env.ADMIN_PASSWORD;
const testDb = require('./lib/test-db');
testDb.configure('security'); // SQLite by default; fresh Postgres DB when SMOKE_PG_URL is set
for (const k of ['RAILWAY_ENVIRONMENT', 'RAILWAY_PROJECT_ID', 'RAILWAY_SERVICE_ID', 'NODE_ENV', 'OPENAI_API_KEY', 'RESEND_API_KEY']) delete process.env[k];
global.fetch = async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' });

const ROOT = path.join(__dirname, '..');
const app = require(path.join(ROOT, 'server.js'));

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

let PORT = 0;
// Raw request so the path reaches the server exactly as written.
function raw(method, rawPath, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(PORT, '127.0.0.1');
    let data = '';
    const payload = body ? JSON.stringify(body) : '';
    const h = { Host: `127.0.0.1:${PORT}`, Connection: 'close', ...headers };
    if (body) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(payload); }
    sock.on('connect', () => {
      sock.write(`${method} ${rawPath} HTTP/1.1\r\n${Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n${payload}`);
    });
    sock.on('data', (c) => { data += c.toString('latin1'); });
    sock.on('end', () => {
      const status = Number((data.match(/^HTTP\/1\.1 (\d{3})/) || [])[1] || 0);
      resolve({ status, text: data });
    });
    sock.on('error', reject);
  });
}

(async () => {
  try {
    await app.initializeDatabase();
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    PORT = app.server.address().port;

    console.log('\nStatic allowlist: public files still served');
    for (const p of ['/', '/index.html', '/shop.html', '/chat.html', '/logo.png', '/logo.svg', '/favicon.ico', '/favicon-32.png', '/dhezz.jpeg', '/account-nav.js', '/visitor-tracker.js']) {
      const r = await raw('GET', p);
      check(`${p} → 200`, r.status === 200, `got ${r.status}`);
    }
    const upDir = path.join(ROOT, 'uploads');
    fs.mkdirSync(upDir, { recursive: true });
    const probe = `smoke-${Date.now()}.png`;
    fs.writeFileSync(path.join(upDir, probe), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(path.join(upDir, `${probe}.html`), '<script>x</script>');
    fs.writeFileSync(path.join(upDir, `${probe}.svg`), '<svg/>');
    try {
      check('/uploads/<file>.png → 200', (await raw('GET', `/uploads/${probe}`)).status === 200);
      check('/uploads/<file>.html → 404 (no HTML from uploads)', (await raw('GET', `/uploads/${probe}.html`)).status === 404);
      check('/uploads/<file>.svg → 404 (no SVG from uploads)', (await raw('GET', `/uploads/${probe}.svg`)).status === 404);
    } finally {
      for (const f of [probe, `${probe}.html`, `${probe}.svg`]) fs.rmSync(path.join(upDir, f), { force: true });
    }

    console.log('\nStatic allowlist: internal files never served');
    const blocked = [
      '/server.js', '/package.json', '/package-lock.json', '/.env.example', '/.env', '/.dockerignore', '/CLAUDE.md', '/README.md',
      '/data/blog-posts.sqlite', '/data/blog-posts.json', '/node_modules/pg/package.json',
      '/scripts/smoke-security-hotfix.js', '/.git/config', '/.git/HEAD', '/.DS_Store',
      '/%2e%2e/%2e%2e/etc/passwd', '/../../etc/passwd', '/..%2f..%2fetc/passwd', '/.%2e/.%2e/proc/self/environ',
      '/uploads/../server.js', '/uploads/..%2fserver.js', '/%2e%65nv.example', '/server.js%00.png',
      '/data%2fblog-posts.json', '/SERVER.JS', '/server.js/', '/index.html/../server.js',
    ];
    for (const p of blocked) {
      const r = await raw('GET', p);
      const leaked = /require\(|"dependencies"|ADMIN_EMAIL=|SQLite format|root:x:|\[core\]/.test(r.text);
      check(`${p} → not served`, r.status !== 200 && !leaked, `got ${r.status}${leaked ? ' (content leaked)' : ''}`);
    }
    check('isPublicStaticPath rejects backslashes', app.isPublicStaticPath('/..\\server.js') === false);
    check('isPublicStaticPath rejects nested paths', app.isPublicStaticPath('/data/x.png') === false);

    console.log('\nAdmin login');
    const login = (email, password, ip) => raw('POST', '/api/admin/login', { body: { email, password }, headers: { 'X-Forwarded-For': ip } });
    let r = await login(ADMIN_EMAIL, ADMIN_PASSWORD, '10.0.0.1');
    check('correct credentials → 200 + admin_session cookie', r.status === 200 && /admin_session=/.test(r.text), `got ${r.status}`);
    r = await login(ADMIN_EMAIL, 'wrong-password', '10.0.0.2');
    check('wrong password → 401', r.status === 401);
    r = await login('someone@example.com', ADMIN_PASSWORD, '10.0.0.2');
    check('wrong email → 401', r.status === 401);
    r = await login(ADMIN_EMAIL, '', '10.0.0.2');
    check('missing password → 400', r.status === 400);
    for (let i = 0; i < 8; i++) await login(ADMIN_EMAIL, `bad-${i}`, '10.0.0.2');
    r = await login(ADMIN_EMAIL, ADMIN_PASSWORD, '10.0.0.2');
    check('11th attempt from the same IP → 429 (even with the right password)', r.status === 429, `got ${r.status}`);
    check('429 carries Retry-After', /Retry-After: 900/i.test(r.text));
    r = await login(ADMIN_EMAIL, ADMIN_PASSWORD, '10.0.0.3');
    check('another IP can still sign in', r.status === 200, `got ${r.status}`);
    check('successful logins are not counted as failures', r.status === 200);

    app.resetAuthRateLimits();
    for (let i = 0; i < 50; i++) await login(ADMIN_EMAIL, `spray-${i}`, `10.9.${Math.floor(i / 9)}.${i}`);
    r = await login(ADMIN_EMAIL, 'spray-x', '10.200.0.1');
    check('global cap: 51st failure from rotating IPs → 429', r.status === 429, `got ${r.status}`);
    app.resetAuthRateLimits();
    r = await login(ADMIN_EMAIL, ADMIN_PASSWORD, '10.0.0.9');
    check('limits reset (deploy/restart) → sign-in works again', r.status === 200);

    console.log('\nAdmin password check');
    check('checkPassword: right password', app.checkPassword(ADMIN_PASSWORD) === true);
    check('checkPassword: wrong password', app.checkPassword('nope') === false);
    check('checkPassword: non-string', app.checkPassword({ toString: () => ADMIN_PASSWORD }) === false);

    console.log('\nCommitted example configuration');
    const envExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
    const val = (k) => ((envExample.match(new RegExp(`^${k}=(.*)$`, 'm')) || [])[1] || '').trim();
    check('.env.example ADMIN_EMAIL is empty', val('ADMIN_EMAIL') === '');
    check('.env.example ADMIN_PASSWORD is empty', val('ADMIN_PASSWORD') === '');
    check('server.js does not load .env.example', !/loadEnvFile\([^)]*\.env\.example/.test(fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8')));
    check('.env.example has no ADMIN_PASSWORD_HASH value', val('ADMIN_PASSWORD_HASH') === '');
    check('.env.example has no real-looking mailbox', !/@(gmail|yahoo|outlook|hotmail|icloud)\./i.test(envExample));
    for (const k of ['OPENAI_API_KEY', 'RESEND_API_KEY', 'CLOUDINARY_UPLOAD_PRESET', 'DATABASE_URL']) {
      check(`.env.example ${k} is empty`, val(k) === '');
    }
  } catch (err) {
    fail++;
    console.error('Unexpected error:', err);
  } finally {
    app.server.close();
    try { fs.rmSync(DB_FILE, { force: true }); } catch {}
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
