#!/usr/bin/env node
// handoff: zero-dependency MCP server + Claude Code channel.
// Receives end-to-end encrypted ideas jotted on Apple Watch (relayed via ntfy)
// and pushes them into the running Claude Code session. What goes back to the watch, encrypted
// with the same key, is an optional one-line suggested next prompt, an optional screenshot (or GIF) of what
// Claude changed and, in `handoff start` sessions, permission prompts to answer from the wrist
// (never Claude's response).
//
//   node handoff.mjs         # MCP server (Claude Code spawns this)
//   node handoff.mjs pair CODE  # pair with the watch showing CODE
//   node handoff.mjs pair       # show a code to type on the watch (Hand-Off 1.0)
//
// This file never launches other programs. The `handoff` terminal command (../cli/) does that.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { computerName, which } from '../cli/platform.mjs'
import { CONFIG, DIR, NOTES, RELAY, claimLost, keepRunning, readNotes, flushOutbox, queueBack, ownRelay, currentClaim, events, noteFile, open, readConfig, RESCUED, housekeeping, mediaKind, reclaim, runDueSchedules, saveNote, saveSchedules, seal, sendRecapIfDue, tryClaim, writeAtomic } from './relay.mjs'

const CURSOR = path.join(DIR, 'cursor')

// ---------- pair ----------
// Code -> (pairing key, pairing topic) via HKDF. The watch derives the same pair,
// posts its freshly generated topic+key sealed with the pairing key, and waits for our ack.
// The watch shows the code and the user types it here; Hand-Off 1.0 works the other way around
// (we show a code to type on the watch). Either way the watch's offer is cached on the relay,
// so it doesn't matter which side starts first.
// ---------- pair nearby (experimental) ----------
// No code to type: the Mac announces itself on the local network (Bonjour, _handoff._tcp) and a
// watch on the same Wi-Fi finds it. They agree on a key with X25519 over plain HTTP, and both show a
// 6-digit number from it; you check they match on the Mac, which is what stops someone else on the
// network from pairing in the middle. Then the watch sends the same offer it would send through the
// relay, sealed with that key, and gets the same ack. Nothing goes through ntfy.sh.
if (process.argv[2] === 'pair' && process.argv[3] === '--nearby') {
  const http = await import('node:http')
  const { execFileSync, spawn } = await import('node:child_process')
  const readline = await import('node:readline/promises')
  const mac = crypto.generateKeyPairSync('x25519')
  const macPub = mac.publicKey.export({ type: 'spki', format: 'der' })
  let session // { key, sas } once a watch said hello
  let busy = false
  const name = computerName()
  const body = req => new Promise((resolve, reject) => {
    let d = ''
    req.on('data', c => { d += c; if (d.length > 64 * 1024) { req.destroy(); reject(new Error('too big')) } })
    req.on('end', () => resolve(d))
  })
  const reply = (res, code, obj) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(obj))
  const ask = async question => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    try { return /^y(es)?$/i.test((await rl.question(question)).trim()) } finally { rl.close() }
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'POST' && req.url === '/hello') {
        // A watch's public key; ours back. A new hello replaces an unconfirmed one.
        if (busy) return reply(res, 409, { error: 'busy' })
        const watchPub = Buffer.from(JSON.parse(await body(req)).pub, 'base64')
        const shared = crypto.diffieHellman({ privateKey: mac.privateKey, publicKey: crypto.createPublicKey({ key: watchPub, format: 'der', type: 'spki' }) })
        const derive = (info, n) => Buffer.from(crypto.hkdfSync('sha256', shared, 'handoff-nearby', info, n))
        const sas = String(derive(Buffer.concat([Buffer.from('sas'), watchPub, macPub]), 4).readUInt32BE() % 1_000_000).padStart(6, '0')
        session = { key: derive('key', 32), sas }
        return reply(res, 200, { pub: macPub.toString('base64'), name })
      }
      if (req.method === 'POST' && req.url === '/offer') {
        if (!session || busy) return reply(res, 409, { error: 'say hello first' })
        const { key, sas } = session
        let p
        try { p = open(await body(req), key) } catch { return reply(res, 400, { error: 'not sealed with our key' }) }
        const topicOK = typeof p.topic === 'string' && p.topic.startsWith(`${RELAY}/cw-`) && /^[0-9a-f]{32}$/.test(p.topic.slice(RELAY.length + 4))
        if (typeof p.n !== 'string' || Buffer.from(String(p.key), 'base64').length !== 32 || !topicOK) return reply(res, 400, { error: 'bad offer' })
        busy = true
        const ok = await ask(`\n  A watch wants to pair. Does it show  ${sas.slice(0, 3)} ${sas.slice(3)} ?  [y/N] `)
        if (!ok) { busy = false; session = null; console.log('  Not paired. Waiting for another watch…'); return reply(res, 403, { error: 'refused' }) }
        const own = p.moves === true ? await reachable(ownRelay()) : null
        const topicURL = own ? `${own}${p.topic.slice(RELAY.length)}` : p.topic
        fs.mkdirSync(DIR, { recursive: true, mode: 0o700 })
        writeAtomic(CONFIG, JSON.stringify({ topicURL, key: p.key }, null, 2), 0o600)
        res.writeHead(200, { 'content-type': 'text/plain' }).end(seal(own ? { ack: p.n, relay: own } : { ack: p.n }, key))
        console.log(`  Paired${own ? `, through your own relay (${own})` : ''}. Running Claude Code sessions pick this up automatically.\n\n  Next: handoff start\n`)
        setTimeout(() => process.exit(0), 500)
        return
      }
      reply(res, 404, { error: 'not found' })
    } catch (e) {
      if (!res.headersSent) reply(res, 400, { error: String(e.message) })
    }
  })
  await new Promise(r => server.listen(Number(process.env.CLAUDE_WATCH_NOTES_NEARBY_PORT) || 0, '0.0.0.0', r))
  const port = server.address().port
  // Bonjour: dns-sd on macOS (and Windows with Bonjour installed), Avahi on Linux. It keeps announcing until we exit.
  const [bonjour, ...bonjourArgs] = which('dns-sd') ? ['dns-sd', '-R', name, '_handoff._tcp', 'local', String(port), 'v=1']
    : which('avahi-publish-service') ? ['avahi-publish-service', name, '_handoff._tcp', String(port), 'v=1'] : [null]
  if (!bonjour && !process.env.CLAUDE_WATCH_NOTES_NO_BONJOUR) console.error('  No Bonjour here (dns-sd, or avahi-publish-service on Linux), so the watch can\'t find this computer. Use handoff pair CODE instead.')
  const dnssd = process.env.CLAUDE_WATCH_NOTES_NO_BONJOUR || !bonjour ? null : spawn(bonjour, bonjourArgs, { stdio: 'ignore', windowsHide: true })
  dnssd?.on('error', () => {})
  process.on('exit', () => dnssd?.kill())
  console.log(`\n  Pairing nearby (experimental) as "${name}", port ${port}.\n\n` +
    '  On the watch: open Hand-Off, tap "Find my Mac", and pick this Mac. Both will show a number.\n  Waiting up to 10 minutes…\n')
  setTimeout(() => { console.error('  Timed out. Run handoff pair --nearby again.'); process.exit(1) }, Number(process.env.CLAUDE_WATCH_NOTES_PAIR_TIMEOUT_MS) || 600_000)
  await new Promise(() => {}) // the server runs until paired or timed out
}

