#!/usr/bin/env node
/*
 * Regression check for the CI control-connection keep-alive race
 * (run 50908634372, NAV-1: URLSession -1005 after ~15 s idle).
 *
 * Deterministic: it doesn't try to win the race. It shows the conditions for it:
 *  1. With Node's defaults, a server closes an idle keep-alive socket after
 *     about 5 s, so a client that comes back after IDLE_MS finds its pooled
 *     socket gone (the condition for -1005).
 *  2. With applyCiServerTimeouts(), the same socket stays open and the second
 *     request reuses it.
 *
 * Usage: node mobile/scripts/ci-keepalive-check.cjs   (about 15 s; exit 0 = pass)
 */
const http = require('http');
const assert = require('assert');
const { applyCiServerTimeouts, CI_KEEP_ALIVE_TIMEOUT_MS, CI_HEADERS_TIMEOUT_MS, CI_REQUEST_TIMEOUT_MS } = require('./ci-server-timeouts.cjs');

const IDLE_MS = 6500; // longer than Node's 5 s default keepAliveTimeout

async function trial(configure) {
  let serverSocketsClosed = 0;
  const server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); });
  server.on('connection', (s) => s.on('close', () => { serverSocketsClosed++; }));
  if (configure) configure(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const port = server.address().port;
  const get = () => new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', agent }, (res) => {
      res.resume(); res.on('end', () => resolve(req.reusedSocket));
    });
    req.on('error', reject);
  });
  await get();
  await new Promise((r) => setTimeout(r, IDLE_MS));
  const closedDuringIdle = serverSocketsClosed;
  const reused = await get();
  agent.destroy();
  await new Promise((r) => server.close(r));
  return { closedDuringIdle, reused };
}

(async () => {
  const defaults = await trial(null);
  console.log(`Node defaults: server closed ${defaults.closedDuringIdle} idle socket(s) during ${IDLE_MS} ms; 2nd request reused socket: ${defaults.reused}`);
  assert.strictEqual(defaults.closedDuringIdle, 1, 'expected the default 5 s keepAliveTimeout to close the idle socket (the -1005 condition)');
  assert.strictEqual(defaults.reused, false);

  const ci = await trial(applyCiServerTimeouts);
  console.log(`CI timeouts:   server closed ${ci.closedDuringIdle} idle socket(s) during ${IDLE_MS} ms; 2nd request reused socket: ${ci.reused}`);
  assert.strictEqual(ci.closedDuringIdle, 0, 'CI server closed an idle keep-alive socket within the test idle gap');
  assert.strictEqual(ci.reused, true, 'second request did not reuse the kept-alive socket');

  assert.ok(CI_HEADERS_TIMEOUT_MS > CI_KEEP_ALIVE_TIMEOUT_MS, 'headersTimeout must exceed keepAliveTimeout');
  assert.ok(CI_HEADERS_TIMEOUT_MS <= CI_REQUEST_TIMEOUT_MS, 'Node requires headersTimeout <= requestTimeout');
  console.log('keep-alive check passed');
})().catch((e) => { console.error('keep-alive check FAILED:', e.message); process.exit(1); });
