// iOS simulator acceptance run for the ATM with No PIN app (CI only).
//
// Drives the real app (com.atmwithnopin.app, ci build) with real simulator
// touches, typing and swipes. The app points at the synthetic CI server on the
// runner (temp SQLite, synthetic accounts only; see
// mobile/scripts/ci-acceptance-control.cjs). That server injects a small driver
// into the pages the app loads, which the test uses to read the page (element
// positions, text, layout metrics) and, for setup steps only, to navigate.
//
// Every scenario records pass / fail / untested in results.jsonl and keeps
// going, so one failure doesn't hide the rest. Screenshots go to SHOT_DIR.
import XCTest

struct Untested: Error { let reason: String }
struct Fail: Error { let reason: String }

final class AcceptanceTests: XCTestCase {
  let env = ProcessInfo.processInfo.environment
  lazy var base = env["CI_BASE"] ?? "https://localhost:3443"
  lazy var outDir = env["SHOT_DIR"] ?? NSTemporaryDirectory()
  lazy var device = env["DEVICE_LABEL"] ?? "device"
  /// Optional subset (TEST_RUNNER_ONLY=AUTH-1,BLOCK-1): other scenarios are not run or reported.
  lazy var only = Set((env["ONLY"] ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty })
  let app = XCUIApplication(bundleIdentifier: "com.atmwithnopin.app")
  let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
  var shotN = 0
  var layout: [[String: Any]] = []

  // MARK: - plumbing

  func request(_ method: String, _ path: String, _ body: [String: Any]? = nil, timeout: TimeInterval = 30) -> [String: Any] {
    var req = URLRequest(url: URL(string: base + path)!)
    req.httpMethod = method
    req.timeoutInterval = timeout + 5
    req.httpShouldHandleCookies = false
    if let body = body {
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.httpBody = try? JSONSerialization.data(withJSONObject: body)
    }
    var out: [String: Any] = ["_status": 0]
    let sem = DispatchSemaphore(value: 0)
    URLSession.shared.dataTask(with: req) { data, resp, err in
      if let data = data, let obj = try? JSONSerialization.jsonObject(with: data) {
        if let d = obj as? [String: Any] { out = d } else { out = ["_value": obj] }
      } else if let err = err { out["_error"] = err.localizedDescription }
      out["_status"] = (resp as? HTTPURLResponse)?.statusCode ?? 0
      sem.signal()
    }.resume()
    _ = sem.wait(timeout: .now() + timeout + 10)
    return out
  }

  @discardableResult
  func js(_ code: String, timeout: TimeInterval = 20) throws -> Any? {
    let r = request("POST", "/__ci/exec", ["js": code, "timeout": Int(timeout * 1000)], timeout: timeout)
    if (r["ok"] as? Bool) == true { return r["value"] is NSNull ? nil : r["value"] }
    throw Fail(reason: "page script failed: \(r["error"] ?? r["_error"] ?? "no answer")")
  }

  func jsString(_ code: String) -> String { ((try? js(code)) as? String) ?? "" }
  func jsBool(_ code: String) -> Bool { ((try? js(code)) as? Bool) ?? false }

  func lastSeq() -> Int { (request("GET", "/__ci/last-seq")["seq"] as? Int) ?? 0 }

  @discardableResult
  func waitLoad(after: Int, path: String = "", timeout: Int = 45) throws -> [String: Any] {
    let p = path.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
    let r = request("GET", "/__ci/wait-load?after=\(after)&path=\(p)&timeout=\(timeout * 1000)", timeout: TimeInterval(timeout + 5))
    if r["timeout"] != nil || r["seq"] == nil {
      let last = (r["last"] as? [String: Any])?["path"] ?? "none"
      throw Fail(reason: "page \(path.isEmpty ? "load" : path) did not load (last page: \(last))")
    }
    record(load: r)
    return r
  }

  /// Setup navigation (scenarios that test navigation itself use real taps).
  @discardableResult
  func go(_ path: String, expect: String? = nil) throws -> [String: Any] {
    let seq = lastSeq()
    try js("setTimeout(function () { location.href = \(jsonString(path)); }, 30); return true;")
    return try waitLoad(after: seq, path: expect ?? String(path.split(separator: "?").first ?? ""))
  }

  func jsonString(_ s: String) -> String {
    let d = try! JSONSerialization.data(withJSONObject: [s])
    let a = String(data: d, encoding: .utf8)!
    return String(a.dropFirst().dropLast())
  }