// ---------- pair by picking the watch (Hand-Off 1.5 and later) ----------
// `handoff pair` lists the watches showing their pairing code on the same internet connection; you
// pick yours and approve on the watch. Apple Watch apps can't use Bonjour, so "the same network" is
// "the same public address": both look it up and meet on a lobby topic derived from it. In the lobby
// a watch says hello with an X25519 public key; we answer the one you pick with ours, and both show a
// 6-digit number from the shared secret, which you check on the watch before approving (that's what
// stops someone else behind the same address from pairing in the middle). Then the watch sends the
// same offer as with a code, sealed with that key, and gets the same ack. Typing the code still works,
// and older watches only have the code. Exit status 3: show a code to type on the watch instead.
const LOBBY_IP = 'https://api.ipify.org' // IPv4 only, so the watch and the Mac get the same answer
const lobbyURL = ip => `${RELAY}/cwp-${Buffer.from(crypto.hkdfSync('sha256', ip, 'handoff-lobby', 'topic', 16)).toString('hex')}`
function lobbySession(shared, watchPub, macPub) {
  const derive = (info, n) => Buffer.from(crypto.hkdfSync('sha256', shared, 'handoff-lobby', Buffer.concat([Buffer.from(info), watchPub, macPub]), n))
  return { key: derive('key', 32), number: String(derive('sas', 4).readUInt32BE() % 1_000_000).padStart(6, '0') }
}
if (process.argv[2] === 'pair' && process.argv[3] === '--lobby') {
  const readline = await import('node:readline')
  const { execFileSync, spawn } = await import('node:child_process')
  const name = computerName()
  let ip = process.env.CLAUDE_WATCH_NOTES_LOBBY_IP
  if (!ip) try { ip = (await (await fetch(LOBBY_IP, { signal: AbortSignal.timeout(10_000) })).text()).trim() } catch {}
  const lobby = ip && /^[\d.:a-f]{3,45}$/i.test(ip) ? lobbyURL(ip) : null
  const mac = crypto.generateKeyPairSync('x25519')
  const macPub = Buffer.from(mac.publicKey.export({ format: 'jwk' }).x, 'base64url')
  // {id, name, pub, seen}, in the order they said hello. A watch whose pairing screen is open says hello
  // every 20 seconds, so one not heard from in 45 seconds is gone (closed, paired, or an older try).
  let watches = []
  const QUIET_MS = 45_000
  const list = () => say(watches.length
    ? '  ' + watches.map((w, i) => `${i + 1}. ${w.name}`).join('\n  ')
    : '  (No watches waiting right now.)')
  let picked = null // {id, key, number}: waiting for that watch's approval
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  // While a picked watch is being approved, the prompt says so instead of asking for a code again.
  const say = text => {
    readline.clearLine(process.stdout, 0); readline.cursorTo(process.stdout, 0); console.log(text)
    rl.setPrompt(picked ? '  Waiting for the watch… ' : '  Number or code: ')
    rl.prompt(true)
  }
  const send = obj => fetch(lobby, { method: 'POST', body: JSON.stringify(obj) }).then(r => r.ok, () => false)
  const done = code => { rl.close(); process.exit(code) }

  rl.setPrompt('  Number or code: ')
  console.log(lobby
    ? '\n  Open Hand-Off on your watch. Watches on this network show up here (Hand-Off 1.5 and later):\n'
    : "\n  Couldn't look for watches on this network.\n")
  console.log('  Type the number of yours, or the code your watch shows. (Press Return if your watch asks you for a code.)\n')
  rl.prompt()

  rl.on('line', async line => {
    const t = line.trim()
    if (!t) return done(3)
    if (/^\d{1,2}$/.test(t)) {
      const w = watches[Number(t) - 1]
      if (!w) return say(`  There's no watch ${t}.`)
      const shared = crypto.diffieHellman({ privateKey: mac.privateKey, publicKey: crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: w.pub.toString('base64url') }, format: 'jwk' }) })
      picked = { id: w.id, ...lobbySession(shared, w.pub, macPub) }
      if (!await send({ pick: w.id, pub: macPub.toString('base64'), name })) { picked = null; return say("  Couldn't reach the relay. Try again.") }
      return say(`\n  Now approve on the watch. Check it shows  ${picked.number.slice(0, 3)} ${picked.number.slice(3)}  (if not, don't approve).\n`)
    }
    const code = [...t.toUpperCase()].filter(ch => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'.includes(ch)).join('')
    if (code.length !== 8) return say('  Type a watch\'s number, or an 8-character code like K7QX-M2PA.')
    rl.close()
    spawn(process.execPath, [process.argv[1], 'pair', code], { stdio: 'inherit' }).on('exit', c => process.exit(c ?? 1))
  })
  rl.on('SIGINT', () => done(1))

  setTimeout(() => { say('  Timed out. Run handoff pair again.'); done(1) }, Number(process.env.CLAUDE_WATCH_NOTES_PAIR_TIMEOUT_MS) || 600_000)
  if (lobby) {
    ;(async () => {
      setInterval(() => {
        const left = watches.filter(w => Date.now() - w.seen < QUIET_MS || w.id === picked?.id)
        if (left.length === watches.length) return
        watches = left
        say('  Watches now:'); list()
      }, 5000).unref()
      for (let since = '45s'; ;) { // recent hellos only: watches say it again every 20 seconds
        try {
          for await (const ev of events(`${lobby}/json?since=${since}`, new AbortController().signal)) {
            if (ev.event !== 'message') continue
            since = ev.id
            let m
            try { m = JSON.parse(ev.message) } catch { continue }
            const seen = (Number(ev.time) || Date.now() / 1000) * 1000
            const known = typeof m.hello === 'string' && watches.find(w => w.id === m.hello)
            if (known) known.seen = Math.max(known.seen, seen)
            else if (typeof m.hello === 'string' && /^[0-9a-f]{16}$/.test(m.hello) && Date.now() - seen < QUIET_MS) {
              const pub = Buffer.from(String(m.pub), 'base64')
              if (pub.length !== 32) continue
              watches.push({ id: m.hello, name: String(m.name || 'Watch').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 40), pub, seen })
              say(`  ${watches.length}. ${watches.at(-1).name}`)
            } else if (picked && m.no === picked.id) {
              picked = null
              say('  The watch said no. Pick again, or type the code.')
            } else if (picked && m.offer === picked.id) {
              let p
              try { p = open(String(m.box), picked.key) } catch { continue }
              const topicOK = typeof p.topic === 'string' && p.topic.startsWith(`${RELAY}/cw-`) && /^[0-9a-f]{32}$/.test(p.topic.slice(RELAY.length + 4))
              if (typeof p.n !== 'string' || Buffer.from(String(p.key), 'base64').length !== 32 || !topicOK) continue
              const own = p.moves === true ? await reachable(ownRelay()) : null
              const topicURL = own ? `${own}${p.topic.slice(RELAY.length)}` : p.topic
              if (!await send({ ack: picked.id, box: seal(own ? { ack: p.n, relay: own } : { ack: p.n }, picked.key) })) { say("  Couldn't answer the watch. Try again."); continue }
              fs.mkdirSync(DIR, { recursive: true, mode: 0o700 })
              writeAtomic(CONFIG, JSON.stringify({ topicURL, key: p.key }, null, 2), 0o600)
              say(`  Paired${own ? `, through your own relay (${own})` : ''}. Running Claude Code sessions pick this up automatically.\n\n  Next: handoff start\n`)
              return done(0)
            }
          }
        } catch {}
        await new Promise(r => setTimeout(r, 3000))
      }
    })()
  }
  await new Promise(() => {}) // until paired, a code is typed, or timed out
}

