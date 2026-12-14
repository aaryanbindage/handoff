package dev.maxbuda.handoff

import android.annotation.SuppressLint
import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import java.text.SimpleDateFormat
import java.time.Instant
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

// Jot ideas on your wrist; Claude Code does them while you're away.
// There is no chat view: under each note you get a checkmark and Claude's short summary of what
// it did, with no buzz unless Settings → Notifications is on. Also coming back: Claude's suggested next prompt, which you can accept with a tap,
// screenshots (or GIFs) when Claude changed something you can look at, permission prompts from
// `handoff start` chats, which you can allow or deny, a question when Claude needs you to choose,
// and each evening a recap: the notes each chat finished that day, in your own words.

data class Note(val id: String, val text: String, val ts: Long, val to: String? = null, val sent: Boolean = false,
                val file: Attachment? = null, // a photo or recording sent with it
                val answer: String? = null) { // Claude's summary when it finished (watch_note_done's `summary`)
    fun json(): JSONObject = JSONObject().put("id", id).put("text", text).put("ts", ts).put("to", to).put("sent", sent)
        .put("file", file?.json()).put("answer", answer)
    companion object {
        fun from(o: JSONObject) = Note(o.getString("id"), o.getString("text"), o.getLong("ts"), o.optStringOrNull("to"), o.optBoolean("sent"),
            o.optJSONObject("file")?.let(Attachment::from), o.optStringOrNull("answer"))
    }
}

/** A photo (JPEG) or sound recording (M4A) going with a note: its file in Store.outbox until the note is delivered. */
data class Attachment(val file: String, val kind: String) {
    val isPhoto get() = kind == "jpg"
    val nameRes get() = if (isPhoto) R.string.photo else R.string.recording
    fun json(): JSONObject = JSONObject().put("file", file).put("kind", kind)
    companion object {
        fun from(o: JSONObject) = Attachment(o.getString("file"), o.getString("kind"))
    }
}

/** A next prompt Claude suggested when it finished a note (watch_note_done's `suggestion`). */
data class Suggestion(val id: String, val text: String, val chat: String? = null)

/**
 * A permission prompt from a `handoff start` chat, answered here or in the terminal (whichever comes
 * first). Or, with `options`, a question Claude asked (watch_ask): `what` is the question.
 */
data class Approval(val id: String, val tool: String, val what: String, val input: String, val chat: String? = null,
                    val options: List<String>? = null)

/** A screenshot (or GIF) Claude sent. The picture is a file (Store.shotFile); the newest few are kept, saved ones until deleted. */
data class Shot(val id: String, val chat: String? = null, val saved: Boolean = false, val at: Long = System.currentTimeMillis(),
                val note: String? = null) { // the note it's for, whose summary is shown under it
    fun json(): JSONObject = JSONObject().put("id", id).put("chat", chat).put("saved", saved).put("at", at).put("note", note)
    companion object {
        fun from(o: JSONObject) = Shot(o.getString("id"), o.optStringOrNull("chat"), o.optBoolean("saved"), o.optLong("at"), o.optStringOrNull("note"))
    }
}

/** The evening recap: the notes each chat finished today, in the user's words. */
data class Recap(val day: String, val lines: List<Line>) {
    data class Line(val chat: String, val done: List<String>, val count: Int)
    fun json(): JSONObject = JSONObject().put("recap", day).put("lines", JSONArray(lines.map {
        JSONObject().put("chat", it.chat).put("done", JSONArray(it.done)).put("count", it.count)
    }))
    companion object {
        fun from(o: JSONObject): Recap? {
            val lines = o.optJSONArray("lines")?.objects()?.map { Line(it.getString("chat"), it.optJSONArray("done")?.strings() ?: emptyList(), it.optInt("count")) }
            return if (o.has("recap") && !lines.isNullOrEmpty()) Recap(o.getString("recap"), lines) else null
        }
    }
}

/** A note Claude gets on a schedule, run by the Mac (runDueSchedules in server/relay.mjs). */
data class Recurring(
    val id: String = UUID.randomUUID().toString().uppercase(),
    val text: String,
    val every: Every,
    val hour: Int = 9,
    val minute: Int = 0,
    val to: String? = null,
    val since: Long = System.currentTimeMillis(), // never runs for a time before it was made
) {
    enum class Every(val raw: String) { Hour("hour"), Day("day"), Weekday("weekday") }

    fun json(): JSONObject = JSONObject().put("id", id).put("text", text).put("every", every.raw).put("hour", hour)
        .put("minute", minute).put("to", to).put("since", since)

    companion object {
        fun from(o: JSONObject) = Recurring(o.getString("id"), o.getString("text"),
            Every.entries.first { it.raw == o.getString("every") }, o.getInt("hour"), o.getInt("minute"),
            o.optStringOrNull("to"), o.getLong("since"))
    }
}

