// Shared by the MCP server and the `handoff` command: relay address, local config,
// the sealing format, and ntfy's streaming JSON subscription.
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const RELAY = process.env.CLAUDE_WATCH_NOTES_RELAY || 'https://ntfy.sh' // must match Relay.base in the watch app
export const DIR = process.env.CLAUDE_WATCH_NOTES_DIR || path.join(os.homedir(), '.claude-watch-notes')
export const CONFIG = path.join(DIR, 'config.json')
export const readConfig = () => { try { return JSON.parse(fs.readFileSync(CONFIG, 'utf8')) } catch { return null } }

// Your own relay (`handoff relay setup`): its public https address, which new pairings move to.
// Pairing itself still starts on ntfy.sh, where the watch looks for the Mac.
export const OWN_RELAY = path.join(DIR, 'relay.json')
export const ownRelay = () => {
  if (process.env.CLAUDE_WATCH_NOTES_OWN_RELAY !== undefined) return process.env.CLAUDE_WATCH_NOTES_OWN_RELAY || null
  try { return JSON.parse(fs.readFileSync(OWN_RELAY, 'utf8')).url || null } catch { return null }
}

// AES-256-GCM in CryptoKit's "combined" layout: nonce(12) | ciphertext | tag(16), base64.
export function open(b64, key) {
  const b = Buffer.from(b64, 'base64')
  if (b.length < 29) throw new Error('short')
  const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12))
  d.setAuthTag(b.subarray(-16))
  return JSON.parse(Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString('utf8'))
}
export function seal(obj, key) {
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([c.update(JSON.stringify(obj)), c.final()])
  return Buffer.concat([iv, ct, c.getAuthTag()]).toString('base64')
}

// Yields ntfy events from a streaming JSON subscription.
// If nothing (not even a keepalive) arrives for `idleMs`, the connection is treated as dead.
export async function* events(url, signal, idleMs = Number(process.env.CLAUDE_WATCH_NOTES_IDLE_MS) || 120_000) {
  const idle = new AbortController()
  let timer
  const kick = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(new Error('connection idle')), idleMs) }
  kick()
  try {
    const res = await fetch(url, { signal: AbortSignal.any([signal, idle.signal]) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    yield* lines(res.body, kick)
  } catch (e) {
    throw idle.signal.aborted && !signal.aborted ? idle.signal.reason : e
  } finally {
    clearTimeout(timer)
  }
}

async function* lines(body, kick) {
  const dec = new TextDecoder()
  let pending = ''
  for await (const chunk of body) {
    kick()
    pending += dec.decode(chunk, { stream: true })
    let i
    while ((i = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, i)
      pending = pending.slice(i + 1)
      if (line) yield JSON.parse(line)
    }
  }
}

// ---------- notes on disk ----------
// Several processes (each Claude Code session's server, and `handoff host`) share this folder.
// Each note file is created exactly once (O_EXCL), and claim markers, also O_EXCL and never moved,
// decide which process handles it. Updates are write-then-rename so readers never see half a file.
export const NOTES = path.join(DIR, 'notes')
export const noteFile = id => path.join(NOTES, `${id.replace(/[^\w-]/g, '')}.json`)

export const writeAtomic = (f, data, mode) => {
  const tmp = `${f}.${process.pid}.tmp`
  fs.writeFileSync(tmp, data, mode === undefined ? undefined : { mode })
  // Windows won't replace a file that another process has open at that moment (EPERM, EACCES or EBUSY), which
  // happens when several Handoff processes read the same note: try again for up to a second.
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, f); break } catch (e) {
      if (process.platform !== 'win32' || i >= 40 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) { fs.rmSync(tmp, { force: true }); throw e }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
    }
  }
}

// Claim markers are generations: <id>.claim, then <id>.claim.1, .2… when a note is rescued.
// Each is created with O_EXCL, so exactly one process wins each generation.
const claimFile = (id, gen) => noteFile(id).replace(/\.json$/, gen ? `.claim.${gen}` : '.claim')

const held = new Set() // ids this process has claimed: the claims renewClaims keeps fresh
export function tryClaim(id, gen = 0) {
  try { fs.writeFileSync(claimFile(id, gen), `${process.pid} channel`, { flag: 'wx' }); held.add(id); return true } catch { return false }
}