if (process.argv[2] === 'pair') {
  const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // no 0/O, 1/I/L
  const typed = process.argv[3]
  const code = typed !== undefined
    ? [...typed.toUpperCase()].filter(ch => ALPHABET.includes(ch)).join('')
    : process.env.CLAUDE_WATCH_NOTES_PAIR_CODE ||
      Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('')
  if (code.length !== 8) {
    console.error('  Codes are 8 letters and digits, like K7QX-M2PA.')
    process.exit(1)
  }
  const derive = (info, n) => Buffer.from(crypto.hkdfSync('sha256', code, 'claude-watch-notes-pair', info, n))
  const pk = derive('key', 32)
  const pairURL = `${RELAY}/cwp-${derive('topic', 16).toString('hex')}`

  if (typed !== undefined) console.log('\n  Looking for your watch…\n')
  else console.log(`\n  Pairing code:  ${code.slice(0, 4)}-${code.slice(4)}\n\n  Open the app on your watch and enter it. Waiting up to 10 minutes…\n`)
  try {
    // The pairing topic is derived from a fresh random code, so everything on it is from this attempt.
    // A watch already showing the code has posted its offer, so a typed code needs only a short wait.
    const timeout = AbortSignal.timeout(Number(process.env.CLAUDE_WATCH_NOTES_PAIR_TIMEOUT_MS) || (typed !== undefined ? 60_000 : 600_000))
    for await (const ev of events(`${pairURL}/json?since=all`, timeout)) {
      if (ev.event !== 'message') continue
      let p
      try { p = open(ev.message, pk) } catch { continue }
      const topicOK = typeof p.topic === 'string' && p.topic.startsWith(`${RELAY}/cw-`) &&
        /^[0-9a-f]{32}$/.test(p.topic.slice(RELAY.length + 4))
      if (typeof p.n !== 'string' || Buffer.from(String(p.key), 'base64').length !== 32 || !topicOK) continue
      // Watches that can move (Hand-Off 1.3 and later say so) move to your own relay, if it's up.
      // The ack tells the watch where; the topic name stays the same.
      const own = p.moves === true ? await reachable(ownRelay()) : null
      const topicURL = own ? `${own}${p.topic.slice(RELAY.length)}` : p.topic
      const res = await fetch(pairURL, { method: 'POST', body: seal(own ? { ack: p.n, relay: own } : { ack: p.n }, pk) })
      if (!res.ok) {
        console.error(res.status === 429
          ? '  ntfy.sh didn\'t let the answer to your watch through: this internet connection used up its messages\n' +
            '  for today. Try again later, or from another network (like a phone hotspot).'
          : `  The relay refused the answer to your watch (HTTP ${res.status}). Try again.`)
        process.exit(1)
      }
      fs.mkdirSync(DIR, { recursive: true, mode: 0o700 })
      writeAtomic(CONFIG, JSON.stringify({ topicURL, key: p.key }, null, 2), 0o600)
      console.log(`  Paired${own ? `, through your own relay (${own})` : ''}. Running Claude Code sessions pick this up automatically.\n\n  Next: handoff start\n`)
      if (ownRelay() && !own) console.log(p.moves === true
        ? `  Your own relay (${ownRelay()}) didn't answer, so this pairing uses ntfy.sh. Check it with: handoff relay status\n`
        : '  This watch app is too old for your own relay, so it uses ntfy.sh. Update Hand-Off and pair again.\n')
      process.exit(0)
    }
  } catch (e) {
    if (e.name !== 'TimeoutError') console.error(`  ${e.message}`)
    else if (typed !== undefined) console.error('  No watch answered. Check the code on your watch (it changes after 10 minutes) and try again.')
    else console.error('  Timed out. Run pair again for a new code.')
  }
  process.exit(1)
}

// The relay's address if it answers its health check, else null.
async function reachable(url) {
  if (!url) return null
  try { return (await fetch(`${url}/v1/health`, { signal: AbortSignal.timeout(10_000) })).ok ? url.replace(/\/+$/, '') : null } catch { return null }
}

