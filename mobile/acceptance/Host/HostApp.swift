// Placeholder host the UI-test runner needs. The tests drive the real app
// (com.atmwithnopin.app) by bundle identifier, not this host.
import SwiftUI

@main
struct AcceptanceHostApp: App {
  var body: some Scene { WindowGroup { Text("ATM acceptance test host") } }
}