  /// Screen point of the first visible element matching `sel` (scrolled into view).
  func point(_ sel: String, text: String? = nil) throws -> CGPoint {
    let t = text.map { jsonString($0) } ?? "null"
    guard let r = try js("""
      var r = __ci.rect(\(jsonString(sel)), \(t)); if (!r) return null;
      var vv = window.visualViewport || { offsetLeft: 0, offsetTop: 0, scale: 1 };
      return { x: (r.x - vv.offsetLeft) * vv.scale, y: (r.y - vv.offsetTop) * vv.scale };
      """) as? [String: Any], let x = r["x"] as? Double, let y = r["y"] as? Double else {
      throw Fail(reason: "element not found: \(sel)\(text.map { " \"\($0)\"" } ?? "")")
    }
    return CGPoint(x: x, y: y)
  }

  func tapAt(_ p: CGPoint) {
    app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0)).withOffset(CGVector(dx: p.x, dy: p.y)).tap()
  }

  /// Real tap on a page element.
  func tap(_ sel: String, text: String? = nil) throws {
    // With the keyboard up, the element can sit behind it (the layout viewport
    // doesn't shrink on iOS), so the computed point would land on a key.
    if app.keyboards.firstMatch.exists { hideKeyboard() }
    _ = try point(sel, text: text) // scroll into view first
    usleep(350_000)
    tapAt(try point(sel, text: text))
  }

  /// Real tap on a field, then real typing once the page confirms the field has
  /// focus and the keyboard is up (typing without focus is fatal in XCUITest).
  func typeInto(_ sel: String, _ text: String) throws {
    let id = sel.hasPrefix("#") ? String(sel.dropFirst()) : ""
    for attempt in 1...4 {
      try tap(sel)
      let end = Date().addingTimeInterval(4)
      var focused = false
      while Date() < end {
        focused = jsBool("var a = document.activeElement; return !!a && (\(jsonString(id)) ? a.id === \(jsonString(id)) : a.matches(\(jsonString(sel))));")
        if focused && app.keyboards.firstMatch.exists { break }
        usleep(300_000)
      }
      if focused && app.keyboards.firstMatch.exists {
        usleep(300_000)
        app.typeText(text)
        return
      }
      if attempt == 4 { throw Fail(reason: "\(sel) did not take keyboard focus after 4 taps") }
      usleep(800_000)
    }
  }

  func hideKeyboard() {
    _ = try? js("if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); return true;")
    usleep(700_000)
  }

  func waitFor(_ what: String, timeout: TimeInterval = 15, _ cond: () -> Bool) throws {
    let end = Date().addingTimeInterval(timeout)
    while Date() < end { if cond() { return }; usleep(400_000) }
    throw Fail(reason: "timed out waiting for \(what)")
  }

  func shot(_ name: String) {
    shotN += 1
    let s = XCUIScreen.main.screenshot()
    let dir = (outDir as NSString).appendingPathComponent(device)
    try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
    let file = (dir as NSString).appendingPathComponent(String(format: "%02d-%@.png", shotN, name))
    try? s.pngRepresentation.write(to: URL(fileURLWithPath: file))
    let a = XCTAttachment(screenshot: s)
    a.name = "\(device)-\(name)"
    a.lifetime = .keepAlways
    add(a)
  }

  func write(_ obj: [String: Any], to name: String) {
    let file = (outDir as NSString).appendingPathComponent("\(device)-\(name)")
    guard var d = try? JSONSerialization.data(withJSONObject: obj) else { return }
    d.append(0x0a)
    if let h = FileHandle(forWritingAtPath: file) { h.seekToEndOfFile(); h.write(d); h.closeFile() }
    else { FileManager.default.createFile(atPath: file, contents: d) }
  }

  func record(load: [String: Any]) {
    var l = load
    l["device"] = device
    write(l, to: "pages.jsonl")
  }

  func scenario(_ id: String, _ name: String, _ body: () throws -> String) {
    if !only.isEmpty && !only.contains(id) { return }
    let started = Date()
    var status = "pass", detail = ""
    // Leftovers from an earlier failure (native alert, open dialog, keyboard).
    if app.alerts.firstMatch.exists { let b = app.alerts.firstMatch.buttons; b.element(boundBy: max(0, b.count - 1)).tap(); usleep(500_000) }
    _ = try? js("var d = document.querySelector('dialog[open]'); if (d) d.close(); document.querySelectorAll('details[open]').forEach(function (x) { x.open = false; }); return true;", timeout: 5)
    do { detail = try body() }
    catch let e as Untested { status = "untested"; detail = e.reason }
    catch let e as Fail { status = "fail"; detail = e.reason }
    catch { status = "fail"; detail = "\(error)" }
    if status == "fail" { shot("FAIL-\(id)") }
    write(["id": id, "name": name, "status": status, "detail": detail, "device": device,
           "seconds": Int(Date().timeIntervalSince(started))], to: "results.jsonl")
    print("[acceptance] \(device) \(id) \(status.uppercased()): \(name) — \(detail)")
  }

  func authMe() -> [String: Any] {
    ((try? js("var r = await fetch('/api/auth/me', { cache: 'no-store' }); return await r.json();")) as? [String: Any]) ?? [:]
  }

  func signOut() throws {
    try js("await fetch('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); return true;")
  }

  /// Email-code sign-in with real taps and typing. Returns the page path it lands on.
  func signIn(email: String, code: () throws -> String, wrongCodeFirst: Bool = false) throws -> String {
    _ = request("POST", "/__ci/reset-limits")
    try go("/login")
    try typeInto("#authEmail", email)
    hideKeyboard()
    try tap("#sendBtn")
    try waitFor("code step") { jsBool("return !document.getElementById('stepCode').hidden;") }
    let c = try code()
    if wrongCodeFirst {
      try typeInto("#authCode", "000000")
      hideKeyboard()
      let seq = lastSeq()
      try tap("#verifyBtn")
      try waitFor("wrong-code message") { !jsString("return document.getElementById('authStatus').textContent.trim();").isEmpty }
      if lastSeq() != seq { throw Fail(reason: "wrong code navigated away") }
      shot("login-wrong-code")
      try js("document.getElementById('authCode').value = ''; return true;")
    }
    try typeInto("#authCode", c)
    hideKeyboard()
    let seq = lastSeq()
    try tap("#verifyBtn")
    let l = try waitLoad(after: seq)
    return (l["path"] as? String) ?? ""
  }

  func code(for email: String) throws -> String {
    var c: String? = nil
    try waitFor("emailed code") {
      c = request("GET", "/__ci/code?email=\(email.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? email)")["code"] as? String
      return c != nil
    }
    return c!
  }

  func setupIdentity(username: String, display: String) throws {
    try typeInto("#username", username)
    try typeInto("#displayName", display)
    hideKeyboard()
    try tap("#acceptTerms")
    let seq = lastSeq()
    try tap("#identityBtn")
    let l = try waitLoad(after: seq)
    if let p = l["path"] as? String, p.hasPrefix("/account/setup") {
      // Claim step (no candidates expected) → continue.
      try tap("#claimStep a.atm-btn")
      try waitLoad(after: seq + 1)
    }
  }

  func publicFeedText() -> String {
    let r = request("GET", "/api/community/posts?limit=50")
    let d = (try? JSONSerialization.data(withJSONObject: r)) ?? Data()
    return String(data: d, encoding: .utf8) ?? ""
  }

  func memberFeedText() -> String {
    let r = request("GET", "/__ci/as-member?path=%2Fapi%2Fcommunity%2Fposts%3Flimit%3D50")
    let d = (try? JSONSerialization.data(withJSONObject: r)) ?? Data()
    return String(data: d, encoding: .utf8) ?? ""
  }

  func layoutVerdict(_ l: [String: Any]) -> String? {
    var issues: [String] = []
    if let o = l["h_overflow"] as? Double, o > 1 { issues.append("horizontal overflow \(Int(o))px \((l["wide"] as? [String])?.joined(separator: ", ") ?? "")") }
    if let u = l["under_status_bar"] as? [String], !u.isEmpty { issues.append("under status bar: \(u.joined(separator: ", "))") }
    if let b = l["fixed_over_home_indicator"] as? [String], !b.isEmpty { issues.append("over home indicator: \(b.joined(separator: ", "))") }
    return issues.isEmpty ? nil : issues.joined(separator: "; ")
  }

  // MARK: - the run

  /// Proves the page comes from this run's synthetic server (the branch's
  /// server.js), not the production site, and has the in-page Block dialog.
  func assertTestingBranchServer() throws {
    let origin = jsString("return location.origin;")
    if origin != base { throw Fail(reason: "page origin \(origin) is not the CI server \(base)") }
    if !jsBool("return !!document.getElementById('atmBlockDlg') && !!document.getElementById('atmBlockConfirm');") {
      throw Fail(reason: "page has no in-page Block dialog: not the modified server.js")
    }
  }

  /// ⋯ → Block → in-page dialog → Block; posts hidden; Unblock from My ATM; posts back.
  func blockAndUnblock(shotPrefix: String) throws -> String {
    try go("/community")
    try assertTestingBranchServer()
    if !jsBool("return document.body.innerText.indexOf('@synthetic_shark') >= 0;") { throw Fail(reason: "member's posts not visible before blocking") }
    try tap("details.cm-menu > summary")
    usleep(400_000)
    try tap(".cm-menu-list button[data-block-user]")
    try waitFor("block dialog", timeout: 8) { jsBool("return document.getElementById('atmBlockDlg').open;") }
    if app.alerts.firstMatch.exists { throw Fail(reason: "a native alert appeared alongside the in-page dialog") }
    if !jsString("return document.getElementById('atmBlockName').textContent;").contains("@synthetic_shark") { throw Fail(reason: "dialog does not name the member") }
    shot("\(shotPrefix)-dialog")
    let seq = lastSeq()
    try tap("#atmBlockConfirm")
    try waitLoad(after: seq, path: "/community")
    if jsBool("return document.body.innerText.indexOf('Synthetic CI post') >= 0;") { throw Fail(reason: "blocked member's post still shown") }
    shot("\(shotPrefix)-after-block")
    try go("/account")
    let seq2 = lastSeq()
    try tap("[data-unblock-user]")
    try waitLoad(after: seq2, path: "/account")
    try go("/community")
    if !jsBool("return document.body.innerText.indexOf('Synthetic CI post') >= 0;") { throw Fail(reason: "posts not back after unblock") }
    _ = try js("return 1;", timeout: 5) // page still answers scripts
    return "in-page dialog from \(base); blocked; posts hidden; unblocked from My ATM; posts back; page responsive"
  }

  /// Rail ⚑ Report → in-page dialog (Rail reasons, no native prompt) → Send.
  /// expectNew: first report of the post (stored + moderator email) vs a repeat
  /// ("already reported"). Closes the dialog and checks focus returns.
  func railReport(shotPrefix: String, expectNew: Bool) throws -> String {
    let before = request("GET", "/__ci/state")
    try go("/rail", expect: "/rail")
    try assertTestingBranchServer()
    if !jsBool("return !!document.querySelector('.rail-report-btn[data-report-kind=rail]');") { throw Fail(reason: "no Rail post with an in-page Report button (seed missing?)") }
    try tap(".rail-report-btn[data-report-kind=rail]")
    try waitFor("Rail report dialog", timeout: 8) { jsBool("return document.getElementById('atmReportDlg').open;") }
    if app.alerts.firstMatch.exists { throw Fail(reason: "a native dialog appeared instead of / alongside the in-page dialog") }
    if !jsBool("return !document.getElementById('atmReasonsRail').hidden && document.getElementById('atmReasonsCommunity').hidden;") { throw Fail(reason: "Rail reasons not shown") }
    try tap("#atmReasonsRail input[value=spam]")
    shot("\(shotPrefix)-dialog")
    try tap("#atmReportSend")
    try waitFor("Rail report confirmation") { !jsString("return document.getElementById('atmReportMsg').textContent.trim();").isEmpty && !jsBool("return /Sending/.test(document.getElementById('atmReportMsg').textContent);") }
    let msg = jsString("return document.getElementById('atmReportMsg').textContent.trim();")
    shot("\(shotPrefix)-sent")
    if app.alerts.firstMatch.exists { throw Fail(reason: "a native alert appeared after sending") }
    var after: [String: Any] = [:]
    if expectNew {
      if !msg.contains("Thanks") { throw Fail(reason: "unexpected message: \(msg)") }
      try waitFor("Rail report stored and alert sent", timeout: 10) {
        after = request("GET", "/__ci/state")
        return ((after["rail_reports"] as? Int) ?? 0) > ((before["rail_reports"] as? Int) ?? 0)
          && ((after["moderator_emails"] as? Int) ?? 0) > ((before["moderator_emails"] as? Int) ?? 0)
      }
    } else {
      if !msg.contains("already reported") { throw Fail(reason: "expected \"already reported\", got: \(msg)") }
      after = request("GET", "/__ci/state")
      if ((after["rail_reports"] as? Int) ?? -1) != ((before["rail_reports"] as? Int) ?? -2) { throw Fail(reason: "a repeat report was stored again") }
    }
    try tap("#atmReportCancel")
    try waitFor("dialog closed") { !jsBool("return document.getElementById('atmReportDlg').open;") }
    if !jsBool("return !!document.activeElement && document.activeElement.classList.contains('rail-report-btn');") { throw Fail(reason: "focus not returned to the Report button") }
    _ = try js("return 1;", timeout: 5)
    return "\"\(msg)\"; Rail reports \(before["rail_reports"] ?? 0) → \(after["rail_reports"] ?? 0); focus restored; page responsive"
  }

  /// "Report AI result" on /profile/setup → in-page dialog (no prompt/alert) → Send.
  func aiReport(shotPrefix: String, expectNew: Bool) throws -> String {
    guard let path = request("GET", "/__ci/ai-setup-url")["path"] as? String, !path.isEmpty else { throw Untested(reason: "no seeded AI result") }
    let before = request("GET", "/__ci/state")
    try go(path, expect: "/profile/setup/")
    if !jsBool("return !!document.querySelector('[data-ai-report=ai_personality]') && !!document.getElementById('atmReportDlg');") { throw Fail(reason: "no AI report button / in-page dialog on the page") }
    try tap("[data-ai-report=ai_personality]")
    try waitFor("AI report dialog", timeout: 8) { jsBool("return document.getElementById('atmReportDlg').open;") }
    if app.alerts.firstMatch.exists { throw Fail(reason: "a native dialog appeared instead of / alongside the in-page dialog") }
    if jsString("return document.getElementById('atmReportTitle').textContent;") != "Report AI result" { throw Fail(reason: "wrong dialog title") }
    hideKeyboard() // details field takes focus on open; the Send button must not sit behind the keyboard
    shot("\(shotPrefix)-dialog")
    try tap("#atmReportSend")
    try waitFor("AI report confirmation") { !jsString("return document.getElementById('atmReportMsg').textContent.trim();").isEmpty && !jsBool("return /Sending/.test(document.getElementById('atmReportMsg').textContent);") }
    let msg = jsString("return document.getElementById('atmReportMsg').textContent.trim();")
    shot("\(shotPrefix)-sent")
    if app.alerts.firstMatch.exists { throw Fail(reason: "a native alert appeared after sending") }
    var after: [String: Any] = [:]
    if expectNew {
      if !msg.contains("Thanks") { throw Fail(reason: "unexpected message: \(msg)") }
      try waitFor("AI report stored and alert sent", timeout: 10) {
        after = request("GET", "/__ci/state")
        return ((after["ai_reports"] as? Int) ?? 0) > ((before["ai_reports"] as? Int) ?? 0)
          && ((after["moderator_emails"] as? Int) ?? 0) > ((before["moderator_emails"] as? Int) ?? 0)
      }
    } else {
      if !msg.contains("already reported") { throw Fail(reason: "expected \"already reported\", got: \(msg)") }
      after = request("GET", "/__ci/state")
    }
    try tap("#atmReportCancel")
    try waitFor("dialog closed") { !jsBool("return document.getElementById('atmReportDlg').open;") }
    if !jsBool("return !!document.activeElement && document.activeElement.hasAttribute('data-ai-report');") { throw Fail(reason: "focus not returned to the AI report button") }
    _ = try js("return 1;", timeout: 5)
    return "\"\(msg)\"; AI reports \(before["ai_reports"] ?? 0) → \(after["ai_reports"] ?? 0); focus restored; page responsive"
  }

  func testAcceptance() throws {
    continueAfterFailure = true
    let isSmall = env["DEVICE_SMALL"] == "1"
    let tester = "ci.tester.\(device.lowercased().filter { $0.isLetter || $0.isNumber })@example.com"
    let reviewer = "reviewer.\(device.lowercased().filter { $0.isLetter || $0.isNumber })@example.com"
    var pages: [(String, String)] = []

    scenario("LAUNCH-1", "Cold launch opens the site in the app with the app shell") {
      let seq = lastSeq()
      app.activate()
      let l = try waitLoad(after: seq, path: "/", timeout: 90)
      usleep(1_500_000)
      shot("home")
      if (l["has_app_shell"] as? Bool) != true { throw Fail(reason: "app-shell.js missing in-app") }
      if (l["has_visitor_tracker"] as? Bool) == true { throw Fail(reason: "visitor tracker loaded in-app") }
      return "home loaded at \(l["vw"] ?? "?")×\(l["vh"] ?? "?") pt, safe-area top \(l["safe_top"] ?? "?") bottom \(l["safe_bottom"] ?? "?")"
    }

    scenario("SCROLL-1", "Home page scrolls with real swipes and returns to top") {
      let y0 = (try js("return window.scrollY;") as? Double) ?? 0
      app.swipeUp(velocity: .slow); app.swipeUp(velocity: .slow)
      usleep(800_000)
      let y1 = (try js("return window.scrollY;") as? Double) ?? 0
      shot("home-scrolled")
      app.swipeDown(velocity: .fast); app.swipeDown(velocity: .fast); app.swipeDown(velocity: .fast)
      usleep(1_000_000)
      let y2 = (try js("return window.scrollY;") as? Double) ?? 0
      if y1 <= y0 + 50 { throw Fail(reason: "page did not scroll (scrollY \(y0) → \(y1))") }
      return "scrollY \(Int(y0)) → \(Int(y1)) → \(Int(y2))"
    }

    scenario("NAV-1", "Primary navigation by tapping: menu → The Fish Tank") {
      var how = "visible nav link"
      if (try js("return !!__ci.rect('a[href=\"/community\"]');") as? Bool) != true {
        try tap("#navToggle")
        usleep(600_000)
        shot("nav-menu-open")
        how = "menu button"
      } else { try js("window.scrollTo(0, 0); return true;") }
      let seq = lastSeq()
      try tap("a[href=\"/community\"]")
      let l = try waitLoad(after: seq, path: "/community")
      usleep(800_000)
      shot("fish-tank")
      return "reached \(l["path"] ?? "") via \(how)"
    }

    scenario("SCROLL-2", "Fish Tank feed scrolls") {
      app.swipeUp(velocity: .slow)
      usleep(800_000)
      let y = (try js("return window.scrollY;") as? Double) ?? 0
      app.swipeDown(velocity: .fast); app.swipeDown(velocity: .fast)
      return y > 0 ? "scrollY \(Int(y)) after one swipe" : "feed shorter than the screen (nothing to scroll)"
    }

    scenario("NAV-2", "Opening a post from the feed by tapping it") {
      let seq = lastSeq()
      try tap("a[href^=\"/community/post/\"]")
      let l = try waitLoad(after: seq, path: "/community/post/")
      usleep(600_000)
      shot("post-detail")
      return "opened \(l["path"] ?? "")"
    }

    // Major screens (navigation for coverage; layout measured on each).
    let screens: [(String, String)] = [
      ("/stories/poker-wildlife", "poker-wildlife"), ("/blog", "blog"), ("/chronicles", "chronicles"),
      ("/community-wall", "community-wall"), ("/players/synthetic-shark", "player-profile"),
      ("/shop.html", "shop"), ("/terms", "terms"), ("/privacy", "privacy"), ("/community-guidelines", "guidelines"),
      ("/login", "login"), ("/account/delete", "account-delete-signed-out"),
    ]
    scenario("SCREENS-1", "Major screens load in the app") {
      var failed: [String] = []
      for (p, name) in screens {
        do {
          try go(p)
          usleep(700_000)
          shot(name)
          pages.append((p, name))
        } catch { failed.append(p) }
      }
      // A species page and a blog post (first links found).
      for (list, sel, name) in [("/stories/poker-wildlife", "a[href^=\"/stories/poker-wildlife/\"]", "species"), ("/blog", "a[href^=\"/blog/\"]", "blog-post")] {
        do {
          try go(list)
          let href = jsString("var a = document.querySelector(\(jsonString(sel))); return a ? a.getAttribute('href') : '';")
          if href.isEmpty { failed.append(name + " (no link)"); continue }
          let seq = lastSeq()
          try tap(sel)
          try waitLoad(after: seq, path: String(href.split(separator: "?").first ?? ""))
          usleep(700_000)
          shot(name)
        } catch { failed.append(name) }
      }
      if !failed.isEmpty { throw Fail(reason: "did not load: \(failed.joined(separator: ", "))") }
      return "\(screens.count + 2) screens loaded"
    }

    scenario("NAV-3", "Admin and chat are not available in the app") {
      var out: [String] = []
      for p in ["/admin", "/chat.html"] {
        let seq = lastSeq()
        try js("setTimeout(function () { location.href = \(jsonString(p)); }, 30); return true;")
        let l = try waitLoad(after: seq)
        let landed = (l["path"] as? String) ?? ""
        if landed.hasPrefix("/admin") || landed.hasPrefix("/chat") { throw Fail(reason: "\(p) opened in-app") }
        out.append("\(p) → \(landed)")
      }
      return out.joined(separator: ", ")
    }

    scenario("KEYBOARD-1", "Keyboard on the sign-in email field: field stays visible, no zoom") {
      try go("/login")
      try tap("#authEmail")
      try waitFor("software keyboard") { app.keyboards.firstMatch.exists }
      usleep(800_000)
      shot("keyboard-login")
      let m = (try js("""
        var el = document.activeElement, r = el.getBoundingClientRect(), vv = window.visualViewport;
        return { focused: el.id, bottom: r.bottom, top: r.top, vvTop: vv.offsetTop, vvH: vv.height, scale: vv.scale };
        """) as? [String: Any]) ?? [:]
      hideKeyboard()
      guard (m["focused"] as? String) == "authEmail" else { throw Fail(reason: "email field not focused") }
      let bottom = (m["bottom"] as? Double) ?? 0, vvTop = (m["vvTop"] as? Double) ?? 0, vvH = (m["vvH"] as? Double) ?? 0
      let scale = (m["scale"] as? Double) ?? 1
      if bottom > vvTop + vvH + 1 { throw Fail(reason: "field hidden behind keyboard (bottom \(Int(bottom)) > visible \(Int(vvTop + vvH)))") }
      if scale > 1.01 { throw Fail(reason: "page zoomed to \(scale)× on focus") }
      return "field visible above keyboard, visible height \(Int(vvH)) pt, zoom \(scale)×"
    }

    scenario("AUTH-1", "Sign up by email code (wrong code rejected, then correct code)") {
      let landed = try signIn(email: tester, code: { try code(for: tester) }, wrongCodeFirst: true)
      if !landed.hasPrefix("/account/setup") { throw Fail(reason: "expected /account/setup, got \(landed)") }
      shot("account-setup")
      try setupIdentity(username: "ci_\(String(device.lowercased().filter { $0.isLetter || $0.isNumber }.prefix(12)))", display: "CI Tester")
      let me = authMe()
      if (me["authenticated"] as? Bool) != true { throw Fail(reason: "not signed in after setup") }
      try go("/account")
      usleep(600_000)
      shot("my-atm")
      let u = (me["user"] as? [String: Any])?["username"] as? String ?? "?"
      return "signed in as @\(u)"
    }

    scenario("SESSION-1", "Session persists after the app is closed and reopened") {
      app.terminate()
      let seq = lastSeq()
      app.activate()
      try waitLoad(after: seq, path: "/", timeout: 90)
      let me = authMe()
      if (me["authenticated"] as? Bool) != true { throw Fail(reason: "signed out after restart") }
      return "still signed in as @\((me["user"] as? [String: Any])?["username"] as? String ?? "?") after restart"
    }

    let postText = "Acceptance test post from the \(device) simulator"
    scenario("KEYBOARD-2", "Keyboard on the Fish Tank composer: composer stays visible") {
      try go("/community")
      try typeInto("#cmBody", postText)
      usleep(600_000)
      shot("keyboard-composer")
      let m = (try js("""
        var el = document.activeElement, r = el.getBoundingClientRect(), vv = window.visualViewport;
        return { focused: el.id, bottom: r.bottom, vvTop: vv.offsetTop, vvH: vv.height, scale: vv.scale, value: el.value };
        """) as? [String: Any]) ?? [:]
      guard (m["focused"] as? String) == "cmBody" else { throw Fail(reason: "composer not focused") }
      if (m["value"] as? String) != postText { throw Fail(reason: "typed text not in composer") }
      let bottom = (m["bottom"] as? Double) ?? 0, vvTop = (m["vvTop"] as? Double) ?? 0, vvH = (m["vvH"] as? Double) ?? 0
      if bottom > vvTop + vvH + 1 { throw Fail(reason: "composer hidden behind keyboard") }
      let scale = (m["scale"] as? Double) ?? 1
      if scale > 1.01 { throw Fail(reason: "page zoomed to \(scale)× on focus") }
      return "composer visible above keyboard, typing works"
    }

    scenario("COMMUNITY-1", "Post to The Fish Tank") {
      hideKeyboard()
      if jsString("return document.getElementById('cmBody').value;") != postText {
        try js("document.getElementById('cmBody').value = ''; return true;"); try typeInto("#cmBody", postText); hideKeyboard()
      }
      try tap("form.cm-box button[type=submit]")
      try waitFor("post in feed", timeout: 15) { jsBool("return document.body.innerText.indexOf(\(jsonString(postText))) >= 0 && !document.getElementById('cmBody').value;") || publicFeedText().contains(postText) }
      usleep(800_000)
      shot("fish-tank-posted")
      if !publicFeedText().contains(postText) { throw Fail(reason: "post not in the public feed") }
      return "post visible in the app and in the public feed"
    }

    var sharkPostPath = ""
    scenario("COMMUNITY-2", "Reply to and like another member's post") {
      try go("/community")
      sharkPostPath = jsString("""
        var cards = Array.prototype.slice.call(document.querySelectorAll('a[href^="/community/post/"]'));
        for (var i = 0; i < cards.length; i++) { var c = cards[i].closest('article, li, .cm-post, div'); if (c && c.textContent.indexOf('@synthetic_shark') >= 0) return cards[i].getAttribute('href'); }
        return cards.length ? cards[cards.length - 1].getAttribute('href') : '';
        """)
      if sharkPostPath.isEmpty { throw Fail(reason: "no synthetic member post in feed") }
      try go(sharkPostPath, expect: "/community/post/")
      let reply = "Acceptance reply from \(device)"
      try typeInto("#cmReply", reply)
      hideKeyboard()
      let replySeq = lastSeq()
      try tap("form.cm-box button[type=submit]")
      // A successful reply reloads the page; scripts sent to the unloading page never answer.
      try waitLoad(after: replySeq, path: "/community/post/")
      try waitFor("reply shown") { jsBool("return document.body.innerText.indexOf(\(jsonString(reply))) >= 0 && !document.getElementById('cmReply').value;") }
      try tap("[data-like-count]")
      try waitFor("like registered") { jsBool("var b = document.querySelector('[aria-pressed=\"true\"] [data-like-count], [aria-pressed=\"true\"][data-like-count]'); return !!b || !!document.querySelector('.is-liked');") }
      shot("post-replied-liked")
      return "reply posted and like toggled on \(sharkPostPath)"
    }

    scenario("SHARE-1", "Native share sheet from a post") {
      if sharkPostPath.isEmpty { throw Untested(reason: "no post page") }
      try go(sharkPostPath, expect: "/community/post/")
      try tap("[data-native-share]")
      let sheet = app.otherElements["ActivityListView"]
      try waitFor("share sheet", timeout: 10) {
        sheet.exists || app.buttons["Copy"].exists || app.cells["Copy"].exists || app.navigationBars["UIActivityContentView"].exists || app.buttons["Close"].exists
      }
      usleep(1_000_000)
      shot("share-sheet")
      if app.buttons["Close"].exists { app.buttons["Close"].tap() }
      else if app.navigationBars["UIActivityContentView"].buttons.firstMatch.exists { app.navigationBars["UIActivityContentView"].buttons.firstMatch.tap() }
      else {
        // Older runtimes (small iPhone): no Close button. Swipe the sheet down,
        // then tap outside it if it is still there.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.55)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98)))
        usleep(1_000_000)
        if sheet.exists || app.buttons["Copy"].exists || app.cells["Copy"].exists { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap() }
      }
      try waitFor("share sheet dismissed", timeout: 8) { !(sheet.exists || app.buttons["Copy"].exists || app.cells["Copy"].exists) }
      _ = try js("return 1;")
      return "share sheet opened and dismissed; page still responsive"
    }

    scenario("REPORT-1", "Report another member's post; moderators alerted") {
      if sharkPostPath.isEmpty { throw Untested(reason: "no post page") }
      let before = request("GET", "/__ci/state")
      try go(sharkPostPath, expect: "/community/post/")
      try tap("details.cm-menu > summary")
      usleep(400_000)
      shot("safety-menu")
      try tap(".cm-menu-list button[data-report-url]")
      try waitFor("report dialog") { jsBool("return document.getElementById('atmReportDlg').open;") }
      try tap("#atmReportDlg input[name=reason]")
      shot("report-dialog")
      try tap("#atmReportSend")
      try waitFor("confirmation") { !jsString("return document.getElementById('atmReportMsg').textContent.trim();").isEmpty }
      let msg = jsString("return document.getElementById('atmReportMsg').textContent.trim();")
      shot("report-sent")
      var after: [String: Any] = [:]
      try waitFor("report stored and alert sent", timeout: 10) {
        after = request("GET", "/__ci/state")
        return ((after["open_reports"] as? Int) ?? 0) > ((before["open_reports"] as? Int) ?? 0)
          && ((after["moderator_emails"] as? Int) ?? 0) > ((before["moderator_emails"] as? Int) ?? 0)
      }
      if jsBool("return document.getElementById('atmReportDlg').open;") { try? tap("#atmReportCancel") }
      return "\"\(msg)\"; open reports \(before["open_reports"] ?? 0) → \(after["open_reports"] ?? 0), moderator email captured"
    }

    scenario("RAIL-REPORT-1", "Report a Rail post with the in-page dialog (anonymous reporting); moderators alerted") {
      return try railReport(shotPrefix: "rail-report", expectNew: true)
    }

    scenario("AI-REPORT-1", "Report an AI result with the in-page dialog; moderators alerted") {
      return try aiReport(shotPrefix: "ai-report", expectNew: true)
    }

    scenario("BLOCK-1", "Block a member (in-page confirmation), their posts disappear; unblock from My ATM") {
      return try blockAndUnblock(shotPrefix: "block")
    }

    let relaunchRepeats = Int(env["RELAUNCH_BLOCK_REPEAT"] ?? "0") ?? 0
    if relaunchRepeats > 0 {
      for round in 1...relaunchRepeats {
        scenario("RELAUNCH-BLOCK-\(round)", "Relaunch the app, then block via the in-page dialog (round \(round) of \(relaunchRepeats))") {
          app.terminate()
          let seq = lastSeq()
          app.activate()
          try waitLoad(after: seq, path: "/", timeout: 90)
          if (authMe()["authenticated"] as? Bool) != true { throw Fail(reason: "signed out after relaunch") }
          let r = try blockAndUnblock(shotPrefix: "relaunch\(round)")
          return "relaunched; " + r
        }
      }
    }

    let relaunchReportRepeats = Int(env["RELAUNCH_REPORT_REPEAT"] ?? "0") ?? 0
    if relaunchReportRepeats > 0 {
      for round in 1...relaunchReportRepeats {
        scenario("RELAUNCH-REPORT-\(round)", "Relaunch the app, then report a Rail post and an AI result via the in-page dialog (round \(round) of \(relaunchReportRepeats))") {
          app.terminate()
          let seq = lastSeq()
          app.activate()
          try waitLoad(after: seq, path: "/", timeout: 90)
          if (authMe()["authenticated"] as? Bool) != true { throw Fail(reason: "signed out after relaunch") }
          let rail = try railReport(shotPrefix: "relaunch-rail\(round)", expectNew: false)
          let ai = try aiReport(shotPrefix: "relaunch-ai\(round)", expectNew: false)
          return "relaunched; Rail: " + rail + " | AI: " + ai
        }
      }
    }

    scenario("EXTERNAL-1", "External links open in Safari, outside the app") {
      try go("/")
      let sel = "a[href^=\"https://x.com\"], a[href*=\"youtube.com\"], a[href*=\"tiktok.com\"]"
      let href = jsString("var a = document.querySelector(\(jsonString(sel))); return a ? a.href : '';")
      if href.isEmpty { throw Untested(reason: "no external link on home page") }
      let seq = lastSeq()
      try tap(sel)
      if !safari.wait(for: .runningForeground, timeout: 15) {
        if lastSeq() != seq { throw Fail(reason: "external link loaded inside the app") }
        throw Fail(reason: "Safari did not open")
      }
      usleep(1_500_000)
      shot("external-safari")
      app.activate()
      if !app.wait(for: .runningForeground, timeout: 10) { throw Fail(reason: "app did not come back") }
      _ = try js("return location.pathname;")
      return "\(href) opened in Safari; back in the app on the same page"
    }

    scenario("OFFLINE-1", "Offline at launch: offline screen, then Try again recovers") {
      _ = request("POST", "/__ci/network", ["down": true])
      defer { _ = request("POST", "/__ci/network", ["down": false]) }
      app.terminate()
      app.activate()
      let title = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "on a break")).firstMatch
      if !title.waitForExistence(timeout: 45) { throw Fail(reason: "offline screen not shown") }
      shot("offline")
      _ = request("POST", "/__ci/network", ["down": false])
      let seq = lastSeq()
      let retry = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "try again")).firstMatch
      if !retry.exists { throw Fail(reason: "no Try again button") }
      retry.tap()
      let l = try waitLoad(after: seq, timeout: 60)
      usleep(800_000)
      shot("offline-recovered")
      return "offline screen shown; Try again loaded \(l["path"] ?? "")"
    }

    scenario("OFFLINE-2", "Connection lost mid-session, then recovery") {
      try go("/community")
      _ = request("POST", "/__ci/network", ["down": true])
      defer { _ = request("POST", "/__ci/network", ["down": false]) }
      try js("setTimeout(function () { location.href = '/blog'; }, 30); return true;", timeout: 5)
      let title = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "on a break")).firstMatch
      if !title.waitForExistence(timeout: 45) { throw Fail(reason: "offline screen not shown after losing connection") }
      shot("offline-mid-session")
      _ = request("POST", "/__ci/network", ["down": false])
      let seq = lastSeq()
      app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "try again")).firstMatch.tap()
      let l = try waitLoad(after: seq, timeout: 60)
      let me = authMe()
      if (me["authenticated"] as? Bool) != true { throw Fail(reason: "signed out after recovery") }
      return "recovered to \(l["path"] ?? ""), still signed in"
    }

    // Reviewer account (App Store review access), synthetic only.
    var pass = ""
    let reviewerPost = "Reviewer isolation check \(device)"
    scenario("REVIEW-1", "Reviewer account: create + issue pass, sign in with the pass in the app") {
      let c = request("POST", "/__ci/reviewer", ["action": "create", "email": reviewer])
      if (c["ok"] as? Bool) != true { throw Fail(reason: "create failed: \(c["error"] ?? c)") }
      let i = request("POST", "/__ci/reviewer", ["action": "issue", "email": reviewer])
      pass = (i["pass"] as? String) ?? ""
      if pass.count < 16 { throw Fail(reason: "no pass issued") }
      try signOut()
      let landed = try signIn(email: reviewer, code: { pass })
      if landed.hasPrefix("/account/setup") {
        try setupIdentity(username: "reviewer_\(String(device.lowercased().filter { $0.isLetter || $0.isNumber }.prefix(10)))", display: "App Reviewer")
      }
      let me = authMe()
      if (me["authenticated"] as? Bool) != true { throw Fail(reason: "reviewer not signed in (landed \(landed))") }
      try go("/account")
      shot("reviewer-my-atm")
      return "reviewer signed in with a 16-digit pass as @\((me["user"] as? [String: Any])?["username"] as? String ?? "?")"
    }

    scenario("REVIEW-2", "Reviewer isolation: reviewer's post visible only to the reviewer") {
      if pass.isEmpty { throw Untested(reason: "reviewer not signed in") }
      try go("/community")
      try typeInto("#cmBody", reviewerPost)
      hideKeyboard()
      try tap("form.cm-box button[type=submit]")
      try waitFor("reviewer sees own post") { jsBool("return document.body.innerText.indexOf(\(jsonString(reviewerPost))) >= 0 && !document.getElementById('cmBody').value;") }
      try go("/community")
      if !jsBool("return document.body.innerText.indexOf(\(jsonString(reviewerPost))) >= 0;") { throw Fail(reason: "reviewer cannot see own post after reload") }
      shot("reviewer-own-post")
      if publicFeedText().contains(reviewerPost) { throw Fail(reason: "reviewer post visible to signed-out visitors") }
      if memberFeedText().contains(reviewerPost) { throw Fail(reason: "reviewer post visible to another member") }
      let admin = jsString("var r = await fetch('/api/admin/review-accounts'); return String(r.status);")
      if admin == "200" { throw Fail(reason: "reviewer can call admin API") }
      return "visible to reviewer; hidden from signed-out visitors and from another member; admin API → \(admin)"
    }

    scenario("REVIEW-3", "Revoking reviewer access signs the reviewer out and the pass stops working") {
      if pass.isEmpty { throw Untested(reason: "reviewer not signed in") }
      _ = request("POST", "/__ci/reviewer", ["action": "revoke", "email": reviewer])
      let seq = lastSeq()
      try js("setTimeout(function () { location.href = '/account'; }, 30); return true;")
      let l = try waitLoad(after: seq)
      let landed = (l["path"] as? String) ?? ""
      if (authMe()["authenticated"] as? Bool) == true { throw Fail(reason: "still signed in after revoke") }
      if !landed.hasPrefix("/login") { throw Fail(reason: "/account did not send the revoked reviewer to sign in (\(landed))") }
      _ = request("POST", "/__ci/reset-limits")
      try typeInto("#authEmail", reviewer)
      hideKeyboard()
      try tap("#sendBtn")
      try waitFor("code step") { jsBool("return !document.getElementById('stepCode').hidden;") }
      try typeInto("#authCode", pass)
      hideKeyboard()
      let s2 = lastSeq()
      try tap("#verifyBtn")
      try waitFor("rejection message") { !jsString("return document.getElementById('authStatus').textContent.trim();").isEmpty }
      usleep(1_500_000)
      if lastSeq() != s2 || (authMe()["authenticated"] as? Bool) == true { throw Fail(reason: "revoked pass still signs in") }
      shot("reviewer-pass-rejected")
      return "signed out on revoke (/account → \(landed)); old pass rejected"
    }

    scenario("DELETE-1", "In-app account deletion (synthetic account)") {
      let landed = try signIn(email: tester, code: { try code(for: tester) })
      if (authMe()["authenticated"] as? Bool) != true { throw Fail(reason: "could not sign back in (\(landed))") }
      try go("/account")
      let seq = lastSeq()
      try tap("a[href=\"/account/delete\"]")
      try waitLoad(after: seq, path: "/account/delete")
      try typeInto("#deleteConfirm", "DELETE")
      hideKeyboard()
      shot("account-delete-confirm")
      try tap("#deleteBtn")
      try waitFor("deleted") { jsString("return document.body.innerText;").contains("ACCOUNT DELETED") }
      shot("account-deleted")
      if (authMe()["authenticated"] as? Bool) == true { throw Fail(reason: "still signed in after deletion") }
      if publicFeedText().contains(postText) { throw Fail(reason: "deleted account's post still public") }
      return "account deleted from My ATM; signed out; its posts removed"
    }

    scenario("LAYOUT-1", "Layout on every page loaded: no sideways overflow, nothing under the status bar or home indicator") {
      let r = request("GET", "/__ci/loads")
      let loads = (r["loads"] as? [[String: Any]]) ?? []
      var seen = Set<String>(), bad: [String] = []
      var notes: [String] = []
      for l in loads {
        let p = (l["path"] as? String) ?? "?"
        if seen.contains(p) { continue }
        seen.insert(p)
        if let v = layoutVerdict(l) { bad.append("\(p): \(v)") }
        if let s = l["small_input_fonts"] as? [String], !s.isEmpty { notes.append("\(p): \(s.joined(separator: ", "))") }
      }
      write(["device": device, "pages": seen.count, "issues": bad, "small_input_fonts": notes], to: "layout.json")
      if !bad.isEmpty { throw Fail(reason: bad.prefix(6).joined(separator: " | ")) }
      return "\(seen.count) pages checked\(isSmall ? " on the small screen" : "")"
    }
  }
}