// ---------- MCP over stdio ----------
fs.mkdirSync(NOTES, { recursive: true, mode: 0o700 })

const out = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
const log = (...a) => process.stderr.write(`[handoff] ${a.join(' ')}\n`)
let ready = false
// Sessions `handoff start` opens run this server and listen on the channel (it sets this).
// Others that run it (`handoff inbox`, host chats) must not claim notes they'd ignore.
const CHANNEL = process.env.CLAUDE_WATCH_NOTES_CHANNEL === '1'
// The chat's name on the watch (`handoff start --name`, else the project folder). Notes sent
// to a chat by name only go to sessions with that name; notes sent to "any chat" go to any of them.
const NAME = (process.env.CLAUDE_WATCH_NOTES_NAME || path.basename(process.cwd()) || 'Claude').slice(0, 40)
const forMe = n => !n.to || n.to === NAME

const INSTRUCTIONS = `Ideas the user jotted on their Apple Watch arrive from this server as <channel note_id="..." at="..."> events.
The user is away from the computer and will not see or answer questions: treat each note as a task to complete autonomously in the current project, making reasonable assumptions (write them down in your final summary). Notes are terse, dictated, and may contain transcription errors.
If an action is blocked or denied by the permission system, do not retry it or look for a way around it: skip that step, finish what you can, and list what was blocked in your summary for the user to do when they get home.
Claude's full response is never sent to the watch, only the summary. Every note must end with a call to watch_note_done with its note_id and a short summary, including quick questions (put the answer in the summary) and notes you decide not to act on. Answering in the terminal alone is not enough: the user isn't there, and watch_note_done is how the result is saved for them and how the summary and suggestion reach the watch. The summary is shown in full under the note on the watch, so write it as plain text with no Markdown; for a question, put the whole answer in it.
You may also pass a suggestion: the one prompt the user would most likely send next, written as the user would type it (under 80 characters, e.g. "add tests for the new parser"). It appears on the watch with an Accept suggestion button that sends it back to you as a new note. Leave it out when there's no obvious next step.
When the note changed something the user can look at (a web page, an app's screen), you may also pass image: the absolute path of a screenshot of it, which the user sees on their watch. Make it yourself, for example with headless Chrome (--headless --screenshot=FILE --window-size=1280,800 URL), then shrink it with \`sips -Z 480 -s format jpeg -s formatOptions 70 FILE --out SMALL.jpg\`. It must be a PNG or JPEG under 300 KB. To show something moving (a game, an animation), pass a short MP4 clip instead, under 4 MB: record a video of it (for example with Playwright's recordVideo or \`screencapture -v -V 5 FILE.mov\`), then make the clip with \`ffmpeg -y -t 6 -i VIDEO -vf "fps=30,scale=480:-2" -c:v libx264 -pix_fmt yuv420p -c:a aac -b:a 64k -movflags +faststart CLIP.mp4\`. If watch_note_done says the watch can't play videos, send a GIF instead, as it says. Keep the quality: if it's over 4 MB, make the clip shorter (a smaller -t) rather than lowering the size or frame rate. Leave it out when there's nothing to see.
If you hit a real choice only the user can make (which of two designs, whether to delete something), you may ask with watch_ask: a short question and 2 to 4 short answers, which they tap on their watch. It waits for the answer (5 minutes by default); if none comes, decide yourself and say so in your summary. Ask at most once or twice per note, and never about something you can reasonably decide.
If a message says the user tapped Stop on their watch, stop working on the current note right away: don't start anything new, and call watch_note_done with what was done so far.
Notes with source="email" were emailed by the user instead: the summary is emailed back to them, so write it for them to read.
Notes with source="schedule" are recurring tasks the user set up on the watch; they come back on schedule, so do this run's work only.
Notes with screenshots="off": the user turned screenshots off on the watch, so don't make or pass an image.
If you were not started as a channel, call watch_inbox to fetch pending notes.`

const TOOLS = [
  {
    name: 'watch_inbox',
    description: 'List ideas from the Apple Watch that are not done yet.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'watch_note_done',
    description: 'Mark a watch note as done, with a short summary of what was done (shown under the note on the watch; for emailed notes it is emailed back).',
    inputSchema: {
      type: 'object',
      properties: {
        note_id: { type: 'string' },
        summary: { type: 'string', description: 'Plain text, no Markdown: shown in full under the note on the watch. For a question, the whole answer.' },
        suggestion: { type: 'string', description: 'Optional: the next prompt the user would most likely send, as they would type it (under 80 characters). Shown on the watch with an Accept suggestion button.' },
        image: { type: 'string', description: 'Optional: absolute path of a screenshot of what you changed (PNG or JPEG under 300 KB, about 480 px wide), or an MP4 clip (or GIF) of something moving (made from a video with ffmpeg). Shown on the watch.' },
      },
      required: ['note_id', 'summary'],
    },
  },
  {
    name: 'watch_ask',
    description: "Ask the user a multiple-choice question on their Apple Watch and wait for the answer they tap. Only for a real choice you can't reasonably make yourself.",
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Short, under 120 characters.' },
        options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 4, description: '2 to 4 short answers (under 40 characters each).' },
        wait_minutes: { type: 'number', description: 'How long to wait for an answer (default 5, at most 15).' },
      },
      required: ['question', 'options'],
    },
  },
]

// Cached in relay.mjs: a note's file is read again only when it changes (see readNotes).
const allNotes = () => readNotes().sort((a, b) => String(a.at).localeCompare(String(b.at)))

function push(note) {
  const low = lowBattery()
  if (low) lowWarned = low.ts // this note already says so
  out({
    method: 'notifications/claude/channel',
    params: { content: (note.rescued ? RESCUED : '') + note.text + (low ? `\n\n${lowBatteryAdvice(low.pct)} Keep this short, or save your work and call watch_note_done with what's left before then.` : ''),
      meta: { note_id: note.id, at: note.at, ...(note.source && { source: note.source }), ...(note.shots === false && { screenshots: 'off' }), ...(low && { battery: String(low.pct) }) } },
  })
}

