/*
 * app-shell.js: native app layer for the ATM with No PIN iOS/Android apps
 * (mobile/, Capacitor 9). Loaded on every page; does nothing on the web.
 *
 * In the app, atmwithnopin.com pages run in the WebView with Capacitor's
 * injected bridge (window.Capacitor). There is no bundler, so plugins are
 * called through Capacitor.nativePromise(plugin, method, options). The native
 * side only answers the atmwithnopin.com hosts over https (server.allowNavigation)
 * and the bundled launcher, and Share is the only plugin installed.
 *
 * The bare domain (atmwithnopin.com) has no working HTTPS, only an http
 * redirect at the registrar. Links to it (old shares, user posts) are rewritten
 * to https://www.atmwithnopin.com before they load, so they never end on the
 * offline screen.
 *
 * Presentation only: nothing here grants access to anything. Auth and
 * authorization are the same server-side checks as on the web.
 */
(function () {
  try {
    var C = window.Capacitor;
    if (!(C && C.isNativePlatform && C.isNativePlatform())) return;

    // Web-only surfaces (the server already answers these in-app; this covers
    // pages restored from cache).
    if (/^\/(chat(\.html)?|admin)(\/|$)/.test(location.pathname)) { location.replace('/'); return; }

    // Android back is handled natively (MainActivity); no App plugin is installed.

    document.addEventListener('click', function (e) {
      var el = e.target && e.target.closest ? e.target : null;
      if (!el) return;

      // Native share sheet for [data-native-share] buttons.
      var share = el.closest('[data-native-share]');
      if (share) {
        e.preventDefault();
        var url = share.getAttribute('data-share-url') || location.href;
        if (url.charAt(0) === '/') url = location.origin + url;
        C.nativePromise('Share', 'share', {
          title: share.getAttribute('data-share-title') || document.title,
          url: url,
          dialogTitle: 'Share',
        }).catch(function () {});
        return;
      }

      // Bare-domain links → www (see header). Any scheme, any target.
      var bare = el.closest('a[href]');
      if (bare) {
        try {
          var u = new URL(bare.getAttribute('href'), location.href);
          if ((u.protocol === 'https:' || u.protocol === 'http:') && u.hostname === 'atmwithnopin.com') {
            bare.setAttribute('href', 'https://www.atmwithnopin.com' + u.pathname + u.search + u.hash);
          }
        } catch (_) {}
      }

      // Same-site links with target=_blank stay in the app. Other sites open in
      // the system browser natively (Capacitor navigation policy).
      var a = el.closest('a[target="_blank"]');
      if (a && a.href) {
        try {
          if (new URL(a.href, location.href).origin === location.origin) a.removeAttribute('target');
        } catch (_) {}
      }
    }, true);
  } catch (_) {}
})();
