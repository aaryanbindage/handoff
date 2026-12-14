// What differs between macOS, Linux and Windows for the `handoff` command: finding and starting Claude
// Code, keeping the computer awake while a chat runs, finding other Handoff processes, and opening a
// terminal window. Everything else in Handoff is plain Node and works the same everywhere.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const WINDOWS = process.platform === 'win32'
export const MAC = process.platform === 'darwin'

// The first `name` on PATH (on Windows, with PATHEXT's extensions), or null.
export function which(name) {
  if (path.isAbsolute(name)) return fs.existsSync(name) ? name : null
  const exts = WINDOWS ? ['', ...(process.env.PATHEXT || '.EXE;.CMD;.BAT').toLowerCase().split(';')] : ['']
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const f = path.join(dir, name + ext)
      try {
        if (WINDOWS) { if (fs.statSync(f).isFile()) return f } else { fs.accessSync(f, fs.constants.X_OK); return f }
      } catch {}
    }
  }
  return null
}

// How to start Claude Code, as [file, ...leading args]. On Windows `claude` is usually claude.exe (the native
// installer), or claude.cmd (npm), which Node can't start without cmd.exe, and cmd.exe would mangle the JSON
// Handoff passes with --mcp-config. So for claude.cmd this runs the cli.js it wraps with this same Node.
// CLAUDE_WATCH_NOTES_CLAUDE (tests) may also be a .mjs/.js file, run with Node.
export function claudeCommand() {
  const c = process.env.CLAUDE_WATCH_NOTES_CLAUDE || 'claude'
  if (/\.[cm]?js$/.test(c)) return [process.execPath, c]
  if (!WINDOWS) return [c.includes('/') ? c : which(c) || c]
  const found = which(c)
  if (found && /\.(cmd|bat)$/i.test(found)) {
    const cli = path.join(path.dirname(found), 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
    if (fs.existsSync(cli)) return [process.execPath, cli]
  }
  if (found && /\.exe$/i.test(found)) return [found]
  const native = path.join(os.homedir(), '.local', 'bin', 'claude.exe') // the native installer's default
  if (fs.existsSync(native)) return [native]
  return [found || c]
}

// systemd-inhibit needs logind and permission to block sleep, which a server, container or SSH session may not
// have; then it fails, and Claude would never start. So it's only used after a quick try succeeds.
let inhibitOk
function inhibitWorks() {
  if (inhibitOk !== undefined) return inhibitOk
  if (process.env.CLAUDE_WATCH_NOTES_NO_INHIBIT || !which('systemd-inhibit')) return (inhibitOk = false)
  try {
    execFileSync('systemd-inhibit', ['--what=idle:sleep', '--who=Handoff', '--why=check', '--mode=block', 'true'], { stdio: 'ignore', timeout: 5000 })
    return (inhibitOk = true)
  } catch { return (inhibitOk = false) }
}

// How keepAwake will do it here, for `handoff doctor`: a description, or null if it can't.
export function stayAwakeMethod() {
  if (MAC) return which('caffeinate') ? 'caffeinate' : null
  if (WINDOWS) return which('powershell.exe') || which('powershell') ? 'the Windows power settings API' : null
  return inhibitWorks() ? 'systemd-inhibit' : null
}

// Keeps the computer from going to sleep on its own while `pid` runs (the lid closing is LidWake's job).
// macOS: caffeinate -i. Linux: systemd-inhibit, where there is one. Windows: SetThreadExecutionState,
// held by a hidden PowerShell that waits for `pid`. Returns [file, ...args] to run `argv` that way, or argv.
export function keepAwake(argv, pid = process.pid) {
  if (MAC) return ['caffeinate', '-i', ...argv]
  if (process.platform === 'linux' && inhibitWorks()) {
    return ['systemd-inhibit', '--what=idle:sleep', '--who=Handoff', '--why=Claude is working on notes from your watch', '--mode=block', ...argv]
  }
  if (WINDOWS) {
    const ps = 'Add-Type -Namespace Handoff -Name Power -MemberDefinition \'[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);\'; ' +
      `[void][Handoff.Power]::SetThreadExecutionState(2147483649); try { Wait-Process -Id ${Number(pid)} } catch {}`
    try { spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'ignore', detached: true, windowsHide: true }).unref() } catch {}
  }
  return argv
}

