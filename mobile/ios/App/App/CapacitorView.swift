import SwiftUI
import Capacitor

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
        presentFromTop(vc, animated: animated, completion: completion, attempt: 0)
    }

    private func presentFromTop(_ vc: UIViewController, animated: Bool, completion: (() -> Void)?, attempt: Int) {
        var presenter: UIViewController = self
        while let next = presenter.presentedViewController {
            if next.isBeingDismissed && attempt < 10 {
                NSLog("[ATMPresent] waiting for %@ to dismiss before presenting %@", String(describing: type(of: next)), String(describing: type(of: vc)))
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
            NSLog("[ATMPresent] presenting %@ over %@", String(describing: type(of: vc)), String(describing: type(of: presenter)))
            presenter.present(vc, animated: animated, completion: completion)
        }
    }
}