/** What an open chat is up to, for the Projects screen. */
data class ChatStatus(val working: String? = null, val branch: String? = null, val changes: Int = 0, val ahead: Int = 0)

fun JSONObject.optStringOrNull(k: String): String? = if (has(k) && !isNull(k)) optString(k) else null

/** The app's state. One per process, shared by the app, the tile and the send worker. */
@SuppressLint("StaticFieldLeak") // the application context
object Store {
    private lateinit var context: Context
    private lateinit var prefs: SharedPreferences
    private val scope = MainScope()

    var draft by mutableStateOf(listOf<String>()); private set
    var notes by mutableStateOf(listOf<Note>()); private set
    var suggestion by mutableStateOf<Suggestion?>(null); private set
    var suggestionsOn by mutableStateOf(true); private set
    /** Settings → Screenshots and Computer use, sent with each note (on unless turned off). */
    var screenshotsOn by mutableStateOf(true); private set
    var computerUseOn by mutableStateOf(true); private set
    /** Settings → Notifications: buzz when something comes in from the Mac (off at first, to stay focused). */
    var notificationsOn by mutableStateOf(false); private set
    /** Open Claude Code chats (`handoff start` sessions), by name. */
    var chats by mutableStateOf(listOf<String>()); private set
    /** Projects `handoff host` can start a new chat in (empty when it isn't running). */
    var projects by mutableStateOf(listOf<String>()); private set
    /** Chats `handoff host` runs, which it can open on the Mac (Open on computer). */
    var hostedChats by mutableStateOf(setOf<String>()); private set
    /** The name of the host's folder (shown as the top of the folder browser). */
    var hostRoot by mutableStateOf<String?>(null); private set
    /** Chats we asked the host to start that haven't announced themselves yet. */
    var starting by mutableStateOf(setOf<String>()); private set
    /** What each open chat is doing, by name. */
    var status by mutableStateOf(mapOf<String, ChatStatus>()); private set
    var schedules by mutableStateOf(listOf<Recurring>()); private set
    /** Permission prompts waiting for an answer, oldest first. */
    var approvals by mutableStateOf(listOf<Approval>()); private set
    /** The chat new notes go to; null sends to any open chat. */
    var target by mutableStateOf<String?>(null); private set
    var pairing by mutableStateOf<Pairing?>(null); private set
    /** Screenshots and GIFs from Claude, newest first: the last few, plus any you saved. */
    var shots by mutableStateOf(listOf<Shot>()); private set
    /** This evening's recap, until dismissed or the next one comes. */
    var recap by mutableStateOf<Recap?>(null); private set
    /** One-tap notes (Quick reply), editable there. */
    var quickReplies by mutableStateOf(listOf<String>()); private set
    var theme by mutableStateOf(Theme.Clay); private set
    /** A photo or recording waiting to go with the next note. */
    var attachment by mutableStateOf<Attachment?>(null); private set
    /**
     * Whether the Mac takes photos, recordings and Save to Photos: an older one would turn them into
     * empty notes. Learned from its chats' heartbeats, and remembered.
     */
    var macTakesFiles by mutableStateOf(false); private set
    var themedBackground by mutableStateOf(true); private set

    const val CHAT_WINDOW = "20m" // chats announce themselves when they change, and every 15 minutes
    const val APPROVAL_WINDOW = "10m" // older prompts have likely been answered at the Mac
    private const val KEEP = 12
    const val KEEP_SHOTS = 5 // unsaved
    /** What Ship it sends. */
    const val SHIP_IT = "Ship it: commit all the changes with a clear message and push them. If this project is deployed " +
        "somewhere (a website with a deploy script or hosting set up), deploy it too. Don't change anything else."
    private val retryDelay = 15.seconds

    private var sending: Job? = null
    private var refreshing: Job? = null
    private var retry: Job? = null

    fun init(c: Context) {
        if (::context.isInitialized) return
        context = c.applicationContext
        prefs = context.getSharedPreferences("handoff", Context.MODE_PRIVATE)
        draft = prefs.getString("draft", null)?.let { JSONArray(it).strings() } ?: emptyList()
        notes = prefs.getString("notes", null)?.let { a -> JSONArray(a).objects().map(Note::from) } ?: emptyList()
        suggestionsOn = prefs.getBoolean("suggestionsOn", true)
        screenshotsOn = prefs.getBoolean("screenshotsOn", true)
        computerUseOn = prefs.getBoolean("computerUseOn", true)
        notificationsOn = prefs.getBoolean("notificationsOn", false)
        suggestion = prefs.getString("suggestion", null)?.let { JSONObject(it) }
            ?.let { Suggestion(it.getString("id"), it.getString("text"), it.optStringOrNull("chat")) }
        target = prefs.getString("target", null)
        schedules = prefs.getString("schedules", null)?.let { a -> JSONArray(a).objects().map(Recurring::from) } ?: emptyList()
        theme = Theme.entries.firstOrNull { it.name == prefs.getString("theme", null) } ?: Theme.Clay
        themedBackground = prefs.getBoolean("themedBackground", true)
        pairing = PairingVault.load(prefs)
        shots = prefs.getString("shots", null)?.let { a -> JSONArray(a).objects().map(Shot::from) } ?: emptyList()
        recap = prefs.getString("recap", null)?.let { Recap.from(JSONObject(it)) }
        quickReplies = prefs.getString("quickReplies", null)?.let { JSONArray(it).strings() } ?: defaultQuickReplies()
        attachment = prefs.getString("attachment", null)?.let { Attachment.from(JSONObject(it)) }
        macTakesFiles = prefs.getBoolean("macTakesFiles", false)
    }