// PIDs (other than ours) of processes whose command line matches `pattern` (an extended regex). pgrep -f on
// macOS and Linux. On Windows the command lines come from CIM; they quote paths ("C:\...\node.exe"
// "C:\...\handoff.mjs" host), so they're matched with the quotes and .exe taken out and / for \.
export function findProcesses(pattern) {
  try {
    if (!WINDOWS) {
      return execFileSync('pgrep', ['-f', pattern], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        .split('\n').map(Number).filter(p => p && p !== process.pid)
    }
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 15_000 })
    const re = new RegExp(pattern)
    return out.split(/\r?\n/).map(l => /^(\d+) (.*)$/.exec(l)).filter(Boolean)
      .map(([, pid, cmd]) => ({ pid: Number(pid), cmd: cmd.replace(/"/g, '').replace(/\\/g, '/').replace(/node\.exe/ig, 'node') }))
      .filter(r => r.pid !== process.pid && re.test(r.cmd)).map(r => r.pid)
  } catch { return [] }
}

export function computerName() {
  if (MAC) try { return execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8' }).trim() } catch {}
  return process.env.COMPUTERNAME || os.hostname().replace(/\.local$/, '') || 'Computer'
}

// A new terminal window titled `title`, in `cwd`, running `argv`, or with `tail`, following that file.
// macOS: Terminal, running `sh` (Handoff's one-shot script, which deletes itself). Linux: the desktop's
// terminal running the same script, if there is a desktop. Windows: a console window running the same
// thing as a .cmd script. Returns false if there was nowhere to open it.
// cmd.exe quoting: paths can't contain ", and % is doubled so it isn't expanded in a script.
const cq = v => `"${String(v).replace(/%/g, '%%')}"`
const cmdTitle = t => String(t).replace(/[\^&|<>()%"]/g, c => c === '%' ? '%%' : '^' + c)
export function cmdScript(title, { cwd, argv, tail }) {
  return ['@echo off', `title ${cmdTitle(title)}`,
    ...(tail
      ? [`powershell.exe -NoProfile -Command "Get-Content -LiteralPath '${String(tail).replace(/'/g, "''").replace(/%/g, '%%')}' -Tail 1000 -Wait"`]
      : [`cd /d ${cq(cwd)} || exit /b 1`, argv.map(cq).join(' ')]),
    '(goto) 2>nul & del "%~f0"'].join('\r\n') + '\r\n'
}
const LINUX_TERMINALS = [
  ['x-terminal-emulator', '-e'], ['gnome-terminal', '--'], ['konsole', '-e'], ['xfce4-terminal', '-x'],
  ['kitty'], ['alacritty', '-e'], ['wezterm', 'start', '--'], ['foot'], ['xterm', '-e'],
]
export function openTerminalWindow(sh, title, what, onError = () => {}) {
  if (WINDOWS) {
    const file = path.join(os.tmpdir(), `handoff-${process.pid}-${Date.now()}.cmd`)
    fs.writeFileSync(file, cmdScript(title, what))
    const child = spawn('cmd.exe', ['/d', '/c', `start "" cmd.exe /d /c "${file}"`],
      { stdio: 'ignore', detached: true, windowsHide: true, windowsVerbatimArguments: true })
    child.on('error', onError)
    child.unref()
    return true
  }
  const file = path.join(os.tmpdir(), `handoff-${process.pid}-${Date.now()}.command`)
  fs.writeFileSync(file, sh, { mode: 0o700 })
  if (MAC) {
    spawn('open', ['-a', 'Terminal', file], { stdio: 'ignore' }).on('error', onError)
    return true
  }
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) { fs.rmSync(file, { force: true }); return false }
  const pick = [process.env.TERMINAL ? [process.env.TERMINAL, '-e'] : null, ...LINUX_TERMINALS].filter(Boolean).find(([t]) => which(t))
  if (!pick) { fs.rmSync(file, { force: true }); return false }
  const child = spawn(pick[0], [...pick.slice(1), '/bin/sh', file], { stdio: 'ignore', detached: true })
  child.on('error', onError)
  child.unref()
  return true
}
