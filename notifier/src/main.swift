// OpenCode notifier: posts a macOS notification, optionally with permission buttons.
//
// Usage: OpenCode <title> <subtitle> <message> [--actions]
//
// With --actions, it shows Allow once / Always allow / Deny buttons, waits for a
// click, prints the choice to stdout and exits:
//   once | always | reject   - a button was clicked
//   open                     - the notification itself was clicked
//   dismissed                - the notification was dismissed
//   denied                   - notifications are turned off for this app
// On SIGTERM it removes its notification (used when you answer in the terminal).
import AppKit
import UserNotifications

let args = Array(CommandLine.arguments.dropFirst())
let wantsActions = args.contains("--actions")
let text = args.filter { $0 != "--actions" }
let title = text.count > 0 ? text[0] : "OpenCode"
let subtitle = text.count > 1 ? text[1] : ""
let body = text.count > 2 ? text[2] : ""
let requestID = UUID().uuidString
let center = UNUserNotificationCenter.current()

func finish(_ result: String?) -> Never {
  if let result { print(result) }
  fflush(stdout)
  exit(0)
}

final class Delegate: NSObject, UNUserNotificationCenterDelegate {
  // Show the banner even though this app is "active".
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .list])
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    completionHandler()
    // Launched by macOS for an old notification (no args): nothing to report to.
    guard response.notification.request.identifier == requestID else { finish(nil) }
    switch response.actionIdentifier {
    case "once": finish("once")
    case "always": finish("always")
    case "reject": finish("reject")
    case UNNotificationDismissActionIdentifier: finish("dismissed")
    default: finish("open")
    }
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = Delegate()
center.delegate = delegate

// Remove the notification if the plugin cancels us.
signal(SIGTERM, SIG_IGN)
let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
term.setEventHandler {
  center.removeDeliveredNotifications(withIdentifiers: [requestID])
  center.removePendingNotificationRequests(withIdentifiers: [requestID])
  DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { finish("cancelled") }
}
term.resume()

let category = UNNotificationCategory(
  identifier: "PERMISSION",
  actions: [
    UNNotificationAction(identifier: "once", title: "Allow once", options: []),
    UNNotificationAction(identifier: "always", title: "Always allow", options: []),
    UNNotificationAction(identifier: "reject", title: "Deny", options: [.destructive]),
  ],
  intentIdentifiers: [],
  options: [.customDismissAction]
)
center.setNotificationCategories([category])

// Opened with no arguments (e.g. macOS relaunching us after a click): just quit soon.
if text.isEmpty {
  DispatchQueue.main.asyncAfter(deadline: .now() + 2) { finish(nil) }
} else {
  center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
    guard granted else { finish("denied") }
    let content = UNMutableNotificationContent()
    content.title = title
    if !subtitle.isEmpty { content.subtitle = subtitle }
    content.body = body
    if wantsActions { content.categoryIdentifier = "PERMISSION" }
    let request = UNNotificationRequest(identifier: requestID, content: content, trigger: nil)
    center.add(request) { error in
      if error != nil { finish("denied") }
      // Plain notifications are fire-and-forget.
      if !wantsActions { DispatchQueue.main.asyncAfter(deadline: .now() + 1) { finish(nil) } }
    }
  }
  // Give up waiting for a click after 30 minutes.
  if wantsActions { DispatchQueue.main.asyncAfter(deadline: .now() + 1800) { finish("timeout") } }
}

app.run()
