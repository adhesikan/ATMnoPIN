# Device testing: ATM with No PIN apps

**Before the mobile server changes are deployed**, the apps open the live site without them (no in-app exclusions, no Terms re-acceptance, no reports/blocks, no account deletion). Test after the feature branch is deployed, or expect those items to fail.

The apps open the **live production site**. Use only your own real account, and delete anything you post while testing (admin → Fish Tank / Rail, or from your own account).

## Getting a build

| Platform | Build | How to install | Available |
|---|---|---|---|
| Android | `atmwithnopin-release-ci-signed.apk` (artifact `atmwithnopin-android-release-ci-signed` of the "Mobile native build" run) | Phone: Settings → allow installing unknown apps for your browser/Files, open the APK. Or `adb install -r atmwithnopin-release-ci-signed.apk` | **Now.** Release build (R8, not debuggable), signed with a throwaway CI key: fine for testing, can't be updated from Play later (uninstall it first) |
| Android | `app-debug.apk` (artifact `atmwithnopin-android-debug-apk`) | same | Now. Debuggable (Chrome → `chrome://inspect` shows the WebView) |
| Android | Play internal testing | opt-in link | After the Play account + upload key exist ([STORE-RELEASE.md](STORE-RELEASE.md)) |
| iPhone | TestFlight | TestFlight app | **Blocked: needs the Apple Developer account.** No iPhone build can be installed without Apple signing; the CI simulator build only runs in Xcode 27's simulator |

Artifacts are kept 14 days; re-run **Actions → Mobile native build → Run workflow** (branch `feature/mobile-phase1`, or `main` after the merge) for fresh ones.

## Checklist (both platforms; tick each, note the device and OS version)

**Launch and navigation**
- [ ] Cold start shows the branded launcher, then the homepage (`www.atmwithnopin.com`) within a few seconds.
- [ ] Safe areas: nothing hidden under the notch / Dynamic Island / status bar or the home indicator; rotate to landscape and back.
- [ ] Menu, Stories, Chronicles, Poker Wildlife, Fish Tank, The Rail, Shop open inside the app.
- [ ] External links (X, YouTube, TikTok, the merch store, `mailto:`) open in the browser / mail app, not inside the app.
- [ ] A YouTube embed in a Chronicle plays inline.
- [ ] Android back: goes back through pages; on the first page it leaves the app. iOS: swipe from the left edge goes back.
- [ ] `/chat.html` and `/admin` are not reachable (404 "not available in the app").

**Account**
- [ ] Sign In → email → code from your inbox → signed in. Close the app fully (swipe away), reopen: **still signed in**.
- [ ] New account: @username + display name + the 21+/Terms checkbox (required).
- [ ] Existing account: the updated Terms prompt appears before your first post.
- [ ] Create My ATM → AI profile: the OpenAI consent checkbox is required; KEEP IT / REGENERATE / EDIT; the profile goes live; "Report" next to the AI result works.
- [ ] Photo upload on your profile: camera (iOS asks for camera permission once) and photo library.

**Fish Tank (UGC safety, what App Review checks)**
- [ ] Post, reply, like. A post with a blocked word is refused.
- [ ] ⋯ → Report on someone else's post and reply; ⋯ → Block, their posts disappear; My ATM → Blocked accounts → Unblock.
- [ ] "Report this profile" on a player page.
- [ ] Share (Chronicle, species, profile, post) opens the native share sheet with a `https://www.atmwithnopin.com/...` link.

**Offline**
- [ ] Airplane mode, then open the app: "THE TABLE IS ON A BREAK" screen. Turn the network back on and tap retry (or wait): the site loads.

**Account deletion** (use a second, throwaway email account)
- [ ] My ATM → Delete my account → confirm: signed out; signing in with that email creates a fresh empty account.

**Privacy**
- [ ] No tracking prompt, no ads. (Analytics never run in the app; nothing to see.)

## Reporting a problem

Note the platform, device, OS version, build (artifact name and run number), the page URL and a screenshot. For Android WebView issues, the debug APK + `chrome://inspect` shows console errors.
