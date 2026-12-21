/*
 * CI-only HTTP(S) server timeouts for the synthetic acceptance server
 * (mobile/scripts/ci-synthetic-server.cjs). Never used by server.js in production.
 *
 * Why: the XCUITest runner's URLSession keeps HTTPS connections to the CI server
 * alive between scenarios, and some gaps (waiting for the app to settle) are
 * longer than Node's default 5 s keepAliveTimeout. Node then closes the idle
 * socket just as URLSession reuses it, and the request fails with
 * NSURLErrorDomain -1005 "The network connection was lost" (run 50908634372).
 *
 * Node requires headersTimeout <= requestTimeout. headersTimeout is set above
 * keepAliveTimeout so a request that starts arriving on an idle socket just
 * before it times out is still read.
 */
const CI_KEEP_ALIVE_TIMEOUT_MS = 120_000;
const CI_HEADERS_TIMEOUT_MS = 125_000;
const CI_REQUEST_TIMEOUT_MS = 300_000; // Node's default, stated explicitly

function applyCiServerTimeouts(server) {
  server.keepAliveTimeout = CI_KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = CI_HEADERS_TIMEOUT_MS;
  server.requestTimeout = CI_REQUEST_TIMEOUT_MS;
  return server;
}

module.exports = { applyCiServerTimeouts, CI_KEEP_ALIVE_TIMEOUT_MS, CI_HEADERS_TIMEOUT_MS, CI_REQUEST_TIMEOUT_MS };