// ---------- reading notes ----------
// Every sweep (each chat's, the host's) looks at every note, and notes are kept for good: after a year that's
// thousands of files read and parsed every 30 seconds, in every Handoff process. So each note is kept here and
// read again only when its file changes (mtime or size), and a done note, which doesn't change again, isn't even
// looked at again. Callers get copies, so changing one can't change the cache.
const noteCache = new Map() // file name -> { mtimeMs, size, note }
export function readNotes() {
  let names
  try { names = fs.readdirSync(NOTES).filter(f => f.endsWith('.json')) } catch { return [] }
  if (noteCache.size > names.length) { const now = new Set(names); for (const k of noteCache.keys()) if (!now.has(k)) noteCache.delete(k) }
  const out = []
  for (const f of names) {
    let c = noteCache.get(f)
    if (!c || c.note.status !== 'done') {
      try {
        const st = fs.statSync(path.join(NOTES, f))
        if (!c || st.mtimeMs !== c.mtimeMs || st.size !== c.size) {
          c = { mtimeMs: st.mtimeMs, size: st.size, note: JSON.parse(fs.readFileSync(path.join(NOTES, f), 'utf8')) }
          noteCache.set(f, c)
        }
      } catch { noteCache.delete(f); continue } // gone, or half-written: next time
    }
    out.push({ ...c.note })
  }
  return out
}

export function currentClaim(id) {
  let gen = 0
  while (fs.existsSync(claimFile(id, gen + 1))) gen++
  try {
    const f = claimFile(id, gen)
    const [pid, kind] = fs.readFileSync(f, 'utf8').trim().split(' ')
    return { gen, pid: Number(pid), channel: kind === 'channel', age: Date.now() - fs.statSync(f).mtimeMs }
  } catch { return null }
}

export const alive = pid => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }

// A note taken by a Handoff process that died before finishing it (its window closed, it crashed,
// the disk filled up) would otherwise wait forever, shown on the watch as still being worked on.
// A recent one goes to whoever can run it now; an older one is closed as not run, so a note like
// "play it now" doesn't go off hours later.
export const RESCUE_MS = 2 * 3_600_000
const orphanClaim = n => {
  const c = n.status === 'done' ? null : currentClaim(n.id)
  return c && claimLost(c) ? c : null
}

// ---------- claim leases ----------
// "Its process died" used to mean only `!alive(pid)`. But a crashed chat's PID can be reused by an unrelated
// program (quickly, on Windows), and then its note looked taken forever. So each Handoff process also renews
// the claims it holds (touches them) on every sweep, and a claim not renewed for LEASE_MS is lost too.
// Sleep is the catch: after the computer wakes, every claim looks old until its owner's next sweep. So a claim
// only counts as expired if *this* process has itself been running without a gap for LEASE_MS: on the same
// computer, a live owner had that long to renew it.
const LEASE_MS = () => Number(process.env.CLAUDE_WATCH_NOTES_LEASE_MS) || 10 * 60_000
const GAP_MS = 90_000 // sweeps run every 30s; a longer gap means the computer slept (or this process was stopped)
let lastTick = Date.now(), awakeSince = Date.now()
function tick(now = Date.now()) {
  if (now - lastTick > Math.max(GAP_MS, LEASE_MS() / 4)) awakeSince = now
  lastTick = now
}
export const claimLost = c => !alive(c.pid) || (c.age > LEASE_MS() && Date.now() - awakeSince > LEASE_MS())
export function renewClaims() {
  const now = new Date()
  for (const id of held) {
    try {
      const c = currentClaim(id)
      if (c?.pid !== process.pid || JSON.parse(fs.readFileSync(noteFile(id), 'utf8')).status === 'done') { held.delete(id); continue }
      fs.utimesSync(claimFile(id, c.gen), now, now)
    } catch { held.delete(id) }
  }
}
// For a note whose claim's process died: hands a recent one to take(note, gen) flagged as rescued,
// or closes an old one (if mine(n)). Returns 'rescued', 'expired', or null (not orphaned).
export function reclaim(n, take, mine = () => true) {
  const c = orphanClaim(n)
  if (!c) return null
  if (Date.now() - Date.parse(n.at) < RESCUE_MS) { take({ ...n, rescued: true }, c.gen + 1); return 'rescued' }
  if (mine(n)) expireNote(n)
  return 'expired'
}
// Said before a rescued note: the chat that had it may have done some or all of it.
export const RESCUED = 'A chat took this note earlier and closed before finishing it. Check whether it was already done ' +
  '(or partly done) before doing it again.\n\n'