    fun defaultQuickReplies() = listOf(R.string.keep_going, R.string.commit_it, R.string.run_the_tests, R.string.undo_that).map(context::getString)

    // ----- settings -----

    fun updateTheme(t: Theme) { theme = t; prefs.edit().putString("theme", t.name).apply() }
    fun updateThemedBackground(on: Boolean) { themedBackground = on; prefs.edit().putBoolean("themedBackground", on).apply() }

    /** Settings → Suggestions. Off: no polling, nothing shown; back on: only suggestions from then on. */
    fun updateSuggestionsOn(on: Boolean) {
        suggestionsOn = on
        prefs.edit().putBoolean("suggestionsOn", on).apply()
        if (on) prefs.edit().putString("suggestionSince", (System.currentTimeMillis() / 1000).toString()).apply()
        else updateSuggestion(null)
    }

    fun updateScreenshotsOn(on: Boolean) { screenshotsOn = on; prefs.edit().putBoolean("screenshotsOn", on).apply() }
    fun updateComputerUseOn(on: Boolean) { computerUseOn = on; prefs.edit().putBoolean("computerUseOn", on).apply() }
    fun updateNotificationsOn(on: Boolean) { notificationsOn = on; prefs.edit().putBoolean("notificationsOn", on).apply() }

    /** Something came in from the Mac: a buzz, if Settings → Notifications is on. */
    private fun arrived() { if (notificationsOn) Haptic.notification(context) }

    fun updateTarget(t: String?) { target = t; prefs.edit().putString("target", t).apply() }

    private fun updateSuggestion(s: Suggestion?) {
        suggestion = s
        prefs.edit().putString("suggestion", s?.let { JSONObject().put("id", it.id).put("text", it.text).put("chat", it.chat).toString() }).apply()
    }

    // ----- writing and sending -----

    fun addLine(text: String) {
        val t = text.trim()
        if (t.isNotEmpty()) { draft = draft + t; save() }
    }

    fun removeLine(i: Int) { draft = draft.filterIndexed { j, _ -> j != i }; save() }

    fun send() {
        val text = draft.joinToString("\n")
        if (text.isEmpty() && attachment == null) return
        draft = emptyList()
        val file = attachment
        updateAttachment(null)
        enqueue(text, target, file)
    }

    // ----- photos and recordings -----

    private val outbox by lazy { java.io.File(context.filesDir, "outbox").apply { mkdirs() } }
    fun fileOf(a: Attachment) = java.io.File(outbox, a.file)

    /**
     * The most a photo, recording or Save to Photos can be: it's sent sealed and base64'd twice (about
     * 1.8 times as big), through ntfy.sh under about 1.1 MB, through your own relay under 24 MB.
     */
    val sendLimit: Int get() = if (pairing?.topicURL?.startsWith(Relay.base) != false) 600 * 1024 else 12 * 1024 * 1024

    /** Puts a photo (JPEG) or recording (M4A) with the next note, in place of any before it. False if it's too big. */
    fun attach(bytes: ByteArray, kind: String): Boolean {
        removeAttachment()
        if (bytes.size > sendLimit) return false
        val a = Attachment("${UUID.randomUUID()}.$kind", kind)
        if (runCatching { fileOf(a).writeBytes(bytes) }.isFailure) return false
        updateAttachment(a)
        Haptic.success(context)
        return true
    }

    /** Like attach(bytes, kind), for a file already on disk (a recording): moved, not read and written again. */
    fun attach(moving: java.io.File, kind: String): Boolean {
        removeAttachment()
        if (moving.length() > sendLimit) return false
        val a = Attachment("${UUID.randomUUID()}.$kind", kind)
        if (!moving.renameTo(fileOf(a))) return false
        updateAttachment(a)
        Haptic.success(context)
        return true
    }

    fun removeAttachment() {
        attachment?.let { fileOf(it).delete() }
        updateAttachment(null)
    }

