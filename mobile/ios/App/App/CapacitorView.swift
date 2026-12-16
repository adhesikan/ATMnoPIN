import SwiftUI
import Capacitor
import WebKit

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        AppBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

/// Capacitor shows the page's alert(), confirm() and prompt() by calling
/// `present` on the bridge view controller. UIKit silently refuses to present
/// from a controller that is already presenting something (for example a share
/// sheet that is still attached, or one that is mid-dismissal). WebKit then
/// never gets an answer and the page freezes inside confirm(): the Block
/// confirmation never appears. Present from the topmost controller instead, and
/// wait for a dismissal in progress to finish first.
final class AppBridgeViewController: CAPBridgeViewController {
    override func present(_ vc: UIViewController, animated: Bool, completion: (() -> Void)? = nil) {
        // CI-DIAGNOSTIC (ci/ios-acceptance only; not part of fix/ios-js-dialog-presenter)
        var chain: [String] = []
        var c = presentedViewController
        while let x = c { chain.append("\(type(of: x))\(x.isBeingDismissed ? "(dismissing)" : "")\(x.view.window == nil ? "(nowindow)" : "")"); c = x.presentedViewController }
        atmDiag("present %@ chain=[%@] window=%@ appState=%ld",
              String(describing: type(of: vc)), chain.joined(separator: ","),
              view.window == nil ? "nil" : "ok",
              UIApplication.shared.applicationState.rawValue)
        presentFromTop(vc, animated: animated, completion: {
            atmDiag("presented %@ visible=%@", String(describing: type(of: vc)), vc.view.window == nil ? "no" : "yes")
            completion?()
        }, attempt: 0)
    }

    // CI-DIAGNOSTIC: log WebKit's confirm() requests and their answers.
    private var dialogProbe: DialogProbe?
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        if let wv = webView, let original = wv.uiDelegate {
            let probe = DialogProbe(original: original)
            dialogProbe = probe
            wv.uiDelegate = probe
            atmDiag("probe installed")
        } else {
            atmDiag("probe NOT installed")
        }
    }

    private func presentFromTop(_ vc: UIViewController, animated: Bool, completion: (() -> Void)?, attempt: Int) {
        var presenter: UIViewController = self
        while let next = presenter.presentedViewController {
            if next.isBeingDismissed && attempt < 10 {
                atmDiag("waiting for %@ to dismiss before presenting %@", String(describing: type(of: next)), String(describing: type(of: vc)))
                if let coordinator = next.transitionCoordinator {
                    coordinator.animate(alongsideTransition: nil) { [weak self] _ in
                        self?.presentFromTop(vc, animated: animated, completion: completion, attempt: attempt + 1)
                    }
                } else {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                        self?.presentFromTop(vc, animated: animated, completion: completion, attempt: attempt + 1)
                    }
                }
                return
            }
            presenter = next
        }
        if presenter === self {
            super.present(vc, animated: animated, completion: completion)
        } else {
            atmDiag("presenting %@ over %@", String(describing: type(of: vc)), String(describing: type(of: presenter)))
            presenter.present(vc, animated: animated, completion: completion)
        }
    }
}

// CI-DIAGNOSTIC: forwards everything to Capacitor's delegate, logging confirm().
final class DialogProbe: NSObject, WKUIDelegate {
    weak var original: WKUIDelegate?
    init(original: WKUIDelegate) { self.original = original }
    override func responds(to aSelector: Selector!) -> Bool {
        super.responds(to: aSelector) || (original?.responds(to: aSelector) ?? false)
    }
    override func forwardingTarget(for aSelector: Selector!) -> Any? { original }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        atmDiag("confirm requested main=%@ delegate=%@", frame.isMainFrame ? "yes" : "no", original == nil ? "nil" : "ok")
        guard let o = original, o.responds(to: #selector(WKUIDelegate.webView(_:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:))) else {
            completionHandler(false); return
        }
        o.webView?(webView, runJavaScriptConfirmPanelWithMessage: message, initiatedByFrame: frame) { ok in
            atmDiag("confirm answered %@", ok ? "true" : "false")
            completionHandler(ok)
        }
    }
}

// CI-DIAGNOSTIC: os_log message text is unreadable on the CI runner, so write to
// Documents/atm-diag.log; ci-ios-acceptance.sh copies it out of the app container.
func atmDiag(_ format: String, _ args: CVarArg...) {
    let line = String(format: "%@ ", ISO8601DateFormatter().string(from: Date())) + String(format: format, arguments: args) + "\n"
    guard let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
    let url = dir.appendingPathComponent("atm-diag.log")
    if let h = try? FileHandle(forWritingTo: url) { h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); try? h.close() }
    else { try? line.data(using: .utf8)!.write(to: url) }
}