function expireNote(n) {
  writeAtomic(noteFile(n.id), JSON.stringify({ ...n, status: 'done', doneAt: new Date().toISOString(),
    summary: `Not run: the chat that took it closed before finishing it, and it is more than ${RESCUE_MS / 3_600_000} hours old now.` }, null, 2))
}

// Note bodies of 4 KB or more come as ntfy attachments (kept ~3h on ntfy.sh); one with a photo or
// recording is a few hundred KB. One that can't be downloaded now is kept in DOWNLOADS and tried
// again (retryDownloads) instead of being lost.
export const MAX_BODY = 24 * 1024 * 1024
const DOWNLOADS = path.join(DIR, 'downloads')
const DOWNLOAD_KEEP_MS = 3 * 3_600_000
// Attachment events already handled (ntfy event id -> note id, or '-' for no note): every new
// Handoff process catches up on 12 hours, and shouldn't download and save each one again.
const SEEN = path.join(DIR, 'seen')
const evName = ev => String(ev.id ?? '').replace(/[^\w-]/g, '').slice(0, 64)
function markSeen(ev, id) {
  if (!ev.attachment || !evName(ev)) return
  try { fs.mkdirSync(SEEN, { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(SEEN, evName(ev)), id) } catch {}
}
// What a picture or clip is, from its first bytes: 'png', 'jpg', 'gif', 'mp4' (or QuickTime), or null.
export function mediaKind(b) {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  if (['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('latin1'))) return 'gif'
  if (b.subarray(4, 8).toString('latin1') === 'ftyp') return 'mp4'
  return null
}
async function download(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(90_000) })
    return res.ok ? await res.text() : null
  } catch { return null }
}

// Decrypts a note event from the watch and saves it (once). Returns {note, created}, or null if
// it isn't a note (not from our watch, or a Save to Photos request), or couldn't be downloaded yet.
export async function saveNote(ev, key) {
  if (ev.event !== 'message') return null
  let body = ev.message
  if (ev.attachment?.url) {
    try {
      const id = fs.readFileSync(path.join(SEEN, evName(ev)), 'utf8')
      return id === '-' ? null : { note: JSON.parse(fs.readFileSync(noteFile(id), 'utf8')), created: false }
    } catch {}
    if (!(ev.attachment.size <= MAX_BODY)) return null // not one of ours
    // One Handoff process downloads it (up to 24 MB); the others find the note in the usual sweep.
    const fetching = path.join(SEEN, `${evName(ev)}.fetching`)
    try {
      fs.mkdirSync(SEEN, { recursive: true, mode: 0o700 })
      try { if (Date.now() - fs.statSync(fetching).mtimeMs > 120_000) fs.rmSync(fetching) } catch {}
      fs.writeFileSync(fetching, '', { flag: 'wx' })
    } catch { return null }
    body = await download(ev.attachment.url)
    fs.rmSync(fetching, { force: true })
    if (body == null) {
      if (evName(ev)) try {
        fs.mkdirSync(DOWNLOADS, { recursive: true, mode: 0o700 })
        fs.writeFileSync(path.join(DOWNLOADS, `${evName(ev)}.json`), JSON.stringify(ev), { flag: 'wx' })
      } catch {} // kept already
      return null
    }
  }
  let p
  try { p = open(body, key) } catch { return null } // not from our watch: drop silently
  if (typeof p.photo === 'string') { savePhoto(p); markSeen(ev, '-'); return null } // Save to Photos on the watch, not a note
  const id = String(p.id || ev.id).replace(/[^\w-]/g, '').slice(0, 64)
  if (!id) return null
  const at = typeof p.ts === 'string' && !isNaN(Date.parse(p.ts)) ? p.ts : new Date(ev.time * 1000).toISOString()
  const note = { id, text: String(p.t ?? '').slice(0, 20000), at, status: 'new' }
  if (typeof p.to === 'string' && p.to) note.to = p.to.slice(0, 40)
  if (p.mp4) note.mp4 = true // the watch plays MP4 clips (Hand-Off 1.4 and later)
  if (p.anySize) note.anySize = true // and downloads clips of any size (1.5 and later)
  if (p.shots !== undefined) note.shots = p.shots === '1' // Settings → Screenshots (1.5 and later; off by default)
  if (p.screen !== undefined) note.screen = p.screen === '1' // Settings → Computer use (1.5 and later; off by default). Older apps don't send it
  // A photo or a sound recorded on the watch (Hand-Off 1.6 and later), kept as a file Claude can open.
  if (typeof p.f === 'string' && p.f) {
    const sound = p.fk === 'm4a'
    const file = path.join(FILES, `${id}.${sound ? 'm4a' : 'jpg'}`)
    try { fs.mkdirSync(FILES, { recursive: true, mode: 0o700 }); fs.writeFileSync(file, Buffer.from(p.f, 'base64'), { flag: 'wx', mode: 0o600 }) } catch {}
    if (fs.existsSync(file)) {
      note.file = file
      note.text += (note.text ? '\n\n' : '') + (sound ? soundText(file, await transcribe(file))
        : `[A photo the user sent from their watch: ${file}. Look at it with the Read tool.]`)
    }
  }
  fs.mkdirSync(NOTES, { recursive: true, mode: 0o700 })
  let got
  // Created once: a retried or concurrently received copy of the same note fails here.
  try { fs.writeFileSync(noteFile(id), JSON.stringify(note, null, 2), { flag: 'wx' }); got = { note, created: true } } catch {}
  if (!got) try { got = { note: JSON.parse(fs.readFileSync(noteFile(id), 'utf8')), created: false } } catch { got = { note, created: false } }
  markSeen(ev, id)
  return got
}

