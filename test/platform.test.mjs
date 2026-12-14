// cli/platform.mjs on whatever this runs on (CI runs it on macOS, Linux and Windows).
// Run: node --test test/platform.test.mjs
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { cmdScript, claudeCommand, computerName, findProcesses, keepAwake, which, WINDOWS } from '../cli/platform.mjs'

const CLI = fileURLToPath(new URL('../cli/handoff.mjs', import.meta.url))
const sleep = ms => new Promise(r => setTimeout(r, ms))
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-platform-'))
const withEnv = (vars, fn) => {
  const old = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]))
  Object.assign(process.env, vars)
  try { return fn() } finally { for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v }
}

test('which finds programs on PATH, and nothing for a missing one', () => {
  assert.ok(which('node'))
  assert.equal(which('surely-not-a-real-program-xyz'), null)
})

test('claudeCommand: a .mjs stand-in runs with this Node', () => {
  withEnv({ CLAUDE_WATCH_NOTES_CLAUDE: '/x/fake-claude.mjs' }, () => assert.deepEqual(claudeCommand(), [process.execPath, '/x/fake-claude.mjs']))
})

test('claudeCommand on Windows: claude.cmd (npm) runs its cli.js with Node; claude.exe runs as is', { skip: !WINDOWS }, () => {
  const dir = tmp()
  fs.writeFileSync(path.join(dir, 'claude.cmd'), '@echo off\r\n')
  const cli = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
  fs.mkdirSync(path.dirname(cli), { recursive: true })
  fs.writeFileSync(cli, '')
  withEnv({ PATH: dir, CLAUDE_WATCH_NOTES_CLAUDE: '' }, () => assert.deepEqual(claudeCommand(), [process.execPath, cli]))
  const exeDir = tmp()
  fs.writeFileSync(path.join(exeDir, 'claude.exe'), '')
  withEnv({ PATH: exeDir, CLAUDE_WATCH_NOTES_CLAUDE: '' }, () => assert.deepEqual(claudeCommand(), [path.join(exeDir, 'claude.exe')]))
})

test('keepAwake wraps the command the way this system needs', () => {
  const argv = keepAwake(['claude', '--x'], 999999)
  if (process.platform === 'darwin') assert.deepEqual(argv, ['caffeinate', '-i', 'claude', '--x'])
  else if (argv[0] === 'systemd-inhibit') assert.deepEqual(argv.slice(-2), ['claude', '--x']) // Linux, where it's allowed
  else assert.deepEqual(argv, ['claude', '--x']) // Windows (a separate helper holds it), or Linux without systemd-inhibit
})

test('findProcesses finds another `handoff host` by its command line', async () => {
  const dir = tmp()
  const fake = path.join(dir, 'handoff.mjs')
  fs.writeFileSync(fake, 'setTimeout(() => {}, 60000)\n')
  const p = spawn(process.execPath, [fake, 'host', dir], { stdio: 'ignore', windowsHide: true })
  try {
    await sleep(500)
    assert.ok(findProcesses('node .*handoff(\\.mjs)? host').includes(p.pid))
    assert.ok(!findProcesses('node .*handoff(\\.mjs)? start').includes(p.pid))
  } finally { p.kill() }
})

test('computerName gives a name', () => assert.ok(computerName().length > 0))

test('cmdScript quotes paths and escapes what cmd.exe would expand', () => {
  const s = cmdScript('Claude: a&b 100%', { cwd: 'C:\\Users\\A B\\proj', argv: ['C:\\Program Files\\nodejs\\node.exe', 'C:\\x\\cli.js', '--resume', 'abc'] })
  assert.match(s, /^@echo off\r\ntitle Claude: a\^&b 100%%\r\n/)
  assert.match(s, /cd \/d "C:\\Users\\A B\\proj" \|\| exit \/b 1\r\n"C:\\Program Files\\nodejs\\node.exe" "C:\\x\\cli.js" "--resume" "abc"\r\n/)
  const t = cmdScript('Handoff: x', { tail: "C:\\logs\\it's.log" })
  assert.match(t, /Get-Content -LiteralPath 'C:\\logs\\it''s.log' -Tail 1000 -Wait/)
})

