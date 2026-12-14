#!/usr/bin/env node
/*
 * CI-only synthetic ATM server for the iOS simulator launch test.
 *
 * Boots server.js on PORT (default 3000) against a throwaway SQLite file with
 * synthetic data only. Never production: DATABASE_URL and every third-party
 * key are removed and global fetch is stubbed, so nothing leaves the runner
 * (no Railway, Postgres, OpenAI, Resend or geo lookups).
 *
 * REQUEST_LOG (optional): appends "METHOD path app=1|0" per request, where
 * app=1 means the User-Agent carries the ATMwithNoPINApp/ marker. CI uses it to
 * prove the WebView loaded the site with the marker and skipped web-only scripts.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

for (const k of Object.keys(process.env)) {
  if (/^(DATABASE_URL|RAILWAY_|OPENAI_|RESEND_|CLOUDINARY_|ADMIN_PASSWORD_HASH|AUTH_EMAIL_FROM|NODE_ENV)/.test(k)) delete process.env[k];
}
process.env.SQLITE_DB_FILE = path.join(os.tmpdir(), `atm-ci-${Date.now()}.sqlite`);
process.env.ADMIN_EMAIL = 'ci-admin@example.com';
process.env.ADMIN_PASSWORD = 'ci-only-not-a-secret';
process.env.PORT = process.env.PORT || '3000';

global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => '' });

const app = require(path.join(__dirname, '..', '..', 'server.js'));

const logFile = process.env.REQUEST_LOG;
if (logFile) {
  app.server.on('request', (req) => {
    const ua = String(req.headers['user-agent'] || '');
    const p = String(req.url || '').split('?')[0];
    fs.appendFileSync(logFile, `${req.method} ${p} app=${ua.includes(app.NATIVE_APP_UA_MARKER) ? 1 : 0}\n`);
  });
}

(async () => {
  await app.start();
  const user = await app.createUser({
    email: 'synthetic-player@example.com',
    username: 'synthetic_shark',
    display_name: 'Synthetic Shark',
    status: 'active',
    email_verified_at: new Date().toISOString(),
  });
  await app.createCommunityPost({
    userId: user.id,
    channelSlug: 'general',
    body: 'Synthetic CI post: rivered again. This account and post exist only on the build runner.',
  }).catch((err) => console.log('seed post skipped:', err.message));
  console.log('Synthetic CI server ready (temp SQLite, no external services).');
})().catch((err) => {
  console.error('CI server failed:', err);
  process.exit(1);
});