// A recording from the watch is often speech (a note said out loud), and sometimes a sound the user
// wants to know about ("what is this sound?"). It's transcribed here, once, if whisper-cpp and a
// model (~/.claude-watch-notes/whisper/*.bin) are on this Mac; Claude still gets the file.
const WHISPER = path.join(DIR, 'whisper')
function soundText(file, words) {
  const about = `[A sound the user recorded on their watch: ${file} (AAC audio). You can't hear it directly.`
  if (words) return `${about} Transcribed on this Mac, it says: "${words}". If it isn't a request but a sound they want ` +
    'identified (like "what is this sound?"), the transcript may be noise: look at the audio itself (ffmpeg, a spectrogram).]'
  if (words === '') return `${about} It has no speech in it: it's probably a sound they want identified, or that goes with ` +
    'their note. Look at the audio itself (ffmpeg: loudness, pitch, a spectrogram).]'
  return `${about} To know what it says, turn it into a 16 kHz WAV with ffmpeg and run whisper-cpp (whisper-cli); if it's ` +
    'not speech, look at the audio itself (ffmpeg, a spectrogram).]'
}
const run = (cmd, args, ms) => new Promise(resolve =>
  execFile(cmd, args, { timeout: ms, maxBuffer: 1 << 20 }, (err, out) => resolve(err ? null : out)))
const tool = name => ['/opt/homebrew/bin', '/usr/local/bin'].map(d => path.join(d, name)).find(f => fs.existsSync(f)) ?? name
// The words in a recording, '' if none, or null if it couldn't be transcribed here.
export async function transcribe(file) {
  let model
  try { model = fs.readdirSync(WHISPER).filter(f => f.endsWith('.bin')).sort((a, b) => fs.statSync(path.join(WHISPER, b)).size - fs.statSync(path.join(WHISPER, a)).size)[0] } catch {}
  if (!model || process.env.CLAUDE_WATCH_NOTES_NO_WHISPER) return null
  const wav = path.join(os.tmpdir(), `handoff-${path.basename(file)}.wav`)
  try {
    if (await run(tool('ffmpeg'), ['-y', '-loglevel', 'error', '-i', file, '-ar', '16000', '-ac', '1', wav], 60_000) == null) return null
    const out = await run(tool('whisper-cli'), ['-m', path.join(WHISPER, model), '-l', 'auto', '-nt', '-np', '-f', wav], 180_000)
    // whisper marks silence and noise in brackets, like [BLANK_AUDIO] or (wind blowing).
    return out == null ? null : out.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim()
  } finally { fs.rmSync(wav, { force: true }) }
}

