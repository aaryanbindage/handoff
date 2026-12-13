# Extras (Mac)

Optional add-ons so the Claude Code chats Handoff opens can use your Mac's screen while you're away, even
with the lid closed. None of them is on unless you install it, and each one comes off again:

    handoff extras                      # what's on
    handoff extras install all          # or: screen, deskhand, cover, lidwake
    handoff extras remove cover         # takes one off again

| Extra | What it does | Made by |
|---|---|---|
| [`screen`](screen/) | Screen tools (`mcp__screen__*`) for the chats Handoff opens: screenshots, mouse, keyboard | Handoff |
| [`deskhand`](deskhand/) | Deskhand as Claude's `computer` tool, in every Claude Code chat | Karam Lamba (MIT) |
| [`cover`](cover/) | A fake lock screen: the Mac never really locks, so Claude can still use the screen | Handoff |
| `lidwake` | Keeps the Mac running with the lid closed and no monitor | [aaryanbindage/Lidwake](https://github.com/aaryanbindage/Lidwake) |

Deskhand is included with its maker's permission. LidWake isn't bundled: installing it clones
[aaryanbindage/Lidwake](https://github.com/aaryanbindage/Lidwake) into `~/.claude-watch-notes/lidwake` (or
pulls that clone if it's already there). After that Handoff keeps it up to date: once a day, when a chat
or host starts, it pulls LidWake, and when that brings a new version it runs LidWake's installer again (at a
terminal, since it asks for your Mac password, and not while a LidWake session runs; otherwise it tells you
to run `handoff extras install lidwake`). Its own README explains it.

With LidWake on, a chat keeps going with the lid closed until the battery is at 10%, when the Mac sleeps. So
it doesn't just stop mid-note, Handoff watches the battery: at 15% it tells each chat to finish the step it's
on, save its work (committing it in a git repo) and call `watch_note_done`, so you get a summary on your watch
of what got done and what's left before the Mac sleeps. Notes that arrive while the battery is that low
carry the same warning, and plugging in clears it. To see the battery or stop LidWake from your phone, run
`lidwake remote`.

## What the install does

- **screen**: builds `screenctl` with `swiftc` and turns the screen tools on for new chats.
- **deskhand**: uses `/Applications/Deskhand.app`, or unzips the included copy to `~/Applications`; adds it
  to Claude Code as the `computer` MCP server (user scope) and allows `mcp__computer__computer`.
- **cover**: builds `cover` with `clang` into `~/.claude-watch-notes/bin`, starts it at login (LaunchAgent
  `com.handoff.cover`), and adds a Claude Code hook that lifts it while Claude uses the screen.
- **lidwake**: clones or pulls [aaryanbindage/Lidwake](https://github.com/aaryanbindage/Lidwake) (needs
  `git`), runs its own installer (it asks for your password once, for a sudoers rule that lets
  it run `pmset -a disablesleep 0|1`), then its Claude Code hook.

Changes to `~/.claude/settings.json` are backed up first, to `settings.json.handoff-backup`.

## What macOS still asks you

These switches can't be flipped for you:

- **Accessibility** and **Screen & System Audio Recording** for the app you run Claude in (Terminal,
  iTerm...), for `screen` and `deskhand`.
- **Accessibility** for `cover`, so it can take the keyboard when it isn't in front. The installer opens
  the right page and shows `cover` in Finder: drag it into the list and switch it on, then run
  `handoff extras cover restart`.

## Be aware

With these on, a chat can do anything you could do at the Mac, while nobody is watching. And with
`cover`, your Mac is only as locked as a program can make it: anyone who knows the shortcut below gets
in. It keeps out people who just open the lid, not people who know about it.
