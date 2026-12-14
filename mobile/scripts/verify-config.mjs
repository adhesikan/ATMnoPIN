// Fails (exit 1) unless the synced native projects match the expected mode.
//   node scripts/verify-config.mjs [production|ci] [all|android|ios]   (defaults: production all)
// The platform argument limits which synced capacitor.config.json files are
// required (a CI job syncs one platform); committed native files are always checked.
// Run after `cap sync`. CI runs it for both platforms before building.
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.argv[2] || "production";
const platformArg = process.argv[3] || "all";
if (!["all", "android", "ios"].includes(platformArg)) {
  console.error(`Unknown platform "${platformArg}"`);
  process.exit(1);
}
const EXPECT = {
  production: { start: "https://atmwithnopin.com/", hosts: ["atmwithnopin.com", "www.atmwithnopin.com"] },
  ci: { start: "http://localhost:3000/", hosts: ["localhost"] },
}[mode];
if (!EXPECT) {
  console.error(`Unknown mode "${mode}"`);
  process.exit(1);
}

const failures = [];
const check = (ok, msg) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`);
  if (!ok) failures.push(msg);
};
const read = (rel) => readFileSync(path.join(root, rel), "utf8");

// Bundled start URL
const startCfg = read("www/start-config.js");
const m = startCfg.match(/window\.ATM_START_URL = (".*?");/);
check(m && JSON.parse(m[1]) === EXPECT.start, `www start URL is ${EXPECT.start}`);
check(!/ATM_START_URL[\s\S]*ATM_START_URL/.test(startCfg), "start-config.js sets the URL once");

// Synced Capacitor configs (both platforms)
const synced = [
  ["android", "android/app/src/main/assets/capacitor.config.json"],
  ["ios", "ios/App/App/capacitor.config.json"],
];
for (const [platform, rel] of synced.filter(([p]) => platformArg === "all" || p === platformArg)) {
  if (!existsSync(path.join(root, rel))) {
    check(false, `${platform}: ${rel} exists (run cap sync)`);
    continue;
  }
  const c = JSON.parse(read(rel));
  const s = c.server || {};
  check(c.appId === "com.atmwithnopin.app", `${platform}: appId com.atmwithnopin.app`);
  check(c.appName === "ATM with No PIN", `${platform}: appName "ATM with No PIN"`);
  check(!("url" in s), `${platform}: no server.url`);
  check(!s.cleartext, `${platform}: server.cleartext not enabled`);
  check(
    JSON.stringify(s.allowNavigation) === JSON.stringify(EXPECT.hosts),
    `${platform}: allowNavigation is exactly ${EXPECT.hosts.join(", ")}`
  );
  check(!(s.allowNavigation || []).some((h) => h.includes("*")), `${platform}: no wildcard hosts`);
  check(s.errorPath === "offline.html", `${platform}: errorPath offline.html`);
  check(s.androidScheme === "https", `${platform}: androidScheme https`);
  check(/^ATMwithNoPINApp\/\d/.test(c.appendUserAgent || ""), `${platform}: UA marker ATMwithNoPINApp/`);
  check(c.android?.allowMixedContent === false, `${platform}: mixed content disabled`);
  check(c.plugins?.CapacitorHttp?.enabled === false, `${platform}: CapacitorHttp disabled`);
  check(c.plugins?.CapacitorCookies?.enabled === false, `${platform}: CapacitorCookies disabled`);
  if (existsSync(path.join(root, path.dirname(rel), "public/start-config.js"))) {
    const copied = read(path.join(path.dirname(rel), "public/start-config.js"));
    check(copied === startCfg, `${platform}: copied web assets match www/`);
  }
}

// Android manifest hardening
const manifest = read("android/app/src/main/AndroidManifest.xml");
check(/android:usesCleartextTraffic="false"/.test(manifest), "android: usesCleartextTraffic=false");
check(/android:allowBackup="false"/.test(manifest), "android: allowBackup=false");
check(/networkSecurityConfig="@xml\/network_security_config"/.test(manifest), "android: network security config set");
const nsc = read("android/app/src/main/res/xml/network_security_config.xml");
check(/cleartextTrafficPermitted="false"/.test(nsc) && !/cleartextTrafficPermitted="true"/.test(nsc), "android: NSC forbids cleartext");
check(!/src="user"/.test(nsc), "android: NSC does not trust user CAs");

// iOS plist hardening
const plist = read("ios/App/App/Info.plist");
check(!/NSAllowsArbitraryLoads/.test(plist), "ios: no NSAllowsArbitraryLoads");
if (mode === "production") {
  check(!/NSAllowsLocalNetworking/.test(plist), "ios: no NSAllowsLocalNetworking in production");
}
check(existsSync(path.join(root, "ios/App/App/PrivacyInfo.xcprivacy")), "ios: PrivacyInfo.xcprivacy present");
check(/PrivacyInfo\.xcprivacy in Resources/.test(read("ios/App/App.xcodeproj/project.pbxproj")), "ios: privacy manifest bundled");
check(/NSCameraUsageDescription/.test(plist), "ios: camera usage description present");

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed (${mode}).`);
  process.exit(1);
}
console.log(`\nAll mobile config checks passed (${mode}).`);