    private fun updateAttachment(a: Attachment?) { attachment = a; prefs.edit().putString("attachment", a?.json()?.toString()).apply() }

    /** A picked photo, made small enough for the relay: a JPEG at most 1280 px on its longest side. */
    suspend fun photoJPEG(uri: android.net.Uri): ByteArray? = kotlinx.coroutines.withContext(Dispatchers.IO) {
        runCatching {
            val bitmap = android.graphics.ImageDecoder.decodeBitmap(android.graphics.ImageDecoder.createSource(context.contentResolver, uri)) { d, info, _ ->
                val scale = minOf(1f, 1280f / maxOf(info.size.width, info.size.height))
                d.setTargetSize((info.size.width * scale).toInt().coerceAtLeast(1), (info.size.height * scale).toInt().coerceAtLeast(1))
                d.allocator = android.graphics.ImageDecoder.ALLOCATOR_SOFTWARE
            }
            java.io.ByteArrayOutputStream().also { bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, 70, it) }.toByteArray()
        }.getOrNull()
    }

    /**
     * Save to Photos: the picture goes to the Mac, whose Photos imports it (as on the Apple Watch, which
     * can't add to a photo library). Returns whether it was sent.
     */
    suspend fun saveToPhotos(id: String): Boolean {
        val p = pairing ?: return false
        val bytes = kotlinx.coroutines.withContext(Dispatchers.IO) { runCatching { shotFile(id).readBytes() }.getOrNull() } ?: return false
        if (bytes.size > sendLimit) return false
        val o = JSONObject().put("photo", java.util.Base64.getEncoder().encodeToString(bytes)).put("pid", id).put("ts", iso(System.currentTimeMillis()))
        val sent = Relay.send(o, p.key, p.topicURL) == 200
        if (sent) Haptic.success(context) else Haptic.down(context)
        return sent
    }

    /** Sends a quick reply as a note, to the chosen chat. */
    fun sendQuick(text: String) = enqueue(text, target)

    fun updateQuickReplies(list: List<String>) { quickReplies = list; prefs.edit().putString("quickReplies", JSONArray(list).toString()).apply() }

    /** Ship it: asks `chat` to commit, push and deploy what it did. */
    fun shipIt(chat: String) = enqueue(SHIP_IT, chat)

    /**
     * Stop: asks `chat` to stop the note it's working on. A `handoff host` chat is stopped by the host;
     * a `handoff start` chat gets the message from its own server. Returns false if it couldn't be sent.
     */
    suspend fun stop(chat: String): Boolean {
        val p = pairing ?: return false
        val sent = if (chat in hostedChats) askHost(mapOf("stop" to chat))
            else Relay.publish(JSONObject().put("stop", chat).put("ts", iso(System.currentTimeMillis())), p.key, "${p.topicURL}-v") != null
        if (sent) Haptic.down(context)
        return sent
    }

    /** Tell Claude (the tile, or a voice note straight from the launcher): queues it for the chosen chat. */
    fun sendNow(text: String) { if (text.isNotBlank()) enqueue(text.trim(), target) }

    /** Sends Claude's suggestion back to it as a new note. */
    fun acceptSuggestion() {
        val s = suggestion ?: return
        updateSuggestion(null)
        enqueue(s.text, s.chat ?: target)
    }

    fun dismissSuggestion() = updateSuggestion(null)

    private fun enqueue(text: String, chat: String?, file: Attachment? = null) {
        val n = notes.toMutableList()
        n.add(0, Note(UUID.randomUUID().toString().uppercase(), text, System.currentTimeMillis(), chat, file = file))
        // Trim history, but never drop a note that hasn't been delivered yet.
        while (n.size > KEEP) { val i = n.indexOfLast { it.sent }; if (i < 0) break; n.removeAt(i) }
        notes = n
        save()
        Haptic.success(context)
        scope.launch { flush() }
    }

    /** Debug builds only (MainActivity's extras): sample state for screenshots. */
    fun seed(draft: List<String>?, notes: List<Note>?) {
        draft?.let { this.draft = it }
        notes?.let { this.notes = it }
        save()
    }

    /** Settings → Delete All History. Notes still waiting to send are kept, so no idea is lost. */
    fun clearHistory() { notes = notes.filter { !it.sent }; save() }

    /** Tap a note still waiting to send, and confirm: it isn't sent. */
    fun deleteUnsent(id: String) {
        notes.firstOrNull { it.id == id && !it.sent }?.file?.let { fileOf(it).delete() }
        notes = notes.filter { it.id != id || it.sent }
        save()
    }

    val pending get() = notes.count { !it.sent }

    /**
     * Delivers queued notes oldest first. On failure, retries every 15s while the app runs, and
     * the send worker keeps trying in the background until it gets through (see SendWorker).
     * A call made while a delivery is running waits for that one to finish.
     */
    suspend fun flush() {
        sending?.let { return it.join() }
        if (pairing == null) return
        val job = scope.launch { if (deliver()) syncSchedules() }
        sending = job
        job.join()
        if (sending == job) sending = null // not if updatePairing replaced it meanwhile
    }

    /** Returns false if a note couldn't be sent (a retry is scheduled). */
    private suspend fun deliver(): Boolean {
        val p = pairing ?: return false
        for (original in notes.reversed().filter { !it.sent }) {
            var note = original
            var status = post(note, p)
            // The relay won't take its photo or recording (413: too big, or over its limits): send the
            // note without it, saying so, rather than hold up every note after it.
            if (status == 413 && note.file != null) {
                val file = note.file!!
                fileOf(file).delete()
                val what = context.getString(file.nameRes).lowercase()
                note = note.copy(text = listOf(note.text, context.getString(R.string.file_not_sent, what)).filter { it.isNotEmpty() }.joinToString("\n\n"), file = null)
                notes = notes.map { if (it.id == note.id) note else it }
                save()
                status = post(note, p)
            }
            if (status != 200) {
                scheduleRetry()
                return false
            }
            note.file?.let { fileOf(it).delete() } // the Mac has it now
            notes = notes.map { if (it.id == note.id) it.copy(sent = true) else it }
            save()
        }
        return true
    }

    private fun scheduleRetry() {
        retry?.cancel()
        retry = scope.launch { delay(retryDelay); flush() }
        SendWorker.schedule(context)
    }

    /** The relay's HTTP status (200: sent), or 0 if it couldn't be reached. */
    private suspend fun post(note: Note, p: Pairing): Int {
        val fields = JSONObject().put("id", note.id).put("t", note.text).put("ts", iso(note.ts))
        note.to?.let { fields.put("to", it) }
        note.file?.let { f ->
            val bytes = kotlinx.coroutines.withContext(Dispatchers.IO) { runCatching { fileOf(f).readBytes() }.getOrNull() }
            if (bytes != null) fields.put("f", java.util.Base64.getEncoder().encodeToString(bytes)).put("fk", f.kind)
        }
        fields.put("mp4", "1") // we play MP4 clips, so Claude may send one instead of a GIF
        fields.put("anySize", "1") // of any size
        fields.put("shots", if (screenshotsOn) "1" else "0").put("screen", if (computerUseOn) "1" else "0")
        return Relay.send(fields, p.key, p.topicURL)
    }

    private fun save() {
        prefs.edit()
            .putString("draft", JSONArray(draft).toString())
            .putString("notes", JSONArray(notes.map { it.json() }).toString())
            .apply()
    }

    // ----- what comes back -----

    /** Checks chats, suggestions and permission prompts at the same time; overlapping calls share one. */
    suspend fun refresh() {
        refreshing?.let { return it.join() }
        val job = scope.launch {
            coroutineScope {
                launch { checkChats() }
                launch { checkSuggestion() }
                launch { checkApprovals() }
                launch { checkScreenshots() }
                launch { syncSchedules() }
            }
        }
        refreshing = job
        job.join()
        refreshing = null
    }

    /** The chat picker's choices: open chats, plus the chosen one even while it's offline. */
    val chatChoices: List<String> get() = target?.takeIf { it !in chats }?.let { chats + it } ?: chats

    /** Rebuilds the list of open chats from the last few minutes of heartbeats on "<topic>-c". */
    suspend fun checkChats() {
        val p = pairing ?: return
        val events = Relay.poll("${p.topicURL}-c/json?poll=1&since=$CHAT_WINDOW", p.key) ?: return
        if (pairing?.topicURL != p.topicURL) return
        val open = mutableSetOf<String>()
        var hostProjects = listOf<String>()
        var hostChats = listOf<String>()
        val git = mutableMapOf<String, ChatStatus>()
        val beatWorking = mutableMapOf<String, String?>()
        val hostWorking = mutableMapOf<String, String?>()
        for (b in events.mapNotNull { it.body }) {
            if (b.optBoolean("files") && !macTakesFiles) { macTakesFiles = true; prefs.edit().putBoolean("macTakesFiles", true).apply() }
            b.optStringOrNull("repo")?.let { repo ->
                // From `handoff start` (git only) or `handoff host` (git, and the note it's running).
                git[repo] = ChatStatus(branch = b.optStringOrNull("branch"), changes = b.optInt("changes"), ahead = b.optInt("ahead"))
                hostWorking[repo] = b.optStringOrNull("working")
                continue
            }
            if (b.has("host")) {
                val gone = b.optBoolean("gone")
                hostProjects = if (gone) emptyList() else b.optJSONArray("projects")?.strings() ?: emptyList()
                hostChats = if (gone) emptyList() else b.optJSONArray("chats")?.strings() ?: emptyList()
                b.optStringOrNull("root")?.let { hostRoot = it }
            }
            val name = b.optStringOrNull("chat")?.takeIf { it.isNotEmpty() } ?: continue
            if (b.optBoolean("gone")) open.remove(name) else { open.add(name); beatWorking[name] = b.optStringOrNull("working") }
        }
        open.addAll(hostChats)
        val s = open.associateWith { name ->
            (git[name] ?: ChatStatus()).copy(working = if (name in hostChats) hostWorking[name] else beatWorking[name])
        }
        if (s != status) status = s
        val sorted = open.sortedWith(String.CASE_INSENSITIVE_ORDER)
        if (sorted != chats) chats = sorted
        if (hostProjects != projects) projects = hostProjects
        if (hostChats.toSet() != hostedChats) hostedChats = hostChats.toSet()
        starting = starting - open
    }

    /** Sends a sealed request to `handoff host` on "<topic>-n". */
    private suspend fun askHost(fields: Map<String, String?>): Boolean {
        val p = pairing ?: return false
        val o = JSONObject()
        fields.forEach { (k, v) -> if (v != null) o.put(k, v) }
        o.put("ts", iso(System.currentTimeMillis()))
        return Relay.publish(o, p.key, "${p.topicURL}-n") != null
    }

    /** The subfolders of `path` (relative to the host's folder; "" is the top), or null if the Mac didn't answer. */
    suspend fun listFolders(path: String, timeout: Duration = 12.seconds): List<String>? {
        val p = pairing ?: return null
        val id = UUID.randomUUID().toString().uppercase()
        val since = System.currentTimeMillis() / 1000 - 1
        if (!askHost(mapOf("ls" to path, "id" to id))) return null
        // Listen on the reply topic instead of polling it, so the folders show as soon as the Mac
        // answers. `since` covers a reply that arrives before the stream is open.
        return withTimeoutOrNull(timeout) {
            Relay.stream("${p.topicURL}-l/json?since=$since", p.key) { ev ->
                ev.body?.takeIf { it.optString("id") == id }?.let { it.optJSONArray("dirs")?.strings() ?: emptyList() }
            }
        }
    }

    /** The name a new chat in `path` (or in a new folder there) gets unless you change it. */
    fun defaultChatName(path: String, newFolder: String? = null): String =
        newFolder ?: path.split("/").lastOrNull { it.isNotEmpty() } ?: hostRoot ?: "Chat"

    /**
     * Asks `handoff host` to open a new chat in `path`, optionally in a new folder made there first,
     * and points new notes at it. Notes sent before it's up wait for it.
     */
    suspend fun startChat(path: String, newFolder: String? = null, name: String? = null): Boolean {
        val typed = (name ?: "").trim().take(40)
        val base = typed.ifEmpty { defaultChatName(path, newFolder) }
        var chosen = base
        var n = 1
        while (chosen in chats || chosen in starting) { n++; chosen = "$base $n" }
        if (!askHost(mapOf("path" to path, "name" to chosen, "create" to newFolder))) return false
        starting = starting + chosen
        updateTarget(chosen)
        Haptic.success(context)
        return true
    }

    /** Asks `handoff host` to open one of its chats on the Mac, as a Claude Code window in Terminal. */
    suspend fun openOnComputer(name: String): Boolean {
        if (name !in hostedChats || !askHost(mapOf("open" to name))) return false
        Haptic.success(context)
        return true
    }

    /** Rebuilds the permission prompts from the last few minutes on "<topic>-p", leaving out ones answered here. */
    suspend fun checkApprovals() {
        val p = pairing ?: return
        val events = Relay.poll("${p.topicURL}-p/json?poll=1&since=$APPROVAL_WINDOW", p.key) ?: return
        if (pairing?.topicURL != p.topicURL) return
        val answered = answered()
        val open = mutableListOf<Approval>()
        for (b in events.mapNotNull { it.body }) {
            val id = b.optStringOrNull("p") ?: b.optStringOrNull("q") ?: continue
            if (id in answered || open.any { it.id == id }) continue
            val options = b.optJSONArray("options")?.strings()
            open += if (b.has("q") && options != null) Approval(id, "", b.optString("question"), "", b.optStringOrNull("chat"), options)
                else Approval(id, b.optStringOrNull("tool") ?: "a tool", b.optString("what"), b.optString("input"), b.optStringOrNull("chat"))
        }
        if (open.any { a -> approvals.none { it.id == a.id } }) arrived()
        if (open != approvals) approvals = open
    }

    private fun answered() = prefs.getString("answered", null)?.let { JSONArray(it).strings() } ?: emptyList()

    /** Allows or denies a permission prompt. Returns false if the answer couldn't be sent. */
    suspend fun answer(a: Approval, allow: Boolean): Boolean {
        val p = pairing ?: return false
        val o = JSONObject().put("v", a.id).put("ok", allow).put("ts", iso(System.currentTimeMillis()))
        a.chat?.let { o.put("chat", it) }
        if (Relay.publish(o, p.key, "${p.topicURL}-v") == null) return false
        markAnswered(a)
        if (allow) Haptic.success(context) else Haptic.down(context)
        return true
    }

    /** Answers a question Claude asked with one of its options. Returns false if it couldn't be sent. */
    suspend fun choose(a: Approval, option: String): Boolean {
        val p = pairing ?: return false
        val o = JSONObject().put("a", a.id).put("choice", option).put("ts", iso(System.currentTimeMillis()))
        a.chat?.let { o.put("chat", it) }
        if (Relay.publish(o, p.key, "${p.topicURL}-v") == null) return false
        markAnswered(a)
        Haptic.success(context)
        return true
    }

    private fun markAnswered(a: Approval) {
        prefs.edit().putString("answered", JSONArray((answered() + a.id).takeLast(50)).toString()).apply()
        approvals = approvals.filter { it.id != a.id }
    }

    /** Picks up the newest suggestion the Mac posted to "<topic>-s" since we last looked, and the evening recap. */
    suspend fun checkSuggestion() {
        val p = pairing ?: return
        val since = prefs.getString("suggestionSince", null) ?: "12h"
        val events = Relay.poll("${p.topicURL}-s/json?poll=1&since=$since", p.key) ?: return
        if (pairing?.topicURL != p.topicURL) return // changed meanwhile
        // Advance past everything seen, including junk, so it isn't fetched again.
        events.lastOrNull()?.let { prefs.edit().putString("suggestionSince", it.id).apply() }
        if (suggestionsOn) events.lastOrNull { it.body?.optString("s")?.isNotEmpty() == true }?.let {
            updateSuggestion(Suggestion(it.id, it.body!!.getString("s"), it.body.optStringOrNull("chat")))
        }
        // Claude's summary of each note it finished, shown under the note.
        val answers = events.mapNotNull { e -> e.body?.let { b -> b.optStringOrNull("note")?.let { it to b.optString("a") } } }
            .filter { (_, a) -> a.isNotEmpty() }.toMap()
        if (notes.any { it.answer == null && it.id in answers }) {
            notes = notes.map { n -> if (n.answer == null) answers[n.id]?.let { n.copy(answer = it) } ?: n else n }
            save(); arrived()
        }
        events.mapNotNull { e -> e.body?.let(Recap::from) }.lastOrNull()?.let { updateRecap(it); arrived() }
    }

    fun updateRecap(r: Recap?) { recap = r; prefs.edit().putString("recap", r?.json()?.toString()).apply() }

    // ----- screenshots -----

    fun shotFile(id: String) = java.io.File(java.io.File(context.filesDir, "shots").apply { mkdirs() }, id.filter(Char::isLetterOrDigit))

    /**
     * Picks up the screenshots chats posted to "<topic>-i" since we last looked (the newest few). They're
     * too big for a relay message, so each is an attachment (kept about 3 hours) that we download.
     */
    suspend fun checkScreenshots() {
        val p = pairing ?: return
        val since = prefs.getString("screenshotSince", null) ?: "3h"
        val events = Relay.poll("${p.topicURL}-i/json?poll=1&since=$since", p.key) ?: return
        if (pairing?.topicURL != p.topicURL) return
        val got = mutableListOf<Shot>()
        for (ev in events.reversed()) { // newest first: only the latest few are kept
            if (got.size >= KEEP_SHOTS) break
            if (shots.any { it.id == ev.id }) continue
            var body = ev.body
            ev.attachment?.let { a ->
                // Not downloaded (offline, or it expired): try again next time, unless it's gone for good.
                val sealed = Relay.download(a.url) ?: return
                body = runCatching { JSONObject(String(Crypto.open(sealed, p.key))) }.getOrNull()
            }
            val bytes = body?.optStringOrNull("i")?.let { runCatching { java.util.Base64.getDecoder().decode(it) }.getOrNull() } ?: continue
            if (!Picture.isImage(bytes) && !Picture.isVideo(bytes)) continue
            val shot = Shot(ev.id, body.optStringOrNull("chat"), note = body.optStringOrNull("note"))
            if (runCatching { kotlinx.coroutines.withContext(Dispatchers.IO) { shotFile(shot.id).writeBytes(bytes) } }.isSuccess) got += shot
        }
        if (pairing?.topicURL != p.topicURL) return
        if (got.isNotEmpty()) { updateShots(got + shots); arrived() }
        events.lastOrNull()?.let { prefs.edit().putString("screenshotSince", it.id).apply() }
    }

    /** Save: keeps a shot until you delete it, however many new ones come. */
    fun toggleSave(id: String) = updateShots(shots.map { if (it.id == id) it.copy(saved = !it.saved) else it })

    /** Claude's summary of the note a screenshot is for, once it has come. */
    fun summary(shot: Shot): String? = shot.note?.let { id -> notes.firstOrNull { it.id == id }?.answer }

    fun deleteShot(id: String) {
        shotFile(id).delete()
        updateShots(shots.filter { it.id != id })
    }

    /** Keeps every saved shot and the newest few others. */
    private fun updateShots(list: List<Shot>) {
        val extra = list.filter { !it.saved }.drop(KEEP_SHOTS).map { it.id }.toSet()
        extra.forEach { shotFile(it).delete() }
        shots = list.filter { it.id !in extra }
        prefs.edit().putString("shots", JSONArray(shots.map { it.json() }).toString()).apply()
    }

    // ----- recurring -----

    fun addSchedule(r: Recurring) = updateSchedules(schedules + r)
    fun removeSchedule(id: String) = updateSchedules(schedules.filter { it.id != id })

    private fun updateSchedules(list: List<Recurring>) {
        schedules = list
        prefs.edit().putString("schedules", JSONArray(list.map { it.json() }).toString()).putBoolean("schedulesUnsent", true).apply()
        scope.launch { syncSchedules() }
    }

    /**
     * Sends the whole list of recurring tasks to the Mac, sealed, on "<topic>-r", if it changed since
     * it was last sent. The newest list wins there; the relay keeps it 12 hours, the Mac the last one.
     * Also sent again every 10 hours: a Mac with no Handoff running in those 12 hours would otherwise
     * never hear of the change (it kept running a deleted daily task).
     */
    suspend fun syncSchedules() {
        val p = pairing ?: return
        val stale = System.currentTimeMillis() - prefs.getLong("schedulesSentAt", 0) > 10 * 3_600_000L
        if (!prefs.getBoolean("schedulesUnsent", false) && !stale) return
        val sent = schedules
        val list = JSONArray(sent.map { r ->
            JSONObject().put("id", r.id).put("t", r.text).put("every", r.every.raw).put("h", r.hour).put("m", r.minute)
                .put("since", iso(r.since)).also { o -> r.to?.let { o.put("to", it) } }
        })
        val body = JSONObject().put("schedules", list).put("ts", Instant.now().toString()) // to the millisecond
        if (Relay.publish(body, p.key, "${p.topicURL}-r") == null || pairing?.topicURL != p.topicURL) return
        if (schedules != sent) return // edited while sending: that edit's own sync sends the new list
        prefs.edit().putBoolean("schedulesUnsent", false).putLong("schedulesSentAt", System.currentTimeMillis()).apply()
    }

    // ----- pairing -----

    fun updatePairing(p: Pairing?) {
        // A send still trying the old pairing would hold up the queue: stop it, start over.
        sending?.cancel(); sending = null
        retry?.cancel()
        pairing = p
        status = emptyMap()
        if (schedules.isNotEmpty()) prefs.edit().putBoolean("schedulesUnsent", true).apply() // the new pairing's Mac needs the list
        updateSuggestion(null)
        updateRecap(null)
        chats = emptyList(); projects = emptyList(); hostedChats = emptySet(); starting = emptySet(); approvals = emptyList()
        updateTarget(null)
        prefs.edit().remove("suggestionSince").remove("screenshotSince").apply()
        PairingVault.save(prefs, p)
        if (p != null) { Haptic.success(context); scope.launch { flush() } }
    }

    // ----- helpers -----

    /** ISO 8601 to the second, in UTC, like Swift's ISO8601Format(). */
    private fun iso(ms: Long): String = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US)
        .apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(ms))
}

fun JSONArray.strings() = (0 until length()).map { getString(it) }
fun JSONArray.objects() = (0 until length()).map { getJSONObject(it) }

/** The pairing (relay topic and key), sealed with a key that never leaves the watch's keystore. */
object PairingVault {
    private const val ALIAS = "handoff-pairing"

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build())
            generateKey()
        }
    }

    fun load(prefs: SharedPreferences): Pairing? = runCatching {
        val b = java.util.Base64.getDecoder().decode(prefs.getString("pairing", null) ?: return null)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, b, 0, 12))
        val o = JSONObject(String(c.doFinal(b, 12, b.size - 12)))
        Pairing(o.getString("topicURL"), java.util.Base64.getDecoder().decode(o.getString("key")))
    }.getOrNull()

    fun save(prefs: SharedPreferences, p: Pairing?) {
        if (p == null) { prefs.edit().remove("pairing").apply(); return }
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key())
        val plain = JSONObject().put("topicURL", p.topicURL).put("key", p.key.b64()).toString().toByteArray()
        prefs.edit().putString("pairing", (c.iv + c.doFinal(plain)).b64()).commit()
    }
}