// Tries the downloads that failed again, until the relay has dropped them. The notes they make
// are picked up by the usual sweep for new notes.
let retrying = null
export const retryDownloads = key => (retrying ??= retryAll(key).finally(() => { retrying = null }))
async function retryAll(key) {
  let files = []
  try { files = fs.readdirSync(DOWNLOADS).filter(f => f.endsWith('.json')) } catch { return }
  for (const f of files) {
    const file = path.join(DOWNLOADS, f)
    let ev
    try { ev = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { fs.rmSync(file, { force: true }); continue }
    if (Date.now() - ev.time * 1000 > DOWNLOAD_KEEP_MS) { fs.rmSync(file, { force: true }); continue } // gone from the relay
    await saveNote(ev, key)
    if (fs.existsSync(path.join(SEEN, evName(ev)))) fs.rmSync(file, { force: true })
  }
}

// The chores both kinds of sweep (a chat's and handoff host's) do every time.
export function housekeeping() {
  tick()
  renewClaims()
  const cfg = readConfig()
  if (cfg) retryDownloads(Buffer.from(cfg.key, 'base64'))
  pruneFiles()
}

// ---------- outbox ----------
// What goes back to the watch (a summary, a screenshot) used to be lost if the relay was unreachable at that
// moment. Now it waits in OUTBOX and every sweep, in any Handoff process, tries again, oldest first, for up to
// 12 hours (the relay keeps messages that long anyway). A lock file (O_EXCL) stops two processes sending the
// same one; a lock older than 2 minutes was left by a process that died mid-send.
export const OUTBOX = path.join(DIR, 'outbox')
const OUTBOX_KEEP_MS = 12 * 3_600_000
export function queueBack(suffix, obj) {
  fs.mkdirSync(OUTBOX, { recursive: true, mode: 0o700 })
  const f = path.join(OUTBOX, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`)
  writeAtomic(f, JSON.stringify({ suffix, obj, at: Date.now() }), 0o600)
  return f
}
let flushing = null
// send(suffix, obj) resolves true once the relay has it.
export const flushOutbox = send => (flushing ??= flushAll(send).finally(() => { flushing = null }))
async function flushAll(send) {
  let names = []
  try { names = fs.readdirSync(OUTBOX).filter(f => f.endsWith('.json')).sort() } catch { return 0 }
  let sent = 0
  for (const name of names) {
    const f = path.join(OUTBOX, name), lock = `${f}.lock`
    try {
      try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }) } catch {
        if (Date.now() - fs.statSync(lock).mtimeMs < 120_000) continue // someone else is sending it
        fs.writeFileSync(lock, String(process.pid))
      }
      let item = null
      try { item = JSON.parse(fs.readFileSync(f, 'utf8')) } catch {}
      if (!item || Date.now() - item.at > OUTBOX_KEEP_MS) fs.rmSync(f, { force: true })
      else if (await send(item.suffix, item.obj)) { fs.rmSync(f, { force: true }); sent++ }
      else { fs.rmSync(lock, { force: true }); break } // still unreachable: the rest wait too, in order
      fs.rmSync(lock, { force: true })
    } catch { try { fs.rmSync(lock, { force: true }) } catch {} }
  }
  return sent
}
export const outboxCount = () => { try { return fs.readdirSync(OUTBOX).filter(f => f.endsWith('.json')).length } catch { return 0 } }

// ---------- logs ----------
// Logs that grow without end (a host running for months) are moved to NAME.1 past 5 MB; one old copy is kept.
const LOG_MAX = () => Number(process.env.CLAUDE_WATCH_NOTES_LOG_MAX) || 5 * 1024 * 1024
export function rotateLog(file) {
  try { if (fs.statSync(file).size > LOG_MAX()) fs.renameSync(file, `${file}.1`) } catch {}
}
export function appendLog(file, text) {
  rotateLog(file)
  fs.appendFileSync(file, text)
}

export const FILES = path.join(DIR, 'files')
const PHOTOS = path.join(DIR, 'photos')

// Clears out what only matters for a while: photos and recordings from the watch after 30 days
// (Claude opens them right away), and the markers above after 2 days (the relay keeps 12 hours).
let pruned = 0
export function pruneFiles(now = Date.now()) {
  if (now - pruned < 3_600_000) return
  pruned = now
  for (const [dir, keep] of [[FILES, 30 * 86_400_000], [PHOTOS, 2 * 86_400_000], [SEEN, 2 * 86_400_000]]) {
    let names = []
    try { names = fs.readdirSync(dir) } catch { continue }
    for (const name of names) {
      const f = path.join(dir, name)
      try { if (now - fs.statSync(f).mtimeMs > keep) fs.rmSync(f, { force: true }) } catch {}
    }
  }
}

// Save to Photos on the watch: watchOS can't add to the photo library, so the watch sends the
// picture here and Photos on this Mac imports it (iCloud Photos then brings it to the iPhone).
// Every Handoff process sees the request; a marker made with O_EXCL imports it once, and a request
// replayed later (a new process catching up) is too old to import. Returns the marker if it imports.
const PHOTO_MAX_AGE_MS = 30 * 60_000
export function savePhoto(p) {
  const name = String(p.pid ?? '').replace(/[^\w-]/g, '').slice(0, 64)
  if (!name || !p.photo || !(Date.now() - Date.parse(p.ts) < PHOTO_MAX_AGE_MS)) return null
  const marker = path.join(PHOTOS, name)
  try {
    fs.mkdirSync(PHOTOS, { recursive: true, mode: 0o700 })
    fs.writeFileSync(marker, '', { flag: 'wx' })
  } catch { return null } // imported already
  if (process.env.CLAUDE_WATCH_NOTES_NO_PHOTOS) return marker // tests
  const bytes = Buffer.from(p.photo, 'base64')
  const ext = mediaKind(bytes) ?? 'jpg'
  // Not a Mac, so no Photos: the picture goes in Pictures/Handoff instead.
  if (process.platform !== 'darwin') {
    const dir = path.join(os.homedir(), 'Pictures', 'Handoff')
    try {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, `${new Date(Date.parse(p.ts)).toISOString().replace(/[:.]/g, '-')}-${name.slice(0, 8)}.${ext}`), bytes, { flag: 'wx' })
    } catch (e) { if (e.code !== 'EEXIST') console.error(`handoff: couldn't save a picture to ${dir}: ${e.message}`) }
    return marker
  }
  // Photos copies it into its library, so the file only has to last until the import is done.
  const file = path.join(os.tmpdir(), `handoff-${name}.${ext}`)
  try { fs.writeFileSync(file, bytes, { mode: 0o600 }) } catch { return null }
  execFile('osascript', ['-e', 'on run argv', '-e', 'set f to POSIX file (item 1 of argv) as alias',
    '-e', 'tell application "Photos" to import {f} skip check duplicates true', '-e', 'end run', file], { timeout: 120_000 }, err => {
    fs.rmSync(file, { force: true })
    // Not tried again: asking Photos over and over (and maybe a permission prompt each time) helps no one.
    if (err) console.error(`handoff: couldn't add a picture to Photos (is Photos set up, and allowed in System Settings > ` +
      `Privacy & Security > Automation?): ${err.message.trim()}`)
  })
  return marker
}

// ---------- daily recap ----------
// Each evening (6 PM on this Mac, or CLAUDE_WATCH_NOTES_RECAP_HOUR) the watch gets one line per
// chat: the notes it finished today, in the user's own words (never Claude's summaries). Every
// Handoff process tries; a marker file (O_EXCL) makes sure only one sends it.
const RECAP_HOUR = () => Number(process.env.CLAUDE_WATCH_NOTES_RECAP_HOUR ?? 18)
const dayOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export function recap(now = new Date()) {
  const day = dayOf(now)
  const chats = {}
  for (const n of readNotes()) {
    if (n.status !== 'done' || n.source === 'email' || !n.doneAt || dayOf(new Date(n.doneAt)) !== day) continue
    ;(chats[n.chat || n.to || 'Claude'] ??= []).push({ t: n.text.split('\n')[0].slice(0, 80), at: n.doneAt })
  }
  return { recap: day, lines: Object.entries(chats).sort().map(([chat, done]) =>
    ({ chat, done: done.sort((a, b) => a.at.localeCompare(b.at)).map(d => d.t).slice(-10), count: done.length })) }
}

/// Sends today's recap once, after the recap hour, if anything got done. `post` sends it to the watch.
export async function sendRecapIfDue(post, now = new Date()) {
  if (now.getHours() < RECAP_HOUR()) return false
  if (fs.existsSync(path.join(DIR, `recap-${dayOf(now)}`))) return false // sent already: don't even look at the notes
  const r = recap(now)
  if (!r.lines.length) return false
  const marker = path.join(DIR, `recap-${r.recap}`)
  try { fs.writeFileSync(marker, String(process.pid), { flag: 'wx' }) } catch { return false } // sent already
  if (await post(r)) return true
  fs.rmSync(marker, { force: true }) // try again next time
  return false
}

// ---------- recurring tasks ----------
// The watch keeps the list and sends all of it, sealed, on "<topic>-r" whenever it changes; the
// newest list wins. Every Handoff process on this Mac runs them: when one is due, its note is made
// with a fixed id (O_EXCL), so it's made once however many processes notice, and then delivered
// like any watch note. One missed while the Mac was asleep runs when it wakes, up to 2 hours late.
export const SCHEDULES = path.join(DIR, 'schedules.json')
const LATE_MS = 2 * 3_600_000

export function saveSchedules(p) {
  if (!Array.isArray(p?.schedules) || isNaN(Date.parse(p.ts))) return false
  let cur = {}
  try { cur = JSON.parse(fs.readFileSync(SCHEDULES, 'utf8')) } catch {}
  if (cur.ts && Date.parse(cur.ts) >= Date.parse(p.ts)) return false // older than what we have
  const int = (v, max) => Number.isInteger(v) && v >= 0 && v <= max
  const list = p.schedules.slice(0, 20).filter(s => /^[\w-]{1,40}$/.test(s?.id) && typeof s.t === 'string' && s.t.trim() &&
    ['hour', 'day', 'weekday'].includes(s.every) && int(s.h ?? 0, 23) && int(s.m, 59) && !isNaN(Date.parse(s.since)))
    .map(s => ({ id: s.id, t: s.t.slice(0, 2000), every: s.every, h: s.h ?? 0, m: s.m, since: s.since,
      ...(typeof s.to === 'string' && s.to && { to: s.to.slice(0, 40) }) }))
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 })
  writeAtomic(SCHEDULES, JSON.stringify({ ts: p.ts, list }, null, 2))
  return true
}

