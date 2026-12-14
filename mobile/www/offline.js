// Offline / load-error screen (Capacitor server.errorPath). Retries the live site
// on tap and automatically when the device comes back online.
(function () {
  var btn = document.getElementById('retry');
  function retry() {
    if (!window.ATM_START_URL) return;
    btn.disabled = true;
    btn.textContent = 'Connecting…';
    location.replace(window.ATM_START_URL);
  }
  btn.addEventListener('click', retry);
  window.addEventListener('online', retry);
})();
