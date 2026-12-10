// Friendly macOS notifications for opencode.
// Alerts when a chat finishes, asks a question, needs permission, or hits an error.
// Permission notifications have Allow once / Always allow / Deny buttons.
// Stays quiet while a terminal is the frontmost app, and for subagent sessions.
import type { Plugin } from "@opencode-ai/plugin"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { basename, join } from "node:path"
import { existsSync } from "node:fs"
import { homedir } from "node:os"

// Only send "done" for replies that took at least this long (unless they needed your input).
const DONE_MIN_SECONDS = 30

const TERMINALS = ["terminal", "iterm2", "ghostty", "kitty", "wezterm", "alacritty", "warp", "hyper"]

// Robot-icon notifier app, built from ~/.config/opencode/notifier/src/main.swift.
const NOTIFIER = join(homedir(), ".config/opencode/notifier/OpenCode.app/Contents/MacOS/OpenCode")

// Plain-English descriptions for permission requests.
const PERMISSIONS: Record<string, string> = {
  bash: "Wants to run a command",
  edit: "Wants to edit a file",
  read: "Wants to read a file",
  webfetch: "Wants to open a web page",
  websearch: "Wants to search the web",
  external_directory: "Wants to access a folder outside the project",
  task: "Wants to start a helper agent",
  skill: "Wants to load a skill",
}

// TERM_PROGRAM -> app name, so clicking a notification can bring the terminal forward.
const TERMINAL_APPS: Record<string, string> = {
  Apple_Terminal: "Terminal",
  "iTerm.app": "iTerm",
  ghostty: "Ghostty",
  WezTerm: "WezTerm",
  WarpTerminal: "Warp",
  vscode: "Visual Studio Code",
}

const run = (cmd: string, args: string[], timeout = 5000) =>
  new Promise<string>((resolve) =>
    execFile(cmd, args, { timeout }, (err, stdout) => resolve(err ? "" : stdout.trim())),
  )

// The tty this opencode session runs in (e.g. "/dev/ttys001"), found once.
let ownTty: Promise<string> | undefined
const getOwnTty = () =>
  (ownTty ??= (async () => {
    for (const pid of [process.pid, process.ppid]) {
      const tty = await run("ps", ["-o", "tty=", "-p", String(pid)])
      if (tty && !tty.includes("?")) return tty.startsWith("/dev/") ? tty : `/dev/${tty}`
    }
    return ""
  })())

// The tty of the tab you're looking at, for terminals that can report it.
const FRONT_TAB_TTY: Record<string, string> = {
  terminal: 'tell application "Terminal" to get tty of selected tab of front window',
  iterm2: 'tell application "iTerm" to get tty of current session of current window',
}

// True only when you're looking at *this* session: its terminal app is in front and,
// for Terminal/iTerm, its own tab is the selected one. Other tabs/windows don't count.
const terminalFocused = async () => {
  const app = (
    await run("osascript", [
      "-e",
      'tell application "System Events" to get name of first application process whose frontmost is true',
    ])
  ).toLowerCase()
  if (!TERMINALS.some((t) => app.includes(t))) return false
  const script = FRONT_TAB_TTY[app]
  const own = await getOwnTty()
  if (!script || !own) return true // can't tell tabs apart: assume you're looking
  const front = await run("osascript", ["-e", script])
  return !front || front === own
}

const focusTerminal = () => {
  const app = TERMINAL_APPS[process.env.TERM_PROGRAM ?? ""]
  if (app) run("open", ["-a", app])
}

const shorten = (text: string, max = 120) => {
  const clean = text.replace(/\s+/g, " ").trim()
  return clean.length > max ? clean.slice(0, max - 1) + "…" : clean
}

type Note = { title: string; subtitle: string; message: string }

// Fire-and-forget notification. Arguments go via argv, so text never needs escaping.
const notify = (n: Note) => {
  const args = [n.title, n.subtitle, shorten(n.message, 200)]
  if (existsSync(NOTIFIER)) return run(NOTIFIER, args)
  return run("osascript", [
    "-e",
    "on run argv",
    "-e",
    "display notification (item 3 of argv) with title (item 1 of argv) subtitle (item 2 of argv)",
    "-e",
    "end run",
    ...args,
  ])
}

// Notification with Allow once / Always allow / Deny. Calls onChoice with the button clicked.
const notifyWithActions = (n: Note, onChoice: (choice: string) => void): ChildProcess | undefined => {
  if (!existsSync(NOTIFIER)) {
    notify(n)
    return
  }
  const child = spawn(NOTIFIER, [n.title, n.subtitle, shorten(n.message, 200), "--actions"], {
    stdio: ["ignore", "pipe", "ignore"],
  })
  let out = ""
  child.stdout?.on("data", (d) => (out += d))
  child.on("close", () => onChoice(out.trim()))
  child.on("error", () => {})
  return child
}

