# opencode-notifier

macOS notifications for [opencode](https://opencode.ai), with **Allow / Always allow / Deny buttons** for permission requests. You can approve a command without switching back to the terminal.

## Features

| Notification | When it appears | Actions |
|---|---|---|
| 🔐 **OpenCode needs your approval** | opencode asks for permission (running a command, editing a file, …) | **Allow once**, **Always allow**, **Deny** |
| ❓ **OpenCode has a question** | opencode asks you a question | Click to bring the terminal forward |
| ✅ **OpenCode is done** | A reply took 30 seconds or more, or needed your input along the way | — |
| ❌ **OpenCode hit an error** | A session fails (not when you cancel with Esc) | — |

- **Only when you're away:** a session stays quiet while you're looking at its own terminal tab. Other tabs, other windows and other apps count as "away" (tab detection works in Terminal and iTerm2).
- **Waits for you to leave:** approval and question notifications appear as soon as you switch away, and are removed if you answer in the terminal first.
- **Quiet chat:** short conversational replies don't trigger a "done" notification.
- **Main session only:** helper-agent (subagent) sessions don't notify.
- **Silent, with a robot icon:** it uses Automator's robot icon and plays no sounds.

## Requirements

- macOS
- opencode
- Xcode Command Line Tools, for the Swift compiler: `xcode-select --install`

## Installation

```bash
git clone https://github.com/saradinismarques/opencode-notifier.git
cd opencode-notifier

# 1. Install the plugin (opencode loads everything in this folder automatically)
mkdir -p ~/.config/opencode/plugins
cp plugins/notify.ts ~/.config/opencode/plugins/

# 2. Build the notifier app
mkdir -p ~/.config/opencode/notifier
cp -R notifier/* ~/.config/opencode/notifier/
~/.config/opencode/notifier/build.sh
```

Then restart opencode.

### First run

1. **Allow notifications.** Go to System Settings → Notifications → **OpenCode** (robot icon) and turn on **Allow notifications**. Setting the alert style to **Persistent** keeps the buttons on screen until you click one. With **Temporary**, hover over the banner and click **Options** to see the buttons.
2. **Allow Terminal to control Terminal.** If macOS asks whether Terminal can control Terminal (or iTerm), click **OK**. The plugin uses this to see which tab you're looking at.

## Configuration

Edit `~/.config/opencode/plugins/notify.ts` and restart opencode:

- `DONE_MIN_SECONDS` sets the minimum reply length before a "done" notification (default `30`).
- `PERMISSIONS` holds the plain-English descriptions for each permission type.
- The notification titles and messages are in the `event` handler near the bottom of the file.

If you change `notifier/src/main.swift`, rebuild the app with `~/.config/opencode/notifier/build.sh`.

## How it works

```
opencode ──events──▶ plugins/notify.ts ──argv──▶ OpenCode.app (Swift)
    ▲                       │                          │
    └──── permission reply ─┴───── stdout: once/always/reject/open ◀─ your click
```

- **`plugins/notify.ts`** is an opencode plugin. It listens for `permission.asked`, `question.asked`, `session.idle` and `session.error` events, decides whether to notify, and sends your button choice back to opencode through the plugin client.
- **`notifier/src/main.swift`** is a small background app built on `UNUserNotificationCenter`. It shows the notification, waits for a click, prints the choice to stdout and exits. It removes its notification when it's terminated, which happens when you answer in the terminal instead.
- **`notifier/build.sh`** compiles the Swift source into `OpenCode.app`, adds the robot icon from Automator, and ad-hoc signs the app.

## Troubleshooting

- **No notifications at all:** check that **OpenCode** is allowed in System Settings → Notifications, and that no Focus mode is on.
- **Notifications appear only in Notification Center:** set the alert style to Temporary or Persistent, turn off "Summarize notifications", and stop any screen sharing.
- **No buttons:** with Temporary banners, hover over the banner and click **Options**, or switch to Persistent.
- **Still quiet while you're in another tab:** make sure you allowed Terminal to control Terminal (System Settings → Privacy & Security → Automation).

## Uninstall

```bash
rm ~/.config/opencode/plugins/notify.ts
rm -rf ~/.config/opencode/notifier
```

Then restart opencode.

## License

MIT