// When `s` last came due at or before `now`, in this Mac's time zone.
export function lastDue(s, now = new Date()) {
  const d = new Date(now)
  d.setSeconds(0, 0)
  if (s.every === 'hour') {
    d.setMinutes(s.m)
    if (d > now) d.setHours(d.getHours() - 1)
    return d
  }
  d.setHours(s.h, s.m)
  if (d > now) d.setDate(d.getDate() - 1)
  if (s.every === 'weekday') while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() - 1)
  return d
}

// Makes the notes for recurring tasks that are due. Returns the ones this call made.
export function runDueSchedules(now = new Date()) {
  let list = []
  try { list = JSON.parse(fs.readFileSync(SCHEDULES, 'utf8')).list ?? [] } catch { return [] }
  const made = []
  for (const s of list) {
    const due = lastDue(s, now)
    if (due < Date.parse(s.since) || now - due > LATE_MS) continue
    const note = { id: `sched-${s.id}-${due.getTime()}`, text: s.t, at: due.toISOString(), status: 'new', source: 'schedule', ...(s.to && { to: s.to }) }
    fs.mkdirSync(NOTES, { recursive: true, mode: 0o700 })
    try { fs.writeFileSync(noteFile(note.id), JSON.stringify(note, null, 2), { flag: 'wx' }); made.push(note) } catch {} // made already
  }
  return made
}

// ---------- staying up ----------
// A chat's Handoff server and `handoff host` run for hours. One unexpected error in a background chore (a file
// another program has locked, a full disk, a relay answering nonsense) used to end the process, and with it the
// chat's connection to the watch. Now it's logged and the process carries on; the next sweep tries again.
// Errors repeating in a tight loop (over 50 a minute) still end it, so a real fault isn't hidden forever.
export function keepRunning(log) {
  let recent = []
  const handler = kind => e => {
    const now = Date.now()
    recent = recent.filter(t => now - t < 60_000).concat(now)
    log(`unexpected ${kind} (carrying on):`, e?.stack || String(e))
    if (recent.length > 50) { log('too many errors in a minute; stopping'); process.exit(1) }
  }
  process.on('uncaughtException', handler('error'))
  process.on('unhandledRejection', handler('rejection'))
}