export const Notify: Plugin = async ({ client, directory, serverUrl }) => {
  const folder = basename(directory || "") || "opencode"
  const sessions = new Map<string, { title?: string; child: boolean }>()
  const pending = new Map<string, ChildProcess>() // permission id -> waiting notifier
  const busySince = new Map<string, number>() // session id -> when the current reply started
  const neededInput = new Set<string>() // sessions that asked a question / permission this reply

  const markBusy = (id?: string) => {
    if (id && !busySince.has(id)) busySince.set(id, Date.now())
  }

  const session = async (id?: string) => {
    if (!id) return { child: false }
    const cached = sessions.get(id)
    if (cached) return cached
    try {
      const res: any = await client.session.get({ path: { id } })
      const info = { title: res?.data?.title as string | undefined, child: !!res?.data?.parentID }
      sessions.set(id, info)
      return info
    } catch {
      return { child: false }
    }
  }

  // Requests (permission / question ids) still waiting for an answer.
  const waiting = new Set<string>()

  // Resolves true once the terminal isn't frontmost while the request is still open,
  // false if it gets answered first. Checks every second, for up to 30 minutes.
  const whenAway = async (requestID: string) => {
    const deadline = Date.now() + 30 * 60 * 1000
    while (waiting.has(requestID) && Date.now() < deadline) {
      if (!(await terminalFocused())) return waiting.has(requestID)
      await new Promise((r) => setTimeout(r, 1000))
    }
    return false
  }

  // Returns the notification header for a session, or undefined if we should stay quiet.
  // With waitFor, waits until you leave the terminal (or the request is answered).
  const prepare = async (sessionID: string | undefined, title: string, message: string, waitFor?: string) => {
    const s = await session(sessionID)
    if (s.child) return
    if (waitFor ? !(await whenAway(waitFor)) : await terminalFocused()) return
    // Untitled chats get a generic "New session..." title; show the folder instead.
    const named = s.title && !/^new session/i.test(s.title)
    return { title, subtitle: named ? shorten(s.title!, 60) : folder, message }
  }

  const send = async (sessionID: string | undefined, title: string, message: string) => {
    const note = await prepare(sessionID, title, message)
    if (note) await notify(note)
  }

  const reply = async (sessionID: string, permissionID: string, response: "once" | "always" | "reject") => {
    try {
      const res: any = await client.postSessionIdPermissionsPermissionId({
        path: { id: sessionID, permissionID },
        body: { response },
      })
      if (!res?.error) return
    } catch {}
    // Fallback: newer endpoint.
    try {
      await fetch(new URL(`/permission/${permissionID}/reply`, serverUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reply: response }),
      })
    } catch {}
  }

  return {
    event: async ({ event }) => {
      const e = event as any
      const p = e.properties ?? {}
      switch (e.type) {
        case "session.status":
          if (p.status?.type === "busy") markBusy(p.sessionID)
          return

        case "session.idle": {
          const started = busySince.get(p.sessionID)
          const asked = neededInput.has(p.sessionID)
          busySince.delete(p.sessionID)
          neededInput.delete(p.sessionID)
          // Skip quick replies, unless they needed your input along the way.
          const seconds = started ? (Date.now() - started) / 1000 : Infinity
          if (seconds < DONE_MIN_SECONDS && !asked) return
          return send(p.sessionID, "✅ OpenCode is done", "Ready for your next message.")
        }

        case "question.asked": {
          markBusy(p.sessionID)
          neededInput.add(p.sessionID)
          const qs = p.questions ?? []
          const first = qs[0]?.question ?? "OpenCode has a question for you."
          const more = qs.length > 1 ? ` (+${qs.length - 1} more)` : ""
          if (p.id) waiting.add(p.id)
          // Run in the background so waiting never blocks other events.
          void prepare(p.sessionID, "❓ OpenCode has a question", first + more, p.id).then(
            (note) => note && notify(note),
          )
          return
        }

        case "question.replied":
        case "question.rejected":
          waiting.delete(p.requestID ?? p.id)
          return

        case "permission.asked": {
          const id: string | undefined = p.id
          markBusy(p.sessionID)
          neededInput.add(p.sessionID)
          const action = PERMISSIONS[p.permission] ?? `Wants to use ${p.permission ?? "a tool"}`
          const patterns: string[] = (p.patterns ?? []).filter((x: string) => x && x !== "*")
          const detail = patterns.length
            ? `: ${patterns[0]}${patterns.length > 1 ? ` (+${patterns.length - 1} more)` : ""}`
            : ""
          if (!id) return
          waiting.add(id)
          // Run in the background: waits until you leave the terminal, then for your click.
          void prepare(p.sessionID, "🔐 OpenCode needs your approval", action + detail, id).then((note) => {
            if (!note || !waiting.has(id)) return
            const child = notifyWithActions(note, (choice) => {
              pending.delete(id)
              if (choice === "once" || choice === "always" || choice === "reject") reply(p.sessionID, id, choice)
              else if (choice === "open") focusTerminal()
            })
            if (child) pending.set(id, child)
          })
          return
        }

        case "permission.replied": {
          // Answered in the terminal (or via a button): clear the notification.
          const id = p.permissionID ?? p.requestID
          waiting.delete(id)
          pending.get(id)?.kill("SIGTERM")
          pending.delete(id)
          return
        }

        case "session.error": {
          if (p.error?.name === "MessageAbortedError") return // you pressed Esc
          const msg = p.error?.data?.message ?? p.error?.name ?? "Unknown error"
          return send(p.sessionID, "❌ OpenCode hit an error", `Something went wrong: ${msg}`)
        }

        case "session.updated":
          if (p.info?.id) sessions.delete(p.info.id) // pick up renamed titles
          return
      }
    },
  }
}