test('handoff start runs Claude Code (kept awake) with Handoff\'s server, on this system', async () => {
  const dir = tmp(), home = tmp(), log = path.join(dir, 'claude-args.json')
  const fake = path.join(dir, 'fake-claude.mjs')
  fs.writeFileSync(fake, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)))\n`)
  const r = spawnSync(process.execPath, [CLI, 'start', '--name', 'Test chat'], {
    cwd: dir, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_WATCH_NOTES_DIR: path.join(home, '.claude-watch-notes'),
      CLAUDE_WATCH_NOTES_CLAUDE: fake, CLAUDE_WATCH_NOTES_NO_WHISPER: '1', CLAUDE_WATCH_NOTES_NO_INHIBIT: '1' },
  })
  assert.equal(r.status, 0, r.stderr + r.stdout)
  assert.match(r.stdout, /as the chat "Test chat"/)
  const args = JSON.parse(fs.readFileSync(log, 'utf8'))
  const mcp = JSON.parse(args[args.indexOf('--mcp-config') + 1]) // survived intact, quotes and all
  assert.equal(mcp.mcpServers.handoff.command, process.execPath)
  assert.ok(fs.existsSync(mcp.mcpServers.handoff.args[0]))
})

test('relay keep (the Windows login item\'s supervisor) runs the agent and starts it again when it stops', async () => {
  const home = tmp(), dir = path.join(home, '.claude-watch-notes'), agents = path.join(dir, 'agents')
  fs.mkdirSync(agents, { recursive: true })
  const log = path.join(dir, 'agent.log')
  fs.writeFileSync(path.join(agents, 'test.agent.json'), JSON.stringify({ args: [process.execPath, '-e', 'console.log("ran")'], logFile: log, every: 0.2 }))
  const keep = spawn(process.execPath, [CLI, 'relay', 'keep', 'test.agent'], { env: { ...process.env, CLAUDE_WATCH_NOTES_DIR: dir, CLAUDE_WATCH_NOTES_NO_WHISPER: '1' }, stdio: 'ignore', windowsHide: true })
  try {
    const end = Date.now() + 10_000
    let runs = 0
    while (Date.now() < end && (runs = (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').match(/ran/g) || [] : []).length) < 3) await sleep(100)
    assert.ok(runs >= 3, `ran ${runs} times`)
    assert.equal(Number(fs.readFileSync(path.join(agents, 'test.agent.pid'), 'utf8')), keep.pid)
    // A second supervisor for the same label leaves it to the first.
    const again = spawnSync(process.execPath, [CLI, 'relay', 'keep', 'test.agent'], { env: { ...process.env, CLAUDE_WATCH_NOTES_DIR: dir }, timeout: 10_000 })
    assert.equal(again.status, 0)
  } finally { keep.kill() }
})

test('transcription setup off macOS says what to install when whisper-cli or ffmpeg is missing', { skip: process.platform === 'darwin' }, () => {
  const home = tmp()
  const r = spawnSync(process.execPath, [CLI, 'extras', 'install', 'whisper'], {
    encoding: 'utf8', timeout: 30_000, env: { ...process.env, PATH: path.dirname(process.execPath), HOME: home, USERPROFILE: home, CLAUDE_WATCH_NOTES_DIR: path.join(home, '.claude-watch-notes') },
  })
  assert.equal(r.status, 1, r.stdout + r.stderr)
  assert.match(r.stderr, /whisper-cli/)
  assert.match(r.stderr, WINDOWS ? /winget install ffmpeg/ : /package manager/)
})

test('logs past their size limit are moved to .1 (one old copy kept)', async () => {
  process.env.CLAUDE_WATCH_NOTES_LOG_MAX = '100'
  const { appendLog } = await import('../server/relay.mjs')
  const f = path.join(tmp(), 'chat.log')
  for (let i = 0; i < 30; i++) appendLog(f, `line ${i} ........\n`)
  assert.ok(fs.statSync(f).size <= 100 + 20)
  assert.ok(fs.existsSync(`${f}.1`))
  assert.ok(!fs.existsSync(`${f}.2`))
  delete process.env.CLAUDE_WATCH_NOTES_LOG_MAX
})

test('handoff doctor says what is wrong and how to fix it, and exits 1', () => {
  const home = tmp()
  const r = spawnSync(process.execPath, [CLI, 'doctor'], {
    encoding: 'utf8', timeout: 90_000,
    env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_WATCH_NOTES_DIR: path.join(home, '.claude-watch-notes'), CLAUDE_WATCH_NOTES_CLAUDE: path.join(home, 'no-such-claude.mjs') },
  })
  assert.equal(r.status, 1, r.stdout + r.stderr)
  assert.match(r.stdout, /✓ Node\.js/)
  assert.match(r.stdout, /✗ Paired with a watch: not paired yet\n\s+fix: .*handoff pair/)
  assert.match(r.stdout, /✗ Claude Code/)
  assert.match(r.stdout, /things to fix/)
})

test('keepRunning: a stray error or rejection is logged and the process carries on', () => {
  const relay = new URL('../server/relay.mjs', import.meta.url).href
  const script = `import { keepRunning } from ${JSON.stringify(relay)}
keepRunning((...a) => console.error(...a))
setTimeout(() => { throw new Error('boom') }, 10)
setTimeout(() => Promise.reject(new Error('nope')), 20)
setTimeout(() => console.log('still here'), 100)`
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 20_000, env: { ...process.env, CLAUDE_WATCH_NOTES_DIR: tmp() } })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /still here/)
  assert.match(r.stderr, /unexpected error \(carrying on\):.*boom/s)
  assert.match(r.stderr, /unexpected rejection \(carrying on\):.*nope/s)
})

test('readNotes caches notes but sees changes and removals, and hands out copies', () => {
  const dir = tmp()
  const notes = path.join(dir, 'notes')
  fs.mkdirSync(notes)
  const script = `import fs from 'node:fs'
const { readNotes } = await import(${JSON.stringify(new URL('../server/relay.mjs', import.meta.url).href)})
const f = ${JSON.stringify(path.join(notes, 'A.json'))}, g = ${JSON.stringify(path.join(notes, 'B.json'))}
const out = []
fs.writeFileSync(f, JSON.stringify({ id: 'A', status: 'new' }))
out.push(readNotes().map(n => n.status).join())
readNotes()[0].status = 'mutated'                       // a caller changing its copy
out.push(readNotes()[0].status)
fs.writeFileSync(f, JSON.stringify({ id: 'A', status: 'sent' })) // a change to the file
out.push(readNotes()[0].status)
fs.writeFileSync(f, JSON.stringify({ id: 'A', status: 'done', summary: 'x' }))
fs.writeFileSync(g, JSON.stringify({ id: 'B', status: 'new' }))
out.push(readNotes().map(n => n.id + ':' + n.status).sort().join())
fs.rmSync(g)
out.push(readNotes().map(n => n.id).join())
console.log(out.join('|'))`
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { ...process.env, CLAUDE_WATCH_NOTES_DIR: dir } })
  assert.equal(r.stdout.trim(), 'new|new|sent|A:done,B:new|A', r.stderr)
})
