// OpenCode notifier: posts a macOS notification, optionally with permission buttons.
//
// Usage: OpenCode <title> <subtitle> <message> [--actions] [--id <identifier>]
//        OpenCode --clear <prefix>
//
// --id sets the notification identifier (default: random), so it can be cleared later.
// --clear removes every delivered notification whose identifier starts with <prefix>.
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
var wantsActions = false
var customID: String?
var clearPrefix: String?
var text: [String] = []
var i = 0
while i < args.count {
  switch args[i] {
  case "--actions": wantsActions = true
  case "--id" where i + 1 < args.count: customID = args[i + 1]; i += 1
  case "--clear" where i + 1 < args.count: clearPrefix = args[i + 1]; i += 1
  default: text.append(args[i])
  }
  i += 1
}
let title = text.count > 0 ? text[0] : "OpenCode"
let subtitle = text.count > 1 ? text[1] : ""
let body = text.count > 2 ? text[2] : ""
let requestID = customID ?? UUID().uuidString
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

if let prefix = clearPrefix {
  // Remove this session's notifications from the screen and Notification Center.
  center.getDeliveredNotifications { delivered in
    let ids = delivered.map(\.request.identifier).filter { $0.hasPrefix(prefix) }
    if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { finish(String(ids.count)) }
  }
} else if text.isEmpty {
  // Opened with no arguments (e.g. macOS relaunching us after a click): just quit soon.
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
