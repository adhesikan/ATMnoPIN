// Bundled launcher: hands the WebView to the live site (start-config.js sets the
// mode's HTTPS URL). replace() keeps the launcher out of history, so Android back
// from the home page leaves the app instead of looping back here.
(function () {
  var url = window.ATM_START_URL;
  if (!url) { document.getElementById('status').textContent = 'App configuration missing.'; return; }
  if (navigator.onLine === false) { location.replace('offline.html'); return; }
  location.replace(url);
})();
