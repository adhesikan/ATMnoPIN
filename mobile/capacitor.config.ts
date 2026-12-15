import type { CapacitorConfig } from "@capacitor/cli";

/**
 * ATM with No PIN: iOS/Android shell for the server-rendered atmwithnopin.com.
 *
 * Architecture (checked against the Capacitor 9.2 native sources, see
 * docs/mobile/ARCHITECTURE.md):
 * - `server.url` is NOT set. The app's own origin serves the bundled `www/`
 *   (launcher + offline screen); the launcher then navigates the WebView to the
 *   live site over HTTPS.
 * - `server.allowNavigation` lists the only hosts the WebView may load. Any other
 *   link opens in the system browser. Capacitor 9 answers native-bridge calls only
 *   from the bundled origin and from these hosts over https (iOS
 *   WebViewDelegationHandler.isTrusted, Android Bridge allowed-origin rules).
 * - `server.errorPath` shows the bundled offline screen when a page can't load.
 * - `appendUserAgent` lets the server tailor presentation (no analytics, no chat
 *   or admin in-app). It is never used for authorization.
 *
 * Modes (ATM_MOBILE_MODE):
 * - production (default): https://www.atmwithnopin.com (the bare domain only
 *   redirects over http; its HTTPS does not answer)
 * - ci: a local synthetic server on the build runner (https://localhost:3443,
 *   throwaway CA trusted only by the CI simulator).
 *   Never points at production; the CI workflow refuses any other combination.
 */
const mode = process.env.ATM_MOBILE_MODE === "ci" ? "ci" : "production";

const ALLOWED_HOSTS: Record<typeof mode, string[]> = {
  production: ["atmwithnopin.com", "www.atmwithnopin.com"],
  ci: ["localhost"],
};

const config: CapacitorConfig = {
  appId: "com.atmwithnopin.app",
  appName: "ATM with No PIN",
  webDir: "www",
  appendUserAgent: "ATMwithNoPINApp/1.0",
  backgroundColor: "#0a0a0a",
  server: {
    androidScheme: "https",
    allowNavigation: ALLOWED_HOSTS[mode],
    errorPath: "offline.html",
  },
  ios: {
    contentInset: "never",
    // Pages handle safe areas themselves (viewport-fit=cover + env() insets, set
    // by the site's in-app head snippet).
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
  },
  plugins: {
    SystemBars: {
      // Chromium >= 140 honours the page's viewport-fit; older WebViews get padding.
      insetsHandling: "native",
      style: "DARK",
    },
    CapacitorHttp: { enabled: false },
    CapacitorCookies: { enabled: false },
  },
};

export default config;
