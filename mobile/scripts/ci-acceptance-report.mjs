// Builds ACCEPTANCE-REPORT.md from the iOS acceptance run's output folder
// (results.jsonl, pages.jsonl and layout.json per device). CI only.
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import path from "node:path";

const out = process.argv[2];
const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
const lines = (f) => read(f).split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const devices = (() => { try { return JSON.parse(read(path.join(out, "devices.json"))); } catch { return {}; } })();
const labels = ["large", "small"];
const names = { large: devices.large || "large", small: devices.small || "small" };
const results = Object.fromEntries(labels.map((d) => [d, lines(path.join(out, `${d}-results.jsonl`))]));
const icon = { pass: "✅ pass", fail: "❌ fail", untested: "⚪ untested" };

const order = [];
for (const d of labels) for (const r of results[d]) if (!order.find((o) => o.id === r.id)) order.push({ id: r.id, name: r.name });

const count = (s) => labels.reduce((n, d) => n + results[d].filter((r) => r.status === s).length, 0);
let md = `# iOS simulator acceptance report\n\n`;
md += `Build: unsigned ci-mode Simulator app, commit ${process.env.GITHUB_SHA || "local"}. iOS ${devices.large_runtime || devices.runtime || "?"} (large), iOS ${devices.small_runtime || "n/a"} (small). `;
md += `Server: synthetic CI server on the runner (temp SQLite, synthetic accounts, email stubbed). No production data or services.\n\n`;
md += `Devices: **${names.large}** (recent, large) and **${names.small}** (smallest supported on this runtime).\n\n`;
md += `Totals across both devices: ${count("pass")} passed, ${count("fail")} failed, ${count("untested")} untested.\n\n`;
md += `| ID | Scenario | ${names.large} | ${names.small} |\n|---|---|---|---|\n`;
for (const o of order) {
  const cell = (d) => { const r = results[d].find((x) => x.id === o.id); return r ? icon[r.status] || r.status : "not run"; };
  md += `| ${o.id} | ${o.name} | ${cell("large")} | ${cell("small")} |\n`;
}
md += `\n## Details\n\n`;
for (const d of labels) {
  md += `### ${names[d]}\n\n`;
  if (!results[d].length) md += `No results (test run did not start or crashed; see ${d}-xcodebuild.log).\n\n`;
  for (const r of results[d]) md += `- **${r.id}** ${icon[r.status] || r.status} (${r.seconds}s): ${String(r.detail).replace(/\n/g, " ")}\n`;
  md += `\n`;
}

md += `## Layout per page\n\nMeasured in the app WebView on every page load: sideways overflow, tappable content under the status bar, fixed controls over the home indicator, and form fields under 16px (iOS zooms the page when they are focused).\n\n`;
for (const d of labels) {
  const pages = lines(path.join(out, `${d}-pages.jsonl`));
  const seen = new Map();
  for (const p of pages) if (!seen.has(p.path)) seen.set(p.path, p);
  md += `### ${names[d]}\n\n| Page | Viewport | Safe area top/bottom | Sideways overflow | Under status bar | Small form fonts |\n|---|---|---|---|---|---|\n`;
  for (const [p, l] of seen) {
    md += `| ${p} | ${l.vw}×${l.vh} | ${l.safe_top}/${l.safe_bottom} | ${l.h_overflow > 1 ? `**${Math.round(l.h_overflow)}px** ${(l.wide || []).join(", ")}` : "none"} | ${(l.under_status_bar || []).join(", ") || "none"} | ${(l.small_input_fonts || []).join(", ") || "none"} |\n`;
  }
  md += `\n`;
}

md += `## Not covered by this run\n\n`;
md += [
  "Physical devices (performance, real cellular networks, notch/Dynamic Island hardware): needs TestFlight (Apple Developer membership).",
  "Real email delivery: sign-in codes and moderator alerts were captured from a stub, not sent through Resend.",
  "Production server and data: every check ran against the synthetic server on the runner.",
  "Photo upload from the camera/library (Poker Profile enrichment) and AI profile generation (OpenAI is stubbed off).",
  "Push notifications: the app has none.",
  "iPad layouts, landscape orientation, Dynamic Type at large accessibility sizes, VoiceOver.",
  "App Store review flow, signing and distribution builds.",
].map((s) => `- ${s}`).join("\n") + "\n\n";

const files = [];
const walk = (dir) => { for (const f of readdirSync(dir)) { const p = path.join(dir, f); if (statSync(p).isDirectory()) walk(p); else files.push(path.relative(out, p)); } };
if (existsSync(out)) walk(out);
const pngs = files.filter((f) => f.endsWith(".png")).sort();
const vids = files.filter((f) => f.endsWith(".mp4"));
md += `## Artifacts\n\n- Screenshots: ${pngs.length} (${labels.map((d) => `${pngs.filter((f) => f.startsWith(d + "/")).length} on ${names[d]}`).join(", ")})\n`;
md += `- Screen recording: ${vids.join(", ") || "none"}\n`;
if (process.env.JOB_STARTED_AT) {
  const mins = Math.ceil((Date.now() - Date.parse(process.env.JOB_STARTED_AT)) / 60000);
  md += `\n## Actions usage\n\nThis job: about ${mins} macOS runner minutes. The repository is public, so standard GitHub-hosted runners are not billed ($0).\n`;
}
process.stdout.write(md);