// ---------- low battery (LidWake) ----------
// With the LidWake extra, the Mac runs with the lid closed until the battery is at 10%, then sleeps, which
// would cut Claude off mid-note with nothing reaching the watch. A little before that, `handoff start` and
// `handoff host` (which run LidWake; this file runs nothing) write LOW_BATTERY: {pct, ts}, and touch it each
// minute while the battery stays low. Each chat then tells Claude, once per low spell, to save its work and
// report, so the summary reaches the watch before the Mac sleeps. Notes that arrive meanwhile carry the warning.
const LOW_BATTERY = path.join(DIR, 'low-battery')
const LOW_FRESH_MS = 3 * 60_000
function lowBattery() {
  try {
    if (Date.now() - fs.statSync(LOW_BATTERY).mtimeMs > LOW_FRESH_MS) return null // nobody's checking anymore
    const b = JSON.parse(fs.readFileSync(LOW_BATTERY, 'utf8'))
    return Number.isFinite(b.pct) && typeof b.ts === 'string' ? b : null
  } catch { return null }
}
const lowBatteryAdvice = pct => `(Handoff: the Mac's battery is at ${pct}%, and LidWake lets it sleep at 10%, which will stop you mid-task.)`
let lowWarned = null // the ts of the low spell this chat already warned about
function warnLowBattery() {
  const b = lowBattery()
  if (!b || b.ts === lowWarned) return
  const n = allNotes().find(n => n.status === 'sent' && currentClaim(n.id)?.pid === process.pid)
  if (!n) return // idle: nothing to save. A note that arrives while it's low carries the warning instead.
  lowWarned = b.ts
  log('low battery', b.pct, n.id)
  out({ method: 'notifications/claude/channel', params: { content: `${lowBatteryAdvice(b.pct)} Wrap up now: finish the step you're on, ` +
    `save your work (commit it if this is a git repo), don't start anything long, and call watch_note_done with note_id ${n.id}: ` +
    'what got done, what is left, and that the battery ran low. That summary reaches the watch before the Mac sleeps.',
  meta: { note_id: n.id, source: 'battery', battery: String(b.pct) } } })
}

// Messages back to the watch are sealed with the pairing key on side topics it polls:
// "<topic>-s" for suggestions, "<topic>-c" for which chats are open, "<topic>-p" for permission prompts.
async function postBack(suffix, obj, timeout = 20_000) {
  const cfg = readConfig()
  if (!cfg) return false
  try {
    const body = seal(obj, Buffer.from(cfg.key, 'base64'))
    return (await fetch(`${cfg.topicURL}-${suffix}`, { method: 'POST', body, signal: AbortSignal.timeout(timeout) })).ok
  } catch { return false }
}
// The summary (shown under the note on Hand-Off 1.5 and later) and the suggestion go together on "<topic>-s".
// The watch reads only messages the relay keeps inline (4 KB, sealed), so a very long summary is cut to fit.
const BACK_JSON_MAX = 2900 // sealed and base64'd, about 4,000 bytes
function sendDone(summary, suggestion, noteId) {
  const msg = a => ({ a, ...(suggestion && { s: suggestion }), note: noteId, chat: NAME, ts: new Date().toISOString() })
  let a = summary
  while (a && Buffer.byteLength(JSON.stringify(msg(a))) > BACK_JSON_MAX) a = a.slice(0, Math.floor(a.length * 0.9)).trimEnd() + '…'
  return deliver('s', msg(a))
}
// Screenshots go on "<topic>-i". At this size the relay keeps each as an attachment (about 3 hours).
const sendImage = (img, noteId) => deliver('i', { i: img.toString('base64'), note: noteId, chat: NAME, ts: new Date().toISOString() }, 60_000)
// Sends it now, or if the relay can't be reached, keeps it in the outbox for the next sweep (in any Handoff
// process) to send. 'sent', 'queued', or false if it couldn't even be queued.
async function deliver(suffix, obj, timeout) {
  if (await postBack(suffix, obj, timeout)) return 'sent'
  try { queueBack(suffix, obj); log('queued for the watch', suffix, obj.note ?? ''); return 'queued' } catch { return false }
}
const sendQueued = (suffix, obj) => postBack(suffix, obj, suffix === 'i' ? 60_000 : 20_000)

// Claude makes the screenshot (this server runs nothing); we only check it's a small PNG, JPEG, or a
// clip: an MP4 (or .mov) or a GIF. A clip may be any size for watches that say so (note.anySize,
// Hand-Off 1.5 and later); older ones download at most 8 MB sealed (base64 twice), so a 4 MB clip.
const IMAGE_MAX = 300 * 1024, OLD_CLIP_MAX = 4 * 1024 * 1024, NTFY_CLIP_MAX = 1100 * 1024
const GIF_HOW = 'ffmpeg -y -t 6 -i VIDEO -vf "fps=12,scale=480:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a" CLIP.gif'
function readImage(p, note) {
  const f = path.resolve(p)
  let st
  try { st = fs.statSync(f) } catch { throw new Error(`Can't read the image ${f}. Nothing was marked done; try again with a screenshot that exists, or without image.`) }
  if (!st.isFile()) throw new Error(`${f} isn't a file. Nothing was marked done.`)
  const b = fs.readFileSync(f)
  const kind = mediaKind(b), gif = kind === 'gif', video = kind === 'mp4'
  if (!kind) throw new Error(`${f} isn't a PNG, JPEG, GIF or MP4. Nothing was marked done.`)
  // Hand-Off before 1.4 (and Wear OS) can't play videos; the watch says so in each note it sends.
  if (video && !note.mp4) throw new Error(`This note came from a watch app that can't play videos. Nothing was marked done. Send a GIF instead: ${GIF_HOW}`)
  const clip = gif || video
  if (clip && !note.anySize && st.size > OLD_CLIP_MAX) throw new Error(`The clip is ${Math.round(st.size / 1024)} KB; this watch app only downloads clips under 4 MB. Nothing was marked done. Make it shorter (a smaller -t in ffmpeg) and try again.`)
  if (!clip && st.size > IMAGE_MAX) throw new Error(`The image is ${Math.round(st.size / 1024)} KB; it must be under 300 KB. Nothing was marked done. Shrink it (sips -Z 480 -s format jpeg -s formatOptions 70 FILE --out SMALL.jpg) and try again.`)
  // ntfy.sh refuses files over 2 MB, which a sealed clip of more than about 1.1 MB is. Your own relay has no such limit.
  if (clip && st.size > NTFY_CLIP_MAX && readConfig()?.topicURL?.startsWith('https://ntfy.sh/'))
    throw new Error(`The clip is ${Math.round(st.size / 1024)} KB, and through ntfy.sh it must be under ${Math.round(NTFY_CLIP_MAX / 1024)} KB. Nothing was marked done. Make it shorter (a smaller -t in ffmpeg; keep the quality) and try again. (With your own relay, \`handoff relay setup\`, clips can be any size.)`)
  return b
}

