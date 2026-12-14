/*
 * app-shell.js: native app layer for the ATM with No PIN iOS/Android apps
 * (mobile/, Capacitor 9). Loaded on every page; does nothing on the web.
 *
 * In the app, atmwithnopin.com pages run in the WebView with Capacitor's
 * injected bridge (window.Capacitor). There is no bundler, so plugins are
 * called through Capacitor.nativePromise(plugin, method, options). The native
 * side only answers https://atmwithnopin.com (server.allowNavigation) and the
 * bundled launcher, and only the Share and App plugins are installed.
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

    // Android back: go back in the WebView; on the first page, leave the app like
    // any other Android app (Capacitor's default would do nothing there).
    // Listeners are cleared on every page load, so this registers once per page.
    if (C.getPlatform && C.getPlatform() === 'android' && C.addListener) {
      C.addListener('App', 'backButton', function (ev) {
        if (ev && ev.canGoBack) history.back();
        else C.nativePromise('App', 'minimizeApp', {}).catch(function () {});
      });
    }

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
