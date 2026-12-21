/*
 * CI-only test control for the iOS simulator acceptance run
 * (CI_ACCEPTANCE=1, loaded by ci-synthetic-server.cjs). Never part of
 * server.js and never deployed: it exists only on the GitHub Actions runner,
 * against a throwaway SQLite database with synthetic accounts.
 *
 * - Injects /__ci/driver.js into HTML pages the app WebView loads. The driver
 *   reports page layout metrics (horizontal overflow, safe-area insets, content
 *   under the status bar, small form fonts that make iOS zoom) and runs
 *   JavaScript the XCUITest queues through /__ci/exec, so tests can read the
 *   page and find element positions. Taps, typing and swipes themselves are
 *   real simulator touches from XCUITest.
 * - Exposes test hooks: captured sign-in codes, reviewer account create /
 *   issue / revoke, a network switch for offline tests, moderation state, and
 *   requests as a second synthetic member for isolation checks.
 */
const http = require('http');
const crypto = require('crypto');

module.exports = function acceptanceControl(app, { capturedCodes, capturedModeratorMail }) {
  let down = false;
  let loadSeq = 0;
  const loads = [];
  let latestPage = null;
  let loadWaiters = [];
  const cmdQueue = [];
  let cmdWaiter = null; // { page, res, timer }
  const resultWaiters = new Map();
  let cmdSeq = 0;
  let sharkCookie = '';
  let aiSetupPath = '';
  let adminCookie = '';

  const DRIVER_TAG = '<script src="/__ci/driver.js"></script>';
  const DRIVER_JS = `(function () {
  if (window.__ciDriver) return;
  window.__ciDriver = true;
  var page = Math.random().toString(36).slice(2);
  function post(p, b) { return fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b), cache: 'no-store' }).catch(function () {}); }
  function vis(el) { var r = el.getBoundingClientRect(); var c = getComputedStyle(el); return r.width > 0 && r.height > 0 && c.visibility !== 'hidden' && c.display !== 'none'; }
  function name(el) { return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/)[0] : ''); }
  function metrics() {
    var de = document.documentElement, vw = window.innerWidth, vh = window.innerHeight;
    var probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:0;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom);visibility:hidden;pointer-events:none';
    document.body.appendChild(probe);
    var pc = getComputedStyle(probe), st = parseFloat(pc.paddingTop) || 0, sb = parseFloat(pc.paddingBottom) || 0;
    probe.remove();
    var all = Array.prototype.slice.call(document.querySelectorAll('body *'));
    var wide = [];
    all.forEach(function (el) {
      if (wide.length >= 6 || !vis(el)) return;
      var r = el.getBoundingClientRect();
      if (r.right <= vw + 2 && r.left >= -2) return;
      for (var a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        var o = getComputedStyle(a).overflowX;
        if (o !== 'visible') return;
        if (getComputedStyle(a).position === 'fixed' && a.getBoundingClientRect().right <= vw + 2) return;
      }
      if (getComputedStyle(el).position === 'fixed') return;
      wide.push(name(el) + ' ' + Math.round(r.left) + '..' + Math.round(r.right));
    });
    var tops = [];
    all.forEach(function (el) {
      if (!/^(a|button|h1|h2|img|input|textarea|select|summary|svg)$/i.test(el.tagName) || !vis(el)) return;
      var r = el.getBoundingClientRect();
      if (r.bottom > 0 && r.top < vh) tops.push({ top: r.top, el: name(el) });
    });
    tops.sort(function (a, b) { return a.top - b.top; });
    var under = tops.filter(function (t) { return t.top < st - 1; }).slice(0, 4).map(function (t) { return t.el + '@' + Math.round(t.top); });
    var bottomHits = [];
    all.forEach(function (el) {
      if (!/^(a|button|input|textarea)$/i.test(el.tagName) || !vis(el)) return;
      var r = el.getBoundingClientRect();
      var fixed = false;
      for (var a = el; a && a !== document.body; a = a.parentElement) { var p = getComputedStyle(a).position; if (p === 'fixed' || p === 'sticky') { fixed = true; break; } }
      if (fixed && r.bottom > vh - sb + 1 && r.top < vh) bottomHits.push(name(el));
    });
    var smallInputs = [];
    document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]), textarea, select').forEach(function (el) {
      if (vis(el) && parseFloat(getComputedStyle(el).fontSize) < 16 && smallInputs.length < 6) smallInputs.push(name(el) + ' ' + getComputedStyle(el).fontSize);
    });
    var smallTargets = 0;
    document.querySelectorAll('a, button, summary').forEach(function (el) { if (vis(el)) { var r = el.getBoundingClientRect(); if (r.height < 24 && r.width < 24) smallTargets++; } });
    return {
      vw: vw, vh: vh, safe_top: st, safe_bottom: sb,
      h_overflow: Math.max(de.scrollWidth, document.body.scrollWidth) - vw,
      wide: wide, under_status_bar: under, fixed_over_home_indicator: bottomHits.slice(0, 4),
      small_input_fonts: smallInputs, small_tap_targets: smallTargets,
      title: document.title, h1: ((document.querySelector('h1') || {}).textContent || '').trim().slice(0, 80),
      scroll_height: de.scrollHeight, has_app_shell: !!document.querySelector('script[src*="app-shell.js"]'),
      has_visitor_tracker: !!document.querySelector('script[src*="visitor-tracker"]'),
    };
  }
  window.__ci = {
    // Scrolls the first visible match into the middle of the screen and returns
    // its rect in CSS px (= points: the WebView fills the screen, no zoom).
    rect: function (sel, textMatch) {
      var els = Array.prototype.slice.call(document.querySelectorAll(sel)).filter(function (el) {
        return vis(el) && (!textMatch || (el.textContent || el.value || el.getAttribute('aria-label') || '').indexOf(textMatch) >= 0);
      });
      if (!els.length) return null;
      var el = els[0];
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      var r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, top: r.top, bottom: r.bottom, vh: window.innerHeight, vvh: window.visualViewport ? window.visualViewport.height : window.innerHeight };
    },
    metrics: metrics,
  };
  async function loop() {
    for (;;) {
      try {
        var r = await fetch('/__ci/cmd?page=' + page, { cache: 'no-store' });
        if (r.status === 200) {
          var c = await r.json();
          var out;
          try {
            var v = await (new Function('return (async function () {' + c.js + '\\n})()'))();
            out = { ok: true, value: v === undefined ? null : v };
          } catch (e) { out = { ok: false, error: String((e && e.message) || e) }; }
          await post('/__ci/result', { id: c.id, result: out });
        } else if (r.status !== 204) {
          await new Promise(function (res) { setTimeout(res, 500); });
        }
      } catch (e) { await new Promise(function (res) { setTimeout(res, 500); }); }
    }
  }
  function ready() {
    var m = {};
    try { m = metrics(); } catch (e) { m = { metrics_error: String(e && e.message || e) }; }
    m.page = page; m.path = location.pathname + location.search; m.href = location.href;
    post('/__ci/loaded', m).then(loop);
  }
  if (document.readyState === 'complete') setTimeout(ready, 400);
  else window.addEventListener('load', function () { setTimeout(ready, 400); });
})();`;

  function json(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }
  function readBody(req) {
    return new Promise((resolve) => {
      let s = '';
      req.on('data', (c) => { s += c; if (s.length > 262144) req.destroy(); });
      req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (_) { resolve({}); } });
    });
  }
  function selfRequest(method, p, body, cookie) {
    return new Promise((resolve) => {
      const data = body ? JSON.stringify(body) : null;
      const headers = { 'Content-Type': 'application/json', 'User-Agent': 'atm-ci-acceptance' };
      if (data) headers['Content-Length'] = Buffer.byteLength(data);
      if (cookie) headers.Cookie = cookie;
      const r = http.request({ host: '127.0.0.1', port: Number(process.env.PORT || 3000), method, path: p, headers }, (resp) => {
        let s = '';
        resp.on('data', (c) => { s += c; });
        resp.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (_) {} resolve({ status: resp.statusCode, headers: resp.headers, json: j, text: s }); });
      });
      r.on('error', (e) => resolve({ status: 0, error: String(e) }));
      if (data) r.write(data);
      r.end();
    });
  }

  function deliver() {
    if (!cmdWaiter || !cmdQueue.length || cmdWaiter.page !== latestPage) return;
    const w = cmdWaiter; cmdWaiter = null;
    clearTimeout(w.timer);
    json(w.res, 200, cmdQueue.shift());
  }

  function injectDriver(res) {
    const origWriteHead = res.writeHead.bind(res);
    const origEnd = res.end.bind(res);
    const chunks = [];
    let head = null;
    const toBuf = (c, enc) => (Buffer.isBuffer(c) ? c : Buffer.from(String(c), typeof enc === 'string' ? enc : 'utf8'));
    res.writeHead = (status, a, b) => { head = [status, typeof a === 'string' ? a : undefined, typeof a === 'string' ? b : a]; return res; };
    res.write = (c, enc) => { if (c != null && typeof c !== 'function') chunks.push(toBuf(c, enc)); return true; };
    res.end = (c, enc) => {
      if (c != null && typeof c !== 'function') chunks.push(toBuf(c, enc));
      let body = Buffer.concat(chunks);
      const status = head ? head[0] : res.statusCode;
      const hdrs = Object.assign({}, head && head[2] ? head[2] : {});
      let ct = String(res.getHeader('content-type') || '');
      for (const k of Object.keys(hdrs)) if (k.toLowerCase() === 'content-type') ct = String(hdrs[k]);
      if (status === 200 && /text\/html/i.test(ct)) {
        let s = body.toString('utf8');
        const i = s.lastIndexOf('</body>');
        s = i >= 0 ? s.slice(0, i) + DRIVER_TAG + s.slice(i) : s + DRIVER_TAG;
        body = Buffer.from(s, 'utf8');
      }
      for (const k of Object.keys(hdrs)) if (k.toLowerCase() === 'content-length') delete hdrs[k];
      if (res.getHeader('content-length') !== undefined) res.removeHeader('content-length');
      if (body.length || status !== 304) hdrs['Content-Length'] = body.length;
      if (head) origWriteHead(status, head[1], hdrs); else { for (const [k, v] of Object.entries(hdrs)) res.setHeader(k, v); }
      return origEnd(body);
    };
  }

  async function route(req, res, p) {
    const url = new URL(req.url, 'http://ci.local');
    const q = (k) => url.searchParams.get(k) || '';
    try {
      if (p === '/__ci/bridge') { res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' }); res.end(); return; }
      if (p === '/__ci/driver.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(DRIVER_JS);
        return;
      }
      if (p === '/__ci/loaded' && req.method === 'POST') {
        const m = await readBody(req);
        loadSeq += 1;
        m.seq = loadSeq; m.at = new Date().toISOString();
        loads.push(m);
        latestPage = m.page;
        const ws = loadWaiters; loadWaiters = [];
        for (const w of ws) w();
        json(res, 200, { ok: true });
        return;
      }
      if (p === '/__ci/loads') { json(res, 200, { loads }); return; }
      if (p === '/__ci/wait-load') {
        const after = Number(q('after') || 0);
        const prefix = q('path');
        const timeout = Math.min(Number(q('timeout') || 30000), 90000);
        const find = () => loads.find((l) => l.seq > after && (!prefix || String(l.path).startsWith(prefix)));
        const deadline = Date.now() + timeout;
        for (;;) {
          const hit = find();
          if (hit) { json(res, 200, hit); return; }
          const left = deadline - Date.now();
          if (left <= 0) { json(res, 200, { timeout: true, last: loads[loads.length - 1] || null }); return; }
          await new Promise((r) => { const t = setTimeout(r, left); loadWaiters.push(() => { clearTimeout(t); r(); }); });
        }
      }
      if (p === '/__ci/last-seq') { json(res, 200, { seq: loadSeq, last: loads[loads.length - 1] || null }); return; }
      if (p === '/__ci/cmd') {
        const page = q('page');
        if (page !== latestPage) { setTimeout(() => { res.writeHead(204); res.end(); }, 1000); return; }
        if (cmdWaiter) { clearTimeout(cmdWaiter.timer); cmdWaiter.res.writeHead(204); cmdWaiter.res.end(); }
        cmdWaiter = { page, res, timer: setTimeout(() => { if (cmdWaiter && cmdWaiter.res === res) cmdWaiter = null; res.writeHead(204); res.end(); }, 8000) };
        req.on('close', () => { if (cmdWaiter && cmdWaiter.res === res) { clearTimeout(cmdWaiter.timer); cmdWaiter = null; } });
        deliver();
        return;
      }
      if (p === '/__ci/result' && req.method === 'POST') {
        const b = await readBody(req);
        const w = resultWaiters.get(b.id);
        if (w) { resultWaiters.delete(b.id); w(b.result); }
        json(res, 200, { ok: true });
        return;
      }
      if (p === '/__ci/exec' && req.method === 'POST') {
        const b = await readBody(req);
        cmdSeq += 1;
        const id = 'c' + cmdSeq;
        const timeout = Math.min(Number(b.timeout || 20000), 60000);
        const result = await new Promise((resolve) => {
          const t = setTimeout(() => {
            resultWaiters.delete(id);
            const i = cmdQueue.findIndex((c) => c.id === id);
            if (i >= 0) cmdQueue.splice(i, 1);
            resolve({ ok: false, error: 'timeout' });
          }, timeout);
          resultWaiters.set(id, (r) => { clearTimeout(t); resolve(r); });
          cmdQueue.push({ id, js: String(b.js || '') });
          deliver();
        });
        json(res, 200, result);
        return;
      }
      if (p === '/__ci/code') { json(res, 200, { code: capturedCodes.get(q('email').toLowerCase()) || null }); return; }
      if (p === '/__ci/network' && req.method === 'POST') { const b = await readBody(req); down = !!b.down; json(res, 200, { down }); return; }
      if (p === '/__ci/reset-limits' && req.method === 'POST') { app.resetAuthRateLimits(); json(res, 200, { ok: true }); return; }
      if (p === '/__ci/reviewer' && req.method === 'POST') {
        const b = await readBody(req);
        if (b.action === 'create') { json(res, 200, { ok: true, account: await app.createReviewAccount({ email: b.email, label: 'CI acceptance reviewer' }) }); return; }
        if (b.action === 'issue') { const r = await app.issueReviewPass({ email: b.email, label: 'CI', days: 2 }); json(res, 200, { ok: true, pass: r.pass, expires_at: r.expires_at }); return; }
        if (b.action === 'revoke') { await app.revokeReviewAccount(b.email); json(res, 200, { ok: true }); return; }
        if (b.action === 'list') { json(res, 200, { ok: true, accounts: await app.listReviewAccounts() }); return; }
        json(res, 400, { error: 'unknown action' });
        return;
      }
      if (p === '/__ci/ai-setup-url') { json(res, 200, { path: aiSetupPath }); return; }
      if (p === '/__ci/state') {
        const reports = await app.listOpenContentReports(500);
        const summary = adminCookie ? await selfRequest('GET', '/api/admin/reports/summary', null, adminCookie) : null;
        json(res, 200, {
          open_reports: reports.length,
          report_targets: reports.map((r) => r.target_type),
          ai_reports: reports.filter((r) => r.target_type === 'ai_output').reduce((n, r) => n + (r.report_count || 0), 0),
          rail_reports: summary && summary.json ? summary.json.rail_reports_7d : null,
          moderator_emails: capturedModeratorMail.length,
          moderator_subjects: capturedModeratorMail.slice(-5),
        });
        return;
      }
      // Read the site as the second synthetic member (isolation checks).
      if (p === '/__ci/as-member') {
        const r = await selfRequest('GET', q('path') || '/api/community/posts', null, sharkCookie);
        json(res, 200, { status: r.status, body: r.json, text: r.json ? undefined : String(r.text || '').slice(0, 200000) });
        return;
      }
      json(res, 404, { error: 'unknown ci route' });
    } catch (err) {
      json(res, 500, { error: String((err && (err.code || err.message)) || err) });
    }
  }

  // Extra synthetic content so every major screen has something on it.
  async function seed(shark) {
    try {
      const token = app.createSessionToken();
      await app.createUserSession({ userId: shark.id, tokenHash: app.hashAuthToken(token) });
      sharkCookie = `${app.USER_SESSION_COOKIE}=${token}`;
    } catch (e) { console.log('ci seed: member session skipped:', e.message); }
    try {
      await app.createCommunityPost({ userId: shark.id, channelSlug: 'hand-talk', body: 'Synthetic hand: AK suited, three-bet, flop comes rainbow rags. Fold or float?' });
    } catch (e) { console.log('ci seed: second post skipped:', e.message); }
    try {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const editToken = crypto.randomUUID();
      await app.insertPlayerSubmissionRow({
        id, slug: 'synthetic-shark', edit_token: editToken, name: 'Synthetic Shark', nickname: 'Synthetic Shark',
        email: 'synthetic-player@example.com', city: '', favorite_casino: '', favorite_game: 'Cash games',
        playing_style: 'Aggressive (synthetic CI profile)', biggest_strength: 'Never folds the river', biggest_weakness: 'Never folds the river',
        funniest_habit: 'Counts chips out loud', tagline: 'A synthetic shark for app testing', table_reputation: 'Test fixture', bio: 'This profile exists only on the CI runner.',
        friends_opinion: '', biggest_accomplishment: '', biggest_goal: '', funny_story: '', bad_beat_story: '', social_link: '', photo_url: '',
        permission_granted: true, consent_at: now, consent_source: 'ci_synthetic', status: 'approved', approved_at: now,
        submitted_for_review: true, submitted_at: now, badge: '', badges: [], points: 0, point_log: [], featured_on_home: false,
        is_monthly_winner: false, admin_notes: '',
        // An approved AI result so AI-REPORT-1 has something to report on /profile/setup.
        ai_personality: { status: 'approved', text: 'Synthetic AI personality: plays every pot like the river owes them money. (CI fixture)', tagline: 'Synthetic CI tagline', generated_at: now },
        ai_chronicles: [], completion_score: 60, created_at: now, updated_at: now,
      });
      await app.createUserProfileLink(shark.id, id);
      aiSetupPath = '/profile/setup/' + editToken;
    } catch (e) { console.log('ci seed: profile skipped:', e.message); }
    // Publish a few seeded Poker Wildlife species and one blog post through the
    // real admin API (CI admin password from ci-synthetic-server.cjs).
    try {
      const login = await selfRequest('POST', '/api/admin/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
      const setCookie = [].concat(login.headers && login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
      if (login.status !== 200 || !setCookie) throw new Error('admin login ' + login.status);
      adminCookie = setCookie;
      // One published Rail post (admin submissions are approved directly) for RAIL-REPORT-1.
      const rail = await selfRequest('POST', '/api/rail/posts', {
        authorName: 'Synthetic Railbird', authorEmail: 'synthetic-rail@example.com', postType: 'bad_beat',
        title: 'Synthetic CI bad beat', content: 'Synthetic CI Rail post: quads lose to a straight flush. This post exists only on the build runner.',
      }, setCookie);
      console.log(`ci seed: rail post ${rail.status} ${rail.json && rail.json.status}`);
      const list = await selfRequest('GET', '/api/admin/wildlife', null, setCookie);
      const species = (list.json && (list.json.species || list.json.items || list.json)) || [];
      let n = 0;
      for (const s of Array.isArray(species) ? species.slice(0, 4) : []) {
        const r = await selfRequest('PUT', '/api/admin/wildlife/' + s.id, Object.assign({}, s, {
          status: 'published', featured: true,
          short_description: s.short_description || 'Synthetic CI description of this table archetype.',
          content: s.content || 'Synthetic CI field-guide entry.\n\n- Spotted at every table\n- Harmless in a test fixture',
        }), setCookie);
        if (r.status === 200) n++;
      }
      const post = await selfRequest('POST', '/api/admin/posts', {
        title: 'Synthetic CI session recap', excerpt: 'A synthetic blog post for app testing.',
        content: '# Session recap\n\nThis post exists only on the CI runner.\n\n- Hand one\n- Hand two', tags: ['ci'], status: 'published',
      }, setCookie);
      console.log(`ci seed: published ${n} species, blog post ${post.status}`);
    } catch (e) { console.log('ci seed: admin content skipped:', e.message); }
  }

  return { route, injectDriver, seed, networkDown: () => down };
};