// Listening sessions announce themselves so the watch can list them by name: right away when what
// they're doing changes, and otherwise every 15 minutes. ntfy.sh limits how many messages each home
// internet connection may send per day (a few hundred), so not every minute.
const HEARTBEAT_MS = Number(process.env.CLAUDE_WATCH_NOTES_HEARTBEAT_MS) || 15 * 60_000
// The heartbeat also says which note this chat is working on, for the watch's Projects screen.
const working = () => allNotes().find(n => n.status === 'sent' && currentClaim(n.id)?.pid === process.pid)?.text.slice(0, 120)
const heartbeat = () => postBack('c', { chat: NAME, working: working(), files: true, ts: new Date().toISOString() }) // files: takes photos and recordings
let beat // several changes at once (a burst of notes) send one heartbeat
const beatSoon = () => { clearTimeout(beat); beat = setTimeout(heartbeat, 300) }
if (CHANNEL) setInterval(heartbeat, HEARTBEAT_MS)
let lastPairing = readConfig()?.topicURL
fs.watchFile(CONFIG, { interval: 2000 }, () => { // re-paired: announce on the new topic right away
  const t = readConfig()?.topicURL
  if (CHANNEL && ready && t && t !== lastPairing) heartbeat()
  lastPairing = t
})

// ---------- permission relay: approve or deny tool use from the watch ----------
// Only `handoff start` sessions (channels) opt in. Claude Code sends each permission prompt here as
// it opens it in the terminal; we post it sealed to "<topic>-p", and the watch answers sealed on
// "<topic>-v". Whichever answer comes first, terminal or watch, is the one Claude Code applies.
// Only ids this session was asked about are answered, each once, and only from our paired watch.
const ASKED_MS = 15 * 60_000
const asked = new Map() // request_id -> time asked
function askWatch({ request_id, tool_name, description, input_preview } = {}) {
  if (!/^[a-km-z]{5}$/.test(String(request_id))) return
  for (const [id, at] of asked) if (Date.now() - at > ASKED_MS) asked.delete(id)
  asked.set(request_id, Date.now())
  postBack('p', { p: request_id, tool: String(tool_name ?? '').slice(0, 80), what: String(description ?? '').slice(0, 300),
    input: String(input_preview ?? '').slice(0, 1500), chat: NAME, ts: new Date().toISOString() })
}
const waiting = new Map() // watch_ask question id -> resolve(choice)
function verdict(v) {
  if (typeof v?.a === 'string' && waiting.has(v.a)) return waiting.get(v.a)(v.choice)
  if (v?.stop !== undefined) return stopped(v)
  if (v?.open !== undefined) return opened(v)
  const id = String(v?.v ?? '')
  if (!asked.has(id) || typeof v.ok !== 'boolean' || (v.chat && v.chat !== NAME)) return
  asked.delete(id)
  log('watch', v.ok ? 'allowed' : 'denied', id)
  out({ method: 'notifications/claude/channel/permission', params: { request_id: id, behavior: v.ok ? 'allow' : 'deny' } })
}

// Stop on the watch: tell Claude to wrap up the note it's on. It sees this at its next step, like a
// message typed into the terminal while it works. (A `handoff host` chat is stopped by the host.)
function stopped(v) {
  if (v.stop !== NAME || !(Date.now() - Date.parse(v.ts) < 5 * 60_000)) return
  const n = allNotes().find(n => n.status === 'sent' && currentClaim(n.id)?.pid === process.pid)
  log('watch: stop', n?.id ?? '(idle)')
  if (!n) return
  out({ method: 'notifications/claude/channel', params: { content: 'The user tapped Stop on their watch. Stop working on this note now: ' +
    `don't start anything new, and call watch_note_done with note_id ${n.id} and what was done so far.`, meta: { note_id: n.id, source: 'stop' } } })
}

// Open on computer on the watch: bring this chat's Terminal (or iTerm) window to the front. (A
// `handoff host` chat is opened by the host.) Its tab is the one on our terminal, found up the
// process tree: the controlling terminal of `handoff start`.
async function opened(v) {
  if (v.open !== NAME || !(Date.now() - Date.parse(v.ts) < 5 * 60_000)) return
  if (process.platform === 'win32') return openedWindows()
  if (process.platform === 'linux') return openedLinux()
  if (process.platform !== 'darwin') return
  const { execFileSync } = await import('node:child_process')
  let tty = process.env.CLAUDE_WATCH_NOTES_TTY || null // tests
  for (let pid = process.pid, i = 0; pid > 1 && i < 20 && !tty; i++) {
    try {
      const [ppid, t] = execFileSync('ps', ['-o', 'ppid=,tty=', '-p', String(pid)], { encoding: 'utf8' }).trim().split(/\s+/)
      if (t && t !== '??') tty = `/dev/${t}`
      pid = Number(ppid)
    } catch { break }
  }
  if (!tty) return log('watch: open, but no terminal found')
  const script = `
if application "Terminal" is running then
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is "${tty}" then
          set selected of t to true
          set index of w to 1
          activate
          return "Terminal"
        end if
      end repeat
    end repeat
  end tell
end if
if application "iTerm2" is running then
  tell application "iTerm2"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if tty of s is "${tty}" then
            select w
            select t
            select s
            activate
            return "iTerm"
          end if
        end repeat
      end repeat
    end repeat
  end tell
end if
return ""`
  try { log('watch: open', execFileSync(process.env.CLAUDE_WATCH_NOTES_OSASCRIPT || 'osascript', ['-e', script], { encoding: 'utf8', timeout: 10_000 }).trim() || `(no window on ${tty})`) } catch (e) { log('watch: open failed', e.message) }
}

