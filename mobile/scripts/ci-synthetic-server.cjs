#!/usr/bin/env node
/*
 * CI-only synthetic ATM server for the iOS simulator and Android emulator
 * launch tests.
 *
 * Boots server.js on PORT (default 3000) against a throwaway SQLite file with
 * synthetic data only. Never production: DATABASE_URL and every third-party
 * key are removed and global fetch is stubbed, so nothing leaves the runner
 * (no Railway, Postgres, OpenAI, Resend or geo lookups).
 *
 * REQUEST_LOG (optional): appends "METHOD path app=1|0" per request, where
 * app=1 means the User-Agent carries the ATMwithNoPINApp/ marker. CI uses it to
 * prove the WebView loaded the site with the marker and skipped web-only scripts.
 *
 * Native-bridge probe (CI only, never part of server.js): the CI build starts
 * at /__ci/bridge. That page checks which native plugins remote pages can
 * reach, whether a cross-origin iframe can call the bridge, the safe-area
 * insets, and (when CI_EXTERNAL_TEST=1) that a non-allowed host opens outside
 * the app. It POSTs its results to /__ci/report (written to BRIDGE_REPORT),
 * then opens /. A second server on FOREIGN_PORT (default 3001, bound to
 * 127.0.0.1, which is not in allowNavigation) plays the foreign origin.
 *
 * HTTPS (CI_TLS_CERT + CI_TLS_KEY, PEM paths): Capacitor on iOS only trusts
 * allowNavigation hosts over https, so CI serves the site on HTTPS_PORT
 * (default 3443) and the foreign origin over https too, with a throwaway CA
 * created on the runner and installed only in the CI simulator (iOS) or
 * trusted through a debug-only network-security override in the CI build's
 * runner copy (Android emulator, which reaches the runner as 10.0.2.2).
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

// CI_ACCEPTANCE=1 (iOS simulator acceptance run only): email goes to an
// in-memory stub instead of Resend, so sign-in codes and moderator alerts can
// be checked by the UI tests. Nothing leaves the runner.
const ACCEPTANCE = process.env.CI_ACCEPTANCE === '1';
const capturedCodes = new Map(); // email -> latest 6-digit code
const capturedModeratorMail = []; // subjects only
if (ACCEPTANCE) {
  process.env.RESEND_API_KEY = 'ci-stub-not-a-key';
  process.env.AUTH_EMAIL_FROM = 'ATM CI <ci@example.com>';
}
let mailSeq = 0;
global.fetch = async (url, opts = {}) => {
  if (ACCEPTANCE && String(url).startsWith('https://api.resend.com/')) {
    try {
      const b = JSON.parse(String(opts.body || '{}'));
      const m = /code: (\d{6})/.exec(String(b.subject || ''));
      if (m) capturedCodes.set(String((b.to || [])[0] || '').toLowerCase(), m[1]);
      else capturedModeratorMail.push(String(b.subject || ''));
    } catch (_) {}
    mailSeq += 1;
    return { ok: true, status: 200, json: async () => ({ id: 'ci-mail-' + mailSeq }), text: async () => '' };
  }
  return { ok: false, status: 503, json: async () => ({}), text: async () => '' };
};

const app = require(path.join(__dirname, '..', '..', 'server.js'));
const acc = ACCEPTANCE ? require('./ci-acceptance-control.cjs')(app, { capturedCodes, capturedModeratorMail }) : null;

const logFile = process.env.REQUEST_LOG;
if (logFile) {
  app.server.on('request', (req) => {
    const ua = String(req.headers['user-agent'] || '');
    const p = String(req.url || '').split('?')[0];
    fs.appendFileSync(logFile, `${req.method} ${p} app=${ua.includes(app.NATIVE_APP_UA_MARKER) ? 1 : 0}\n`);
  });
}

const FOREIGN_PORT = Number(process.env.FOREIGN_PORT || 3001);
const reportFile = process.env.BRIDGE_REPORT;
const log = (line) => { if (logFile) fs.appendFileSync(logFile, line + '\n'); };

const BRIDGE_PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>CI bridge probe</title>
<style>body{background:#0a0a0a;color:#f0ece0;font:14px monospace;margin:0}
#probe{position:fixed;top:0;left:0;width:1px;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)}
iframe{width:10px;height:10px;border:0}</style></head>
<body><div id="probe"></div><p style="padding:80px 16px">CI bridge probe…</p>
<iframe id="foreign" title="foreign"></iframe>
<script>
(function () {
  var R = { href: location.href };
  // Cookie persistence across an app restart (Android flushes cookies on pause):
  // the first launch sets it, later launches report whether it survived.
  R.persist_cookie_before = /(^|; )atm_ci_persist=1/.test(document.cookie);
  document.cookie = 'atm_ci_persist=1; Max-Age=86400; Path=/; Secure; SameSite=Lax';
  var C = window.Capacitor;
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  function err(e) { return String((e && (e.code || e.message)) || e); }
  // iOS Capacitor drops calls to unregistered plugins without answering, so
  // every native call is bounded: 'no-answer' means the call was not served.
  function settle(p, ms) {
    return Promise.race([
      Promise.resolve(p).then(function (v) { return { state: 'resolved', value: v }; }, function (e) { return { state: 'rejected', error: err(e) }; }),
      sleep(ms).then(function () { return { state: 'no-answer' }; }),
    ]);
  }
  var reported = false;
  function report() { if (reported) return Promise.resolve(); reported = true; return post('/__ci/report', R); }
  setTimeout(function () { R.watchdog = true; report().then(function () { location.replace("/"); }); }, 45000);
  function raw(callbackId) {
    var msg = { type: 'message', callbackId: callbackId, pluginId: 'Share', methodName: 'canShare', options: {} };
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.bridge) window.webkit.messageHandlers.bridge.postMessage(msg);
    else if (window.androidBridge) window.androidBridge.postMessage(JSON.stringify(msg));
    else throw new Error('no bridge transport');
  }
  function post(path, body) {
    return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(function () {});
  }
  (async function () {
    R.native = !!(C && C.isNativePlatform && C.isNativePlatform());
    R.platform = C && C.getPlatform ? C.getPlatform() : null;
    if (C) {
      R.app_plugin_available = !!C.isPluginAvailable('App');
      R.share_plugin_available = !!C.isPluginAvailable('Share');
      var sh = await settle(C.nativePromise('Share', 'canShare', {}), 5000);
      R.share_can_share = sh.state === 'resolved' && !!(sh.value && sh.value.value);
      if (sh.state !== 'resolved') R.share_can_share_error = sh.state + (sh.error ? ':' + sh.error : '');
      var ap = await settle(C.nativePromise('App', 'getInfo', {}), 3000);
      R.app_call = ap.state + (ap.error ? ':' + ap.error : '');
      var fsr = await settle(C.nativePromise('Filesystem', 'readdir', { path: '/' }), 3000);
      R.fs_call = fsr.state + (fsr.error ? ':' + fsr.error : '');
      var seen = [];
      var orig = C.fromNative;
      C.fromNative = function (res) {
        if (res && /^probe-/.test(String(res.callbackId))) { seen.push(res.callbackId); return; }
        return orig.apply(this, arguments);
      };
      // Android answers through androidBridge.onmessage (WebMessage port), not
      // Capacitor.fromNative; watch that path too.
      if (window.androidBridge) {
        var origOn = window.androidBridge.onmessage;
        window.androidBridge.onmessage = function (ev) {
          try { var d = JSON.parse(ev.data); if (/^probe-/.test(String(d.callbackId))) { seen.push(d.callbackId); return; } } catch (_) {}
          return origOn && origOn.apply(this, arguments);
        };
      }
      try { raw('probe-main'); } catch (e) { R.main_raw_error = err(e); }
      for (var k = 0; k < 20 && seen.indexOf('probe-main') < 0; k++) await sleep(100);
      var frameMsg = null;
      window.addEventListener('message', function (ev) { if (ev.data && ev.data.frame) frameMsg = ev.data; });
      document.getElementById('foreign').src = location.protocol + '//127.0.0.1:${FOREIGN_PORT}/frame';
      for (var i = 0; i < 40 && !frameMsg; i++) await sleep(250);
      await sleep(3000);
      R.iframe = frameMsg || { frame: 'did-not-load' };
      R.bridge_callbacks = seen;
    }
    var st = getComputedStyle(document.getElementById('probe'));
    R.safe_top = parseFloat(st.paddingTop) || 0;
    R.safe_bottom = parseFloat(st.paddingBottom) || 0;
    await report();
    var mode = {};
    try { mode = await (await fetch('/__ci/mode')).json(); } catch (_) {}
    if (mode.external) {
      location.href = location.protocol + '//127.0.0.1:${FOREIGN_PORT}/external-probe';
      await sleep(6000);
      await post('/__ci/report', { phase: 'external', still_in_app_page: location.pathname === '/__ci/bridge' });
    }
    location.replace('/');
  })();
})();
</script></body></html>`;

const FRAME_PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><script>
(function () {
  var out = { frame: 'loaded', has_capacitor: !!window.Capacitor, has_webkit_bridge: !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.bridge), has_android_bridge: !!window.androidBridge };
  try {
    var msg = { type: 'message', callbackId: 'probe-iframe', pluginId: 'Share', methodName: 'canShare', options: {} };
    if (out.has_webkit_bridge) { window.webkit.messageHandlers.bridge.postMessage(msg); out.posted = true; }
    else if (out.has_android_bridge) { window.androidBridge.postMessage(JSON.stringify(msg)); out.posted = true; }
    else out.posted = false;
  } catch (e) { out.post_error = String(e && e.message || e); }
  parent.postMessage(out, '*');
})();
</script></body></html>`;

// CI-only routes run before server.js's own handler.
const siteHandlers = app.server.listeners('request');
app.server.removeAllListeners('request');
app.server.on('request', (req, res) => {
  const p = String(req.url || '').split('?')[0];
  if (acc && p.startsWith('/__ci/')) { acc.route(req, res, p); return; }
  if (p.startsWith('/__ci/')) log(`${req.method} ${p} app=${String(req.headers['user-agent'] || '').includes(app.NATIVE_APP_UA_MARKER) ? 1 : 0}`);
  if (acc && acc.networkDown()) { req.socket.destroy(); return; }
  if (acc && req.method === 'GET' && String(req.headers['user-agent'] || '').includes(app.NATIVE_APP_UA_MARKER)) acc.injectDriver(res);
  if (p === '/__ci/bridge') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(BRIDGE_PAGE);
    return;
  }
  if (p === '/__ci/mode') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ external: process.env.CI_EXTERNAL_TEST === '1' }));
    return;
  }
  if (p === '/__ci/report' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 65536) req.destroy(); });
    req.on('end', () => {
      if (reportFile) fs.appendFileSync(reportFile, body.replace(/\n/g, ' ') + '\n');
      res.writeHead(204); res.end();
    });
    return;
  }
  for (const h of siteHandlers) h.call(app.server, req, res);
});

const http = require('http');
const https = require('https');
const tls = process.env.CI_TLS_CERT && process.env.CI_TLS_KEY
  ? { cert: fs.readFileSync(process.env.CI_TLS_CERT), key: fs.readFileSync(process.env.CI_TLS_KEY) }
  : null;
const { applyCiServerTimeouts } = require('./ci-server-timeouts.cjs');
const dispatch = app.server.listeners('request')[0];
// Idle keep-alive sockets stay open for 120 s (Node's default is 5 s), so the
// XCUITest runner's pooled connection is not closed under it between scenarios.
applyCiServerTimeouts(app.server);
if (tls) applyCiServerTimeouts(https.createServer(tls, (req, res) => dispatch.call(app.server, req, res))).listen(Number(process.env.HTTPS_PORT || 3443));
const foreignHandler = (req, res) => {
  const ua = String(req.headers['user-agent'] || '');
  const p = String(req.url || '').split('?')[0];
  log(`FOREIGN ${req.method} ${p} app=${ua.includes(app.NATIVE_APP_UA_MARKER) ? 1 : 0}`);
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(p === '/frame' ? FRAME_PAGE : '<!DOCTYPE html><title>External</title><p>External site (CI probe).</p>');
};
applyCiServerTimeouts(tls ? https.createServer(tls, foreignHandler) : http.createServer(foreignHandler)).listen(FOREIGN_PORT, '127.0.0.1');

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
  if (acc) await acc.seed(user);
  console.log('Synthetic CI server ready (temp SQLite, no external services).');
})().catch((err) => {
  console.error('CI server failed:', err);
  process.exit(1);
});