// Windows: the first process up our tree that owns a window (the console, or Windows Terminal), brought
// to the front. Windows only lets a background process do that after a key event, hence the Alt tap.
async function openedWindows() {
  const { execFileSync } = await import('node:child_process')
  const ps = `$p = ${process.pid}
Add-Type -Name W -Namespace Handoff -MemberDefinition '
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
[DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);'
for ($i = 0; $i -lt 20 -and $p; $i++) {
  $proc = Get-Process -Id $p -ErrorAction SilentlyContinue
  if ($proc -and $proc.MainWindowHandle -ne 0) {
    $h = $proc.MainWindowHandle
    if ([Handoff.W]::IsIconic($h)) { [void][Handoff.W]::ShowWindow($h, 9) }
    [Handoff.W]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [Handoff.W]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    [void][Handoff.W]::SetForegroundWindow($h); $proc.ProcessName; exit
  }
  $p = (Get-CimInstance Win32_Process -Filter "ProcessId=$p").ParentProcessId
}`
  try { log('watch: open', execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 20_000, windowsHide: true }).trim() || '(no window found)') }
  catch (e) { log('watch: open failed', e.message) }
}

// Linux (X11, with xdotool installed): the window of the first process up our tree that has one, usually
// the terminal emulator, activated. Wayland doesn't let one program raise another's window, so there it's logged.
async function openedLinux() {
  const { execFileSync } = await import('node:child_process')
  if (!process.env.DISPLAY || !which('xdotool')) return log('watch: open needs X11 and xdotool')
  for (let pid = process.pid, i = 0; pid > 1 && i < 20; i++) {
    try {
      const win = execFileSync('xdotool', ['search', '--pid', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').pop()
      if (win) { execFileSync('xdotool', ['windowactivate', win], { stdio: 'ignore' }); return log('watch: open', `window ${win}`) }
    } catch {}
    try { pid = Number(fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ')[1]) } catch { break }
  }
  log('watch: open, but no window found')
}

// watch_ask: posts the question with the permission prompts on "<topic>-p" and waits for the tap
// on "<topic>-v". Sessions that already follow -v (channels) get the answer there; others listen
// just for this question.
async function ask({ question, options, wait_minutes } = {}) {
  const q = String(question ?? '').trim().slice(0, 200)
  const opts = Array.isArray(options) ? options.map(o => String(o).trim().slice(0, 60)).filter(Boolean).slice(0, 4) : []
  if (!q || opts.length < 2) throw new Error('watch_ask needs a question and 2 to 4 options.')
  const minutes = Math.min(Math.max(Number(wait_minutes) || 5, 0.01), 15)
  const id = `q${crypto.randomBytes(6).toString('hex')}`
  const since = Math.floor(Date.now() / 1000) - 1
  const answer = new Promise(resolve => {
    waiting.set(id, choice => { if (opts.includes(choice)) resolve(choice) })
    setTimeout(() => resolve(null), minutes * 60_000)
  })
  let ctrl
  if (!CHANNEL) { // listen for this answer ourselves
    ctrl = new AbortController()
    ;(async () => {
      const cfg = readConfig()
      if (!cfg) return
      try {
        for await (const ev of events(`${cfg.topicURL}-v/json?since=${since}`, ctrl.signal)) {
          if (ev.event === 'message') try { verdict(open(ev.message, Buffer.from(cfg.key, 'base64'))) } catch {}
        }
      } catch {}
    })()
  }
  if (!await postBack('p', { q: id, question: q, options: opts, chat: NAME, ts: new Date().toISOString() })) {
    waiting.delete(id); ctrl?.abort()
    return "Couldn't reach the watch (relay unreachable). Decide yourself and mention it in your summary."
  }
  log('asked the watch', id)
  const choice = await answer
  waiting.delete(id); ctrl?.abort()
  return choice ? `The user chose: ${choice}` : `No answer from the watch in ${minutes} minutes. Decide yourself and mention it in your summary.`
}

// Follows a side topic from the watch, sealed with the pairing key: reconnects with backoff and
// starts over on the new topic when re-paired. `since` is asked again on each (re)connect.
const following = new Set()
fs.watchFile(CONFIG, { interval: 2000 }, () => following.forEach(c => c.abort()))
async function follow(suffix, since, handle) {
  for (let delay = 1000; ; delay = Math.min(delay * 2, 60000)) {
    const cfg = readConfig()
    if (cfg) {
      const key = Buffer.from(cfg.key, 'base64')
      const ctrl = new AbortController()
      following.add(ctrl)
      try {
        for await (const ev of events(`${cfg.topicURL}${suffix}/json?since=${since()}`, ctrl.signal)) {
          delay = 1000
          if (ev.event === 'message') try { handle(open(ev.message, key)) } catch {} // not from our watch
        }
      } catch {
        if (ctrl.signal.aborted) delay = 500
      }
      following.delete(ctrl)
    }
    await new Promise(r => setTimeout(r, cfg ? delay : 5000))
  }
}
if (CHANNEL) {
  // Only answers from now on: a prompt is never older than this session.
  const started = Math.floor(Date.now() / 1000) - 5
  follow('-v', () => String(started), verdict)
  // The newest list of recurring tasks the relay still has (it keeps 12 hours).
  follow('-r', () => '12h', p => { if (saveSchedules(p)) sweep() })
}

async function quit() {
  // Tell the watch this chat is gone, so it drops off the list now instead of in a few minutes.
  if (CHANNEL && ready) await postBack('c', { chat: NAME, gone: true, ts: new Date().toISOString() }, 3000)
  process.exit(0)
}

async function callTool(name, args = {}) {
  if (name === 'watch_inbox') {
    flushOutbox(sendQueued).catch(() => {}) // /loop sessions don't sweep: send what's waiting for the watch now
    const pending = allNotes().filter(n => n.status !== 'done')
    return pending.length
      ? pending.map(n => `note_id=${n.id} at=${n.at}${n.to ? ` to=${n.to}` : ''}\n${n.text}`).join('\n\n---\n\n')
      : 'No pending watch notes.'
  }
  if (name === 'watch_note_done') {
    const f = noteFile(String(args.note_id || ''))
    let n
    try { n = JSON.parse(fs.readFileSync(f, 'utf8')) } catch { throw new Error(`No watch note with id ${args.note_id}`) }
    const wanted = typeof args.image === 'string' && args.image.trim() && n.shots !== false // Settings → Screenshots off: no image
    const image = wanted ? readImage(args.image.trim(), n) : null // before anything is saved
    Object.assign(n, { status: 'done', summary: args.summary, doneAt: new Date().toISOString(), chat: NAME })
    const suggestion = typeof args.suggestion === 'string' ? args.suggestion.trim().slice(0, 200) : ''
    if (suggestion) n.suggestion = suggestion
    writeAtomic(f, JSON.stringify(n, null, 2))
    if (CHANNEL && ready) beatSoon() // not working on it anymore
    if (n.source === 'email') return `Marked ${n.id} done. \`handoff mail\` will email the summary back.`
    const said = [`Marked ${n.id} done.`]
    const summary = String(args.summary ?? '').trim()
    const how = r => r === 'sent' ? 'sent to the watch.' : r === 'queued'
      ? 'not sent yet: the relay is unreachable right now. Handoff keeps it and sends it as soon as it can (no need to retry).'
      : "couldn't be sent to the watch (relay unreachable)."
    if (summary || suggestion) said.push(`${summary ? (suggestion ? 'Summary and suggestion' : 'Summary') : 'Suggestion'} ${how(await sendDone(summary, suggestion, n.id))}`)
    if (args.image && n.shots === false) said.push('Screenshots are off on the watch, so the image wasn\'t sent.')
    if (image) said.push(`Screenshot ${how(await sendImage(image, n.id))}`)
    return said.join(' ')
  }
  if (name === 'watch_ask') return ask(args)
  throw new Error(`unknown tool: ${name}`)
}

function handle(msg) {
  const { id, method, params } = msg
  if (method === 'initialize') {
    return out({ id, result: {
      protocolVersion: params?.protocolVersion || '2025-06-18',
      capabilities: { tools: {}, experimental: { 'claude/channel': {}, ...(CHANNEL && { 'claude/channel/permission': {} }) } },
      serverInfo: { name: 'handoff', version: '3.4.0' },
      instructions: INSTRUCTIONS,
    } })
  }
  if (method === 'notifications/initialized') {
    ready = true
    // Hand this session anything that arrived while no session was listening.
    sweep()
    if (CHANNEL) heartbeat()
    return
  }
  if (method === 'notifications/claude/channel/permission_request') return CHANNEL && askWatch(params)
  if (id === undefined) return // other notifications
  if (method === 'ping') return out({ id, result: {} })
  if (method === 'tools/list') return out({ id, result: { tools: TOOLS } })
  if (method === 'tools/call') {
    return callTool(params.name, params.arguments).then(
      text => out({ id, result: { content: [{ type: 'text', text }] } }),
      e => out({ id, result: { content: [{ type: 'text', text: String(e.message || e) }], isError: true } }))
  }
  out({ id, error: { code: -32601, message: `Method not found: ${method}` } })
}

let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buf += chunk
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim()
    buf = buf.slice(i + 1)
    if (line) try { handle(JSON.parse(line)) } catch (e) { log('bad message', e.message) }
  }
})
process.stdin.on('end', quit)
keepRunning(log)
process.on('SIGTERM', quit)
process.on('SIGINT', quit)

// ---------- notes ----------
const LEGACY_GRACE_MS = 2 * 60_000

// Safety net, run by listening sessions at startup and every 30s. Pushes notes nobody has taken,
// and takes back notes held by a session that wasn't listening (an older version of this plugin
// claimed notes in every session; those claims aren't marked "channel") once it has exited or
// had them for 2 minutes. Notes a listening session took aren't re-sent: it may have done the work.
// Their pending ones stay in watch_inbox.
function sweep() {
  if (!CHANNEL || !ready) return
  runDueSchedules()
  sendRecapIfDue(r => postBack('s', { ...r, ts: new Date().toISOString() }))
  housekeeping()
  warnLowBattery()
  flushOutbox(sendQueued).then(k => k && log('sent', k, 'queued message(s) to the watch'))
  for (const n of allNotes()) {
    if (n.status === 'done') continue
    const c = currentClaim(n.id)
    if (!c) claimAndPush(n)
    else if (claimLost(c)) log(reclaim(n, claimAndPush, forMe), n.id, 'from session', c.pid) // its process died (or its lease ran out) before finishing it
    else if (!c.channel && c.age > LEGACY_GRACE_MS) {
      log('rescuing', n.id, 'from session', c.pid)
      claimAndPush(n, c.gen + 1)
    }
  }
}
setInterval(sweep, Number(process.env.CLAUDE_WATCH_NOTES_SWEEP_MS) || 30_000)

function claimAndPush(n, gen = 0) {
  if (!forMe(n) || !tryClaim(n.id, gen)) return
  n = { ...n, status: 'sent' }
  // It's ours now (the claim decides that), so it's pushed even if saving its status fails.
  try { writeAtomic(noteFile(n.id), JSON.stringify(n, null, 2)) } catch (e) { log('saving', n.id, e.message) }
  push(n)
  beatSoon() // now working on it
}

async function receive(ev, key) {
  const got = await saveNote(ev, key)
  if (!got) return
  if (got.created) log('note', got.note.id)
  // If another session saved it first, it may be one that isn't listening: still try to claim it.
  if (ready && CHANNEL) claimAndPush(got.note)
}

// ---------- ntfy subscription (auto-reconnect, reloads when re-paired) ----------
let current
fs.watchFile(CONFIG, { interval: 2000 }, () => current?.abort())

async function subscribe() {
  for (let delay = 1000; ; delay = Math.min(delay * 2, 60000)) {
    const cfg = readConfig()
    if (!cfg) {
      log('not paired yet: run `handoff pair`')
      await new Promise(r => setTimeout(r, 5000))
      continue
    }
    const key = Buffer.from(cfg.key, 'base64')
    // Cursor is "<topic> <last message id>" so a new pairing starts fresh.
    let since = '12h'
    try {
      const [topic, id] = fs.readFileSync(CURSOR, 'utf8').trim().split(' ')
      if (topic === cfg.topicURL && id) since = id
    } catch {}
    current = new AbortController()
    try {
      for await (const ev of events(`${cfg.topicURL}/json?since=${encodeURIComponent(since)}`, current.signal)) {
        delay = 1000
        await receive(ev, key)
        if (ev.event === 'message') writeAtomic(CURSOR, `${cfg.topicURL} ${ev.id}`)
      }
    } catch (e) {
      if (current.signal.aborted) { log('pairing changed, reconnecting'); delay = 500; continue }
      if (e.message === 'connection idle') delay = 500
      log('subscription:', e.message)
    }
    await new Promise(r => setTimeout(r, delay))
  }
}
subscribe()
