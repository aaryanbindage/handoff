package dev.maxbuda.handoff

import android.app.Activity
import android.app.RemoteInput
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Forum
import androidx.compose.material.icons.filled.Mic
import androidx.compose.material.icons.filled.AddPhotoAlternate
import androidx.compose.material.icons.filled.GraphicEq
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AddComment
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.BookmarkBorder
import androidx.compose.material.icons.filled.Collections
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.LocalShipping
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Circle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.KeyboardReturn
import androidx.compose.material.icons.filled.Repeat
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Settings
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.navArgument
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.ScalingLazyListScope
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.foundation.lazy.itemsIndexed
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material3.AlertDialog
import androidx.wear.compose.material3.AlertDialogDefaults
import androidx.wear.compose.material3.AppScaffold
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.ButtonDefaults
import androidx.wear.compose.material3.CircularProgressIndicator
import androidx.wear.compose.material3.ColorScheme
import androidx.wear.compose.material3.EdgeButton
import androidx.wear.compose.material3.EdgeButtonSize
import androidx.wear.compose.material3.FilledTonalButton
import androidx.wear.compose.material3.Icon
import androidx.wear.compose.material3.ListHeader
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.ScreenScaffold
import androidx.wear.compose.material3.SwitchButton
import androidx.wear.compose.material3.Text
import androidx.wear.compose.material3.TimePicker
import androidx.wear.compose.navigation.SwipeDismissableNavHost
import androidx.wear.compose.navigation.composable
import androidx.wear.compose.navigation.rememberSwipeDismissableNavController
import androidx.wear.input.RemoteInputIntentHelper
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.LocalTime
import org.json.JSONArray
import java.util.UUID
import kotlin.time.Duration.Companion.seconds

class MainActivity : ComponentActivity() {
    /** Set when the tile or complication opened the app to jot an idea straight away. */
    private var jot by mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Store.init(this)
        if (BuildConfig.DEBUG) debugExtras(intent)
        jot = wantsJot(intent)
        setContent { HandOffApp(jot) { jot = false } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (wantsJot(intent)) jot = true
    }

    private fun wantsJot(i: Intent?) = i?.action == ACTION_JOT || i?.getBooleanExtra(EXTRA_JOT, false) == true

    override fun onResume() {
        super.onResume()
        lifecycleScope.launch { Store.flush() }
    }

    /**
     * Debug builds only, for tests and screenshots, like the Apple Watch app's launch arguments:
     * `-e relay URL`, `-e pairCode CODE`, `--ez resetPairing true`, `-e theme Blue`, `-e target CHAT`,
     * `--ez suggestionsOn false`, `-e draft '["line", …]'` and `-e notes '[{"text", "to", "mins"}, …]'` (sent, minutes ago).
     */
    private fun debugExtras(i: Intent?) {
        i ?: return
        i.getStringExtra("relay")?.let { Relay.base = it }
        if (i.getBooleanExtra("resetPairing", false)) Store.updatePairing(null)
        i.getStringExtra("theme")?.let { t -> Theme.entries.firstOrNull { it.name.equals(t, true) }?.let(Store::updateTheme) }
        i.getStringExtra("target")?.let(Store::updateTarget)
        if (i.hasExtra("suggestionsOn")) Store.updateSuggestionsOn(i.getBooleanExtra("suggestionsOn", true))
        val draft = i.getStringExtra("draft")?.let { JSONArray(it).strings() }
        val notes = i.getStringExtra("notes")?.let { a ->
            JSONArray(a).objects().map { o ->
                Note(UUID.randomUUID().toString().uppercase(), o.getString("text"),
                    System.currentTimeMillis() - o.optLong("mins") * 60_000, o.optStringOrNull("to"), sent = true)
            }
        }
        if (draft != null || notes != null) Store.seed(draft, notes)
        launchCode = i.getStringExtra("pairCode")?.let(Pairer::normalize)
    }

    companion object {
        const val ACTION_JOT = "dev.maxbuda.handoff.JOT"
        const val EXTRA_JOT = "jot" // from the tile, which can't set an action
        /** `-e pairCode` in debug builds: the code the first pair screen shows. Used once. */
        var launchCode: String? = null
    }
}

@Composable
fun HandOffApp(jot: Boolean, jotHandled: () -> Unit) {
    val theme = Store.theme
    MaterialTheme(colorScheme = schemeFor(theme.color)) {
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            if (Store.themedBackground) {
                // The chosen color as a soft glow behind the screen, unless Settings → Background is off.
                Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(theme.color.copy(alpha = 0.45f), Color.Black))))
            }
            AppScaffold {
                if (Store.pairing == null) PairScreen() else Navigation(jot, jotHandled)
            }
        }
    }
}

private fun schemeFor(c: Color) = ColorScheme(
    primary = c,
    primaryDim = c,
    primaryContainer = c.copy(alpha = 0.35f).compositeOver(Color(0xFF1C1B1F)),
    onPrimary = Color.Black,
    onPrimaryContainer = Color.White,
    background = Color.Transparent,
)

private fun Color.compositeOver(bg: Color) = Color(
    red * alpha + bg.red * (1 - alpha), green * alpha + bg.green * (1 - alpha), blue * alpha + bg.blue * (1 - alpha), 1f)

/** Opens the watch's keyboard / voice input and hands back what was typed or said. */
@Composable
fun rememberTextInput(label: String, onText: (String) -> Unit): () -> Unit {
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        if (res.resultCode != Activity.RESULT_OK) return@rememberLauncherForActivityResult
        val text = res.data?.let { RemoteInput.getResultsFromIntent(it) }?.getCharSequence("text")?.toString()
        if (!text.isNullOrBlank()) onText(text)
    }
    return {
        val intent = RemoteInputIntentHelper.createActionRemoteInputIntent()
        RemoteInputIntentHelper.putRemoteInputsExtra(intent, listOf(RemoteInput.Builder("text").setLabel(label).build()))
        launcher.launch(intent)
    }
}

/** A scrolling screen: header, then items, with an optional button hugging the bottom edge. */
@Composable
fun ListScreen(
    title: String?,
    edgeButton: (@Composable () -> Unit)? = null,
    content: ScalingLazyListScope.() -> Unit,
) {
    val state = rememberScalingLazyListState()
    val list: @Composable (PaddingValues) -> Unit = { padding ->
        ScalingLazyColumn(state = state, contentPadding = padding, modifier = Modifier.fillMaxSize()) {
            if (title != null) item { ListHeader { Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis) } }
            content()
        }
    }
    if (edgeButton != null) ScreenScaffold(scrollState = state, edgeButton = { edgeButton() }) { list(it) }
    else ScreenScaffold(scrollState = state) { list(it) }
}

@Composable
fun Item(label: String, icon: ImageVector? = null, secondary: String? = null, tonal: Boolean = true, enabled: Boolean = true,
        danger: Boolean = false, onClick: () -> Unit) {
    val colors = when {
        danger -> ButtonDefaults.filledTonalButtonColors(contentColor = Color(0xFFFF6B6B), iconColor = Color(0xFFFF6B6B))
        tonal -> ButtonDefaults.filledTonalButtonColors()
        else -> ButtonDefaults.buttonColors()
    }
    Button(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        enabled = enabled,
        colors = colors,
        icon = icon?.let { { Icon(it, contentDescription = null) } },
        secondaryLabel = secondary?.let { { Text(it, maxLines = 2, overflow = TextOverflow.Ellipsis) } },
        label = { Text(label, maxLines = 3, overflow = TextOverflow.Ellipsis) },
    )
}

@Composable
fun Caption(text: String, color: Color = MaterialTheme.colorScheme.onSurfaceVariant) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = color, textAlign = TextAlign.Center,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp))
}

// ---------- pairing ----------

@Composable
fun PairScreen() {
    var code by rememberSaveable { mutableStateOf(MainActivity.launchCode?.also { MainActivity.launchCode = null } ?: Pairer.newCode()) }
    var failure by rememberSaveable { mutableStateOf<String?>(null) }
    val expired = stringResource(R.string.code_expired)
    val busy = stringResource(R.string.relay_busy)
    val offline = stringResource(R.string.relay_unreachable)
    // Offers the pairing as soon as the code is on screen, then waits up to 10 minutes for the Mac.
    LaunchedEffect(code) {
        if (failure != null) return@LaunchedEffect
        try {
            Store.updatePairing(Pairer.pair(code, waitFor = 600.seconds))
        } catch (e: PairException) {
            failure = when (e.reason) {
                PairException.Reason.NoAnswer -> expired
                PairException.Reason.Relay -> busy
                PairException.Reason.BadCode -> offline
            }
        }
    }
    var nearby by rememberSaveable { mutableStateOf(false) }
    if (nearby) { NearbyScreen { nearby = false }; return }
    ListScreen(stringResource(R.string.pair)) {
        item { Caption(stringResource(R.string.pair_instructions)) }
        item {
            Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                val dim = if (failure == null) 1f else 0.4f
                CodeHalf(code.take(4), dim)
                Text("–", color = Color.Gray, modifier = Modifier.padding(horizontal = 6.dp))
                CodeHalf(code.takeLast(4), dim)
            }
        }
        val f = failure
        if (f != null) {
            item { Caption(f, Color(0xFFFF6B6B)) }
            item { Item(stringResource(R.string.new_code), tonal = false) { code = Pairer.newCode(); failure = null } }
        } else {
            item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(R.string.waiting_for_mac), style = MaterialTheme.typography.bodySmall)
                }
            }
        }
        // Experimental, debug builds only (it needs plain http to the Mac): no code to type.
        if (BuildConfig.DEBUG) item { Item("Find my Mac", Icons.Default.Computer, secondary = "Same Wi-Fi: handoff pair --nearby") { nearby = true } }
    }
}

/** Experimental: the Macs running `handoff pair --nearby` on this network; pick one, then compare the number. */
@Composable
fun NearbyScreen(back: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val macs by remember { Nearby.macs(context) }.collectAsState(initial = null)
    var session by remember { mutableStateOf<Nearby.Session?>(null) }
    var status by remember { mutableStateOf<String?>(null) }
    val s = session
    if (s != null) {
        ListScreen("Pair with ${s.mac.name}") {
            item { Caption("Check that your Mac shows the same number, then type y there.") }
            item {
                Text("${s.sas.take(3)} ${s.sas.takeLast(3)}", fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, fontSize = 30.sp,
                    textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.primary, modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp))
            }
            item {
                if (status == null) Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(18.dp)); Spacer(Modifier.width(8.dp))
                    Text("Waiting for your Mac…", style = MaterialTheme.typography.bodySmall)
                } else Caption(status!!, Color(0xFFFF6B6B))
            }
            if (status != null) item { Item("Back", tonal = false) { session = null; status = null } }
        }
        LaunchedEffect(s) {
            val p = Nearby.offer(s)
            if (p != null) { Haptic.success(context); Store.updatePairing(p) } else status = "Not paired. The Mac said no, or didn't answer."
        }
        return
    }
    ListScreen("Find my Mac") {
        val list = macs
        when {
            list == null || list.isEmpty() -> {
                item { Row(verticalAlignment = Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(18.dp)); Spacer(Modifier.width(8.dp)); Text("Looking…", style = MaterialTheme.typography.bodySmall) } }
                item { Caption("On your Mac, on the same Wi-Fi, run: handoff pair --nearby") }
            }
            else -> items(list) { mac ->
                Item(mac.name, Icons.Default.Computer, secondary = status) {
                    scope.launch { status = null; session = Nearby.hello(mac) ?: run { status = "Couldn't reach it"; null } }
                }
            }
        }
        item { Item("Use a code instead", Icons.Default.Close, onClick = back) }
    }
}

// ---------- navigation ----------

@Composable
fun Navigation(jot: Boolean, jotHandled: () -> Unit) {
    val nav = rememberSwipeDismissableNavController()
    SwipeDismissableNavHost(navController = nav, startDestination = "ideas") {
        composable("ideas") { IdeasScreen(nav, jot, jotHandled) }
        composable("approval/{id}", listOf(navArgument("id") { type = NavType.StringType })) { e ->
            ApprovalDetails(e.arguments?.getString("id") ?: "")
        }
        composable("to") { ChatPicker(Store.target) { Store.updateTarget(it); nav.popBackStack() } }
        composable("quick") { QuickReplyScreen(nav) { nav.popBackStack() } }
        composable("quick/edit") { EditQuickRepliesScreen() }
        composable("shot/{id}", listOf(navArgument("id") { type = NavType.StringType })) { e -> ShotScreen(nav, e.arguments?.getString("id") ?: "") }
        composable("full/{id}", listOf(navArgument("id") { type = NavType.StringType })) { e -> FullScreenShot(e.arguments?.getString("id") ?: "") }
        composable("record") { RecordScreen { nav.popBackStack() } }
        composable("gallery?chat={chat}", listOf(navArgument("chat") { type = NavType.StringType; nullable = true; defaultValue = null })) { e ->
            GalleryScreen(nav, e.arguments?.getString("chat"))
        }
        composable("projects") { ProjectsScreen() }
        composable("recurring") { RecurringScreen(nav) }
        composable("recurring/new") { NewRecurringScreen(nav) }
        composable("settings") { SettingsScreen(nav) }
        composable("settings/color") { ColorScreen { nav.popBackStack() } }
        composable("folder?path={path}", listOf(navArgument("path") { type = NavType.StringType; defaultValue = "" })) { e ->
            FolderScreen(nav, e.arguments?.getString("path") ?: "")
        }
        composable("name?path={path}&new={new}", listOf(
            navArgument("path") { type = NavType.StringType; defaultValue = "" },
            navArgument("new") { type = NavType.StringType; nullable = true; defaultValue = null },
        )) { e -> NameChatScreen(nav, e.arguments?.getString("path") ?: "", e.arguments?.getString("new")) }
    }
}

private fun NavHostController.toFolder(path: String) = navigate("folder?path=${Uri.encode(path)}")

// ---------- the main screen ----------

@Composable
fun IdeasScreen(nav: NavHostController, jot: Boolean, jotHandled: () -> Unit) {
    val scope = rememberCoroutineScope()
    val accent = MaterialTheme.colorScheme.primary
    val input = rememberTextInput(stringResource(R.string.jot_an_idea)) { Store.addLine(it) }
    val addLine = rememberTextInput(stringResource(R.string.add_a_line)) { Store.addLine(it) }
    var opened by remember { mutableStateOf<String?>(null) }
    val openedText = stringResource(R.string.opened_on_mac)
    val failedText = stringResource(R.string.couldnt_reach_mac)
    val context = LocalContext.current
    // A photo for Claude, from whatever app on the watch can pick one.
    val canPickPhoto = remember {
        Intent(Intent.ACTION_GET_CONTENT).setType("image/*").resolveActivity(context.packageManager) != null
    }
    var photoNote by remember { mutableStateOf<String?>(null) }
    val tooBigText = stringResource(R.string.too_big_to_send)
    val pickPhoto = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) scope.launch {
            val jpeg = Store.photoJPEG(uri)
            photoNote = if (jpeg != null && Store.attach(jpeg, "jpg")) null else tooBigText
        }
    }
    var deleting by remember { mutableStateOf<Note?>(null) }

    // Watch for chats, suggestions and prompts while the list is on screen.
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(Unit) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) { Store.refresh(); delay(20.seconds) }
        }
    }
    LaunchedEffect(jot) { if (jot) { jotHandled(); input() } }

    ListScreen(
        stringResource(R.string.ideas),
        edgeButton = if (Store.draft.isNotEmpty() || Store.attachment != null) {
            {
                EdgeButton(onClick = Store::send, buttonSize = EdgeButtonSize.Medium) {
                    Icon(Icons.AutoMirrored.Filled.Send, contentDescription = stringResource(R.string.send_to_claude))
                }
            }
        } else null,
    ) {
        // Your chats at a glance (open, and how many are working); tap for Projects.
        if (Store.chats.isNotEmpty()) item {
            ChatsLine(Store.chats.size, Store.status.values.count { it.working != null }) { nav.navigate("projects") }
        }

        Store.approvals.forEach { approvalItems(it, nav) }

        Store.shots.firstOrNull()?.let { shot ->
            item { ListHeader { Text(shot.chat?.let { stringResource(R.string.screenshot_from, it) } ?: stringResource(R.string.screenshot)) } }
            item(key = "shot" + shot.id) {
                PictureView(shot.id, Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable { nav.navigate("shot/${Uri.encode(shot.id)}") })
            }
            Store.summary(shot)?.let { item(key = "summary" + shot.id) { Text(it, style = MaterialTheme.typography.bodySmall, color = Color.Gray) } }
            if (Store.shots.size > 1) item { Item(stringResource(R.string.all_screenshots, Store.shots.size), Icons.Default.Collections) { nav.navigate("gallery") } }
        }

        Store.recap?.let { r ->
            item { ListHeader { Text(stringResource(R.string.today)) } }
            items(r.lines) { line ->
                Item(stringResource(R.string.recap_line, line.chat, line.count), secondary = line.done.joinToString("\n")) {
                    nav.navigate("gallery?chat=${Uri.encode(line.chat)}")
                }
            }
            item { Item(stringResource(R.string.dismiss), Icons.Default.Close) { Store.updateRecap(null) } }
        }

        Store.suggestion?.let { s ->
            item { ListHeader { Text(s.chat?.let { stringResource(R.string.suggestion_from, it) } ?: stringResource(R.string.suggestion)) } }
            item {
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(MaterialTheme.colorScheme.surfaceContainer).padding(10.dp),
                    verticalAlignment = Alignment.Top) {
                    Icon(Icons.Default.AutoAwesome, null, tint = accent, modifier = Modifier.size(14.dp).padding(top = 2.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(s.text, style = MaterialTheme.typography.bodyMedium)
                }
            }
            item { Item(stringResource(R.string.accept_suggestion), Icons.Default.KeyboardReturn, tonal = false, onClick = Store::acceptSuggestion) }
            item { Item(stringResource(R.string.dismiss), Icons.Default.Close, onClick = Store::dismissSuggestion) }
        }

        // Which Claude Code chat to talk to, once any are open.
        if (Store.chatChoices.isNotEmpty()) {
            item {
                Item(stringResource(R.string.to), secondary = Store.target?.let { chatLabel(it) } ?: stringResource(R.string.any_chat)) { nav.navigate("to") }
            }
        }
        // A chat `handoff host` runs can be opened on the Mac, as a normal Claude Code window.
        Store.target?.takeIf { it in Store.hostedChats }?.let { chat ->
            item {
                Item(opened ?: stringResource(R.string.open_on_computer), Icons.Default.Computer, enabled = opened == null) {
                    scope.launch {
                        opened = if (Store.openOnComputer(chat)) openedText else failedText
                        delay(4.seconds)
                        opened = null
                    }
                }
            }
        }

        itemsIndexed(Store.draft) { i, line ->
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).clip(RoundedCornerShape(12.dp))
                .background(MaterialTheme.colorScheme.surfaceContainer).clickable { Store.removeLine(i) }.padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.width(3.dp).fillMaxHeight().clip(RoundedCornerShape(2.dp)).background(accent))
                Spacer(Modifier.width(8.dp))
                Text(line, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                Icon(Icons.Default.Close, contentDescription = null, tint = Color.Gray, modifier = Modifier.size(14.dp))
            }
        }
        Store.attachment?.let { a ->
            // Tap to take it off the note.
            item { Item(stringResource(a.nameRes), a.icon,
                secondary = stringResource(R.string.tap_to_remove), onClick = Store::removeAttachment) }
        }
        item {
            if (Store.draft.isEmpty()) Item(stringResource(R.string.jot_an_idea), Icons.Default.Mic, tonal = false, onClick = input)
            else Item(stringResource(R.string.add_a_line), Icons.Default.Add, onClick = addLine)
        }
        // A photo or a sound for Claude, sent with the note (or on its own), once the Mac takes them.
        if (Store.macTakesFiles) {
            if (canPickPhoto) item { Item(stringResource(R.string.photo), Icons.Default.AddPhotoAlternate) { photoNote = null; pickPhoto.launch("image/*") } }
            item { Item(stringResource(R.string.record_sound), Icons.Default.GraphicEq) { nav.navigate("record") } }
            photoNote?.let { item { Caption(it) } }
        }

        // The usual follow-ups, two taps away; only while nothing is being written.
        if (Store.draft.isEmpty()) item { Item(stringResource(R.string.quick_reply), Icons.Default.Bolt) { nav.navigate("quick") } }

        if (Store.projects.isNotEmpty()) item { Item(stringResource(R.string.new_chat), Icons.Default.AddComment) { nav.toFolder("") } }

        if (Store.notes.isNotEmpty()) {
            item { ListHeader { Text(stringResource(R.string.handed_off)) } }
            items(Store.notes, key = { "n" + it.id }) { note ->
                // A note still waiting to send can be deleted: tap it.
                Row(Modifier.fillMaxWidth().clickable(enabled = !note.sent) { deleting = note }.padding(horizontal = 12.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.Top) {
                    Column(Modifier.weight(1f)) {
                        val file = note.file
                        val label = if (file != null && note.text.isEmpty()) stringResource(file.nameRes) else note.text
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            if (file != null) Icon(file.icon, null, Modifier.size(12.dp).padding(end = 2.dp))
                            Text(label, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                        Row {
                            note.to?.let { Text(stringResource(R.string.to_chat, it) + "  ", style = MaterialTheme.typography.bodySmall, color = accent, maxLines = 1) }
                            Text(android.text.format.DateUtils.getRelativeTimeSpanString(note.ts, System.currentTimeMillis(),
                                android.text.format.DateUtils.MINUTE_IN_MILLIS, android.text.format.DateUtils.FORMAT_ABBREV_RELATIVE).toString(),
                                style = MaterialTheme.typography.bodySmall, color = Color.Gray, maxLines = 1)
                        }
                        note.answer?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Color.Gray) }
                    }
                    Icon(if (note.sent) Icons.Default.CheckCircle else Icons.Default.Schedule,
                        contentDescription = stringResource(if (note.sent) R.string.delivered else R.string.waiting_to_send),
                        tint = if (note.sent) accent else Color.Gray, modifier = Modifier.size(14.dp))
                }
            }
        }

        item {
            val n = Store.schedules.size
            Item(if (n == 0) stringResource(R.string.recurring) else stringResource(R.string.recurring_count, n), Icons.Default.Repeat) { nav.navigate("recurring") }
        }
        item { Item(stringResource(R.string.settings), Icons.Default.Settings) { nav.navigate("settings") } }
    }
    val d = deleting
    AlertDialog(visible = d != null, onDismissRequest = { deleting = null },
        title = { Text(stringResource(R.string.delete_unsent_q)) },
        confirmButton = { AlertDialogDefaults.ConfirmButton(onClick = { d?.let { Store.deleteUnsent(it.id) }; deleting = null }) },
        dismissButton = { AlertDialogDefaults.DismissButton(onClick = { deleting = null }) },
    )
}

/** One half of the pairing code, in a box. */
@Composable
private fun CodeHalf(text: String, alpha: Float) {
    Text(text, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, fontSize = 22.sp, maxLines = 1,
        color = Color.White.copy(alpha = alpha),
        modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(Color.White.copy(alpha = 0.14f * alpha)).padding(horizontal = 8.dp, vertical = 4.dp))
}

/** The top of Ideas: how many chats are open, and how many are working. Icons and numbers, no words. */
@Composable
private fun ChatsLine(open: Int, working: Int, onClick: () -> Unit) {
    val accent = MaterialTheme.colorScheme.primary
    val desc = stringResource(R.string.projects)
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(50)).clickable(onClickLabel = desc, onClick = onClick).padding(horizontal = 12.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(7.dp).clip(CircleShape).background(if (working > 0) accent else Color(0xFF34C759)))
        Spacer(Modifier.width(8.dp))
        Icon(Icons.Default.Forum, null, tint = Color.Gray, modifier = Modifier.size(14.dp))
        Text(" $open", style = MaterialTheme.typography.bodySmall, color = Color.Gray)
        if (working > 0) {
            Spacer(Modifier.width(8.dp))
            Icon(Icons.Default.Build, null, tint = accent, modifier = Modifier.size(12.dp))
            Text(" $working", style = MaterialTheme.typography.bodySmall, color = accent)
        }
    }
}

@Composable
private fun chatLabel(name: String) = when {
    name in Store.chats -> name
    name in Store.starting -> "$name (${stringResource(R.string.starting)})"
    else -> "$name (offline)"
}

/** A permission prompt: what Claude wants to do, and Allow / Deny. Tap the text to read all of it. */
private fun ScalingLazyListScope.approvalItems(a: Approval, nav: NavHostController) {
    item(key = "h" + a.id) { ListHeader { Text(a.chat?.let { stringResource(R.string.claude_asks_from, it) } ?: stringResource(R.string.claude_asks)) } }
    a.options?.let { options ->
        item(key = "q" + a.id) { Caption(a.what, Color.White) }
        item(key = "o" + a.id) { QuestionButtons(a, options) }
        return
    }
    item(key = "d" + a.id) {
        Item(a.what.ifEmpty { stringResource(R.string.use_tool, a.tool) }, secondary = a.input) { nav.navigate("approval/${Uri.encode(a.id)}") }
    }
    item(key = "b" + a.id) { ApprovalButtons(a) }
}

@Composable
private fun ApprovalButtons(a: Approval) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    fun answer(allow: Boolean) {
        busy = true; failed = false
        scope.launch { failed = !Store.answer(a, allow); busy = false }
    }
    Column {
        Row(Modifier.fillMaxWidth()) {
            Button(onClick = { answer(true) }, enabled = !busy, modifier = Modifier.weight(1f),
                icon = { Icon(Icons.Default.Check, contentDescription = null) }, label = { Text(stringResource(R.string.allow), maxLines = 1) })
            Spacer(Modifier.width(4.dp))
            FilledTonalButton(onClick = { answer(false) }, enabled = !busy, modifier = Modifier.weight(1f),
                colors = ButtonDefaults.filledTonalButtonColors(contentColor = Color(0xFFFF6B6B), iconColor = Color(0xFFFF6B6B)),
                icon = { Icon(Icons.Default.Close, contentDescription = null) }, label = { Text(stringResource(R.string.deny), maxLines = 1) })
        }
        if (failed) Caption(stringResource(R.string.couldnt_reach_mac_retry), Color(0xFFFF6B6B))
    }
}

/** A question Claude asked: one button per answer. */
@Composable
private fun QuestionButtons(a: Approval, options: List<String>) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    Column {
        options.forEach { option ->
            Item(option, tonal = false, enabled = !busy) {
                busy = true; failed = false
                scope.launch { failed = !Store.choose(a, option); busy = false }
            }
            Spacer(Modifier.size(4.dp))
        }
        if (failed) Caption(stringResource(R.string.couldnt_reach_mac_retry), Color(0xFFFF6B6B))
    }
}

@Composable
fun ApprovalDetails(id: String) {
    val a = Store.approvals.firstOrNull { it.id == id }
    ListScreen(stringResource(R.string.details)) {
        if (a == null) return@ListScreen
        item { Text(a.tool, style = MaterialTheme.typography.titleMedium, modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center) }
        if (a.what.isNotEmpty()) item { Caption(a.what, Color.White) }
        item { Text(a.input, fontFamily = FontFamily.Monospace, fontSize = 11.sp, color = Color.LightGray, modifier = Modifier.padding(horizontal = 8.dp)) }
        item { ApprovalButtons(a) }
    }
}

@Composable
fun ChatPicker(selected: String?, pick: (String?) -> Unit) {
    ListScreen(stringResource(R.string.to)) {
        item { Item(stringResource(R.string.any_chat), if (selected == null) Icons.Default.Check else null, tonal = selected != null) { pick(null) } }
        items(Store.chatChoices) { name ->
            Item(chatLabel(name), if (selected == name) Icons.Default.Check else null, tonal = selected != name) { pick(name) }
        }
    }
}

// ---------- other screens ----------

/** Ready-made notes ("Commit it", "Run the tests"…): one tap sends it and goes back. Edit buttons changes them. */
@Composable
fun QuickReplyScreen(nav: NavHostController, done: () -> Unit) {
    ListScreen(Store.target ?: stringResource(R.string.quick_reply)) {
        items(Store.quickReplies) { text -> Item(text) { Store.sendQuick(text); done() } }
        item { Item(stringResource(R.string.edit_buttons), Icons.Default.Edit) { nav.navigate("quick/edit") } }
    }
}

/** Add your own quick buttons; tap one to delete it. */
@Composable
fun EditQuickRepliesScreen() {
    var deleting by remember { mutableStateOf<String?>(null) }
    val add = rememberTextInput(stringResource(R.string.add_a_button)) { t ->
        val text = t.trim()
        if (text.isNotEmpty() && text !in Store.quickReplies) Store.updateQuickReplies(Store.quickReplies + text)
    }
    ListScreen(stringResource(R.string.edit_buttons)) {
        item { Item(stringResource(R.string.add_a_button), Icons.Default.Add, tonal = false, onClick = add) }
        items(Store.quickReplies) { text -> Item(text, Icons.Default.Delete) { deleting = text } }
        if (Store.quickReplies != Store.defaultQuickReplies()) {
            item { Item(stringResource(R.string.reset_buttons)) { Store.updateQuickReplies(Store.defaultQuickReplies()) } }
        }
    }
    val d = deleting
    AlertDialog(
        visible = d != null,
        onDismissRequest = { deleting = null },
        title = { Text(stringResource(R.string.delete)) },
        text = { Text(d ?: "", maxLines = 3) },
        confirmButton = { AlertDialogDefaults.ConfirmButton(onClick = { d?.let { Store.updateQuickReplies(Store.quickReplies - it) }; deleting = null }) },
        dismissButton = { AlertDialogDefaults.DismissButton(onClick = { deleting = null }) },
    )
}

/** Every screenshot kept on the watch (or one chat's), newest first. */
@Composable
fun GalleryScreen(nav: NavHostController, chat: String?) {
    val shots = Store.shots.filter { chat == null || it.chat == chat }
    ListScreen(chat ?: stringResource(R.string.screenshots)) {
        if (shots.isEmpty()) item { Caption(stringResource(R.string.no_screenshots)) }
        items(shots, key = { it.id }) { shot ->
            Column(Modifier.fillMaxWidth().clickable { nav.navigate("shot/${Uri.encode(shot.id)}") }) {
                PictureView(shot.id, Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)))
                Caption(listOfNotNull(if (shot.saved) "★" else null, shot.chat,
                    java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT).format(java.util.Date(shot.at))).joinToString(" · "))
            }
        }
        if (shots.isNotEmpty()) item { Caption(stringResource(R.string.screenshots_footer, Store.KEEP_SHOTS)) }
    }
}

/** Where Save to Photos is, with what its button says. */
private enum class PhotoSend(val label: Int) {
    Idle(R.string.save_to_photos), Sending(R.string.sending), Sent(R.string.sent_to_photos), Failed(R.string.couldnt_reach_mac)
}

private val Attachment.icon get() = if (isPhoto) Icons.Default.Image else Icons.Default.GraphicEq

/** One screenshot: tap it to see it full screen. Save keeps it; Ship it asks its chat to commit, push and deploy. */
@Composable
fun ShotScreen(nav: NavHostController, id: String) {
    val shot = Store.shots.firstOrNull { it.id == id } ?: return
    var shipped by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    var toPhotos by remember { mutableStateOf(PhotoSend.Idle) }
    val tooBig = remember(id) { Store.shotFile(id).length() > Store.sendLimit }
    ListScreen(shot.chat ?: stringResource(R.string.screenshot)) {
        item { PictureView(shot.id, Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable { nav.navigate("full/${Uri.encode(id)}") }) }
        Store.summary(shot)?.let { item { Text(it, style = MaterialTheme.typography.bodySmall, color = Color.Gray) } }
        item {
            Item(stringResource(if (shot.saved) R.string.saved else R.string.save),
                if (shot.saved) Icons.Default.Bookmark else Icons.Default.BookmarkBorder, tonal = false) { Store.toggleSave(id) }
        }
        // Your Mac's Photos imports it, and from there it's in your photo library everywhere it syncs.
        if (Store.macTakesFiles) item {
            Item(stringResource(if (tooBig) R.string.too_big_for_photos else toPhotos.label),
                if (toPhotos == PhotoSend.Sent) Icons.Default.Check else Icons.Default.AddPhotoAlternate,
                enabled = !tooBig && toPhotos != PhotoSend.Sending && toPhotos != PhotoSend.Sent) {
                toPhotos = PhotoSend.Sending
                scope.launch { toPhotos = if (Store.saveToPhotos(id)) PhotoSend.Sent else PhotoSend.Failed }
            }
        }
        shot.chat?.let { chat ->
            item {
                Item(if (shipped) stringResource(R.string.sent_to, chat) else stringResource(R.string.ship_it), Icons.Default.LocalShipping,
                    enabled = !shipped) { Store.shipIt(chat); shipped = true }
            }
        }
        item { Item(stringResource(R.string.delete), Icons.Default.Delete, danger = true) { Store.deleteShot(id); nav.popBackStack() } }
        if (toPhotos == PhotoSend.Sent) item { Caption(stringResource(R.string.photos_hint)) }
        else if (!shot.saved) item { Caption(stringResource(R.string.save_hint)) }
    }
}

/** A screenshot filling the screen. A clip plays with its sound: tap to stop it, and again to play it on. */
@Composable
fun FullScreenShot(id: String) {
    var paused by remember { mutableStateOf(false) }
    var video by remember { mutableStateOf(false) }
    Box(Modifier.fillMaxSize().background(Color.Black).clickable(enabled = video) { paused = !paused }, contentAlignment = Alignment.Center) {
        PictureView(id, Modifier.fillMaxSize(), sound = true, paused = paused) { video = it }
        if (paused) Icon(Icons.Default.PlayArrow, contentDescription = stringResource(R.string.paused),
            modifier = Modifier.size(48.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.5f)).padding(8.dp))
    }
}

/** Records a sound for Claude (up to 2 minutes), which goes with the next note. */
@Composable
fun RecordScreen(done: () -> Unit) {
    val context = LocalContext.current
    var recorder by remember { mutableStateOf<android.media.MediaRecorder?>(null) }
    var started by remember { mutableStateOf<Long?>(null) }
    var denied by remember { mutableStateOf(false) }
    var starting by remember { mutableStateOf(false) } // a second tap mustn't start another recording
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    val file = remember { java.io.File(context.cacheDir, "recording.m4a") }
    val limitMs = 120_000L // keeps it small enough for the relay

    fun stop(keep: Boolean) {
        val r = recorder ?: return
        runCatching { r.stop() }
        r.release()
        recorder = null
        started = null
        if (keep) Store.attach(moving = file, kind = "m4a")
        file.delete() // if it wasn't moved
        if (keep) done()
    }
    fun start() {
        if (recorder != null) return
        val r = android.media.MediaRecorder(context).apply {
            setAudioSource(android.media.MediaRecorder.AudioSource.MIC)
            setOutputFormat(android.media.MediaRecorder.OutputFormat.MPEG_4)
            setAudioEncoder(android.media.MediaRecorder.AudioEncoder.AAC)
            setAudioChannels(1)
            setAudioSamplingRate(22_050)
            setAudioEncodingBitRate(32_000)
            setMaxDuration(limitMs.toInt())
            setOutputFile(file.path)
        }
        if (runCatching { r.prepare(); r.start() }.isFailure) { r.release(); return }
        r.setOnInfoListener { _, what, _ -> if (what == android.media.MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) stop(true) }
        recorder = r
        started = System.currentTimeMillis()
        Haptic.success(context)
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        starting = false
        if (ok) start() else denied = true
    }
    LaunchedEffect(started) { while (started != null) { now = System.currentTimeMillis(); delay(1.seconds) } }
    androidx.compose.runtime.DisposableEffect(Unit) { onDispose { stop(false) } }

    ListScreen(stringResource(R.string.record_sound)) {
        val s = started
        when {
            denied -> item { Caption(stringResource(R.string.microphone_off)) }
            s != null -> {
                item {
                    val secs = ((now - s) / 1000).coerceIn(0, limitMs / 1000)
                    Text("%d:%02d".format(secs / 60, secs % 60), style = MaterialTheme.typography.displaySmall,
                        textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
                }
                item { Item(stringResource(R.string.stop_recording), Icons.Default.Stop, tonal = false) { stop(true) } }
            }
            else -> {
                item {
                    Item(stringResource(R.string.start_recording), Icons.Default.Mic, tonal = false, enabled = !starting) {
                        starting = true
                        permission.launch(android.Manifest.permission.RECORD_AUDIO)
                    }
                }
                item { Caption(stringResource(R.string.record_hint)) }
            }
        }
    }
}

/** Each open chat: what it's working on, and its folder's git status. */
@Composable
fun ProjectsScreen() {
    LaunchedEffect(Unit) { while (true) { Store.checkChats(); delay(10.seconds) } }
    val accent = MaterialTheme.colorScheme.primary
    val scope = rememberCoroutineScope()
    var stopping by remember { mutableStateOf<String?>(null) }
    // Stopped or shipped from here, until the chat's status changes.
    var sent by remember(Store.status) { mutableStateOf(setOf<String>()) }
    ListScreen(stringResource(R.string.projects)) {
        if (Store.chats.isEmpty()) item { Caption(stringResource(R.string.no_chats)) }
        items(Store.chats) { name ->
            val s = Store.status[name] ?: ChatStatus()
            Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(7.dp).clip(CircleShape).background(if (s.working != null) accent else Color(0xFF34C759)))
                    Spacer(Modifier.width(6.dp))
                    Text(name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                if (s.working != null) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.Build, null, tint = accent, modifier = Modifier.size(12.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(s.working, style = MaterialTheme.typography.bodySmall, color = accent, maxLines = 2)
                    }
                } else Text(stringResource(R.string.idle), style = MaterialTheme.typography.bodySmall, color = Color.Gray)
                s.branch?.let { b ->
                    Text(listOfNotNull(b, if (s.changes > 0) "${s.changes} changed" else "clean", if (s.ahead > 0) "${s.ahead} to push" else null)
                        .joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = Color.Gray)
                }
                if (s.working != null) {
                    Item(stringResource(R.string.stop), Icons.Default.Stop, danger = true, enabled = name !in sent) { stopping = name }
                } else if (s.changes > 0 || s.ahead > 0) {
                    Item(stringResource(if (name in sent) R.string.sent else R.string.ship_it), Icons.Default.LocalShipping, tonal = false,
                        enabled = name !in sent) { Store.shipIt(name); sent = sent + name }
                }
            }
        }
    }
    val st = stopping
    AlertDialog(
        visible = st != null,
        onDismissRequest = { stopping = null },
        title = { Text(stringResource(R.string.stop_q, st ?: "")) },
        text = { Text(stringResource(R.string.stop_message)) },
        confirmButton = { AlertDialogDefaults.ConfirmButton(onClick = {
            stopping = null
            st?.let { name -> scope.launch { if (Store.stop(name)) sent = sent + name } }
        }) },
        dismissButton = { AlertDialogDefaults.DismissButton(onClick = { stopping = null }) },
    )
}

/** Notes Claude gets on a schedule: run the tests every morning, check something every hour. Tap one to delete it. */
@Composable
fun RecurringScreen(nav: NavHostController) {
    var deleting by remember { mutableStateOf<Recurring?>(null) }
    ListScreen(stringResource(R.string.recurring)) {
        item { Item(stringResource(R.string.new_), Icons.Default.Add, tonal = false) { nav.navigate("recurring/new") } }
        items(Store.schedules, key = { it.id }) { r ->
            Item(r.text, secondary = whenText(r) + (r.to?.let { "\n→ $it" } ?: "")) { deleting = r }
        }
        if (Store.schedules.isNotEmpty()) item { Caption(stringResource(R.string.recurring_footer)) }
    }
    val d = deleting
    AlertDialog(
        visible = d != null,
        onDismissRequest = { deleting = null },
        title = { Text(stringResource(R.string.delete)) },
        text = { Text(d?.text ?: "", maxLines = 3) },
        confirmButton = { AlertDialogDefaults.ConfirmButton(onClick = { d?.let { Store.removeSchedule(it.id) }; deleting = null }) },
        dismissButton = { AlertDialogDefaults.DismissButton(onClick = { deleting = null }) },
    )
}

@Composable
fun whenText(r: Recurring): String {
    val time = java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT).format(
        java.util.Calendar.getInstance().apply { set(java.util.Calendar.HOUR_OF_DAY, r.hour); set(java.util.Calendar.MINUTE, r.minute) }.time)
    return when (r.every) {
        Recurring.Every.Hour -> stringResource(R.string.every_hour_at, "%02d".format(r.minute))
        Recurring.Every.Day -> stringResource(R.string.every_day_at, time)
        Recurring.Every.Weekday -> stringResource(R.string.weekdays_at, time)
    }
}

@Composable
fun NewRecurringScreen(nav: NavHostController) {
    var text by rememberSaveable { mutableStateOf("") }
    var every by rememberSaveable { mutableStateOf(Recurring.Every.Day) }
    var time by rememberSaveable { mutableStateOf(LocalTime.of(9, 0)) }
    var to by rememberSaveable { mutableStateOf(Store.target) }
    var picking by rememberSaveable { mutableStateOf<String?>(null) } // "every", "time" or "to"
    val input = rememberTextInput(stringResource(R.string.what_should_claude_do)) { text = it.trim() }
    val everyLabels = mapOf(Recurring.Every.Hour to R.string.every_hour, Recurring.Every.Day to R.string.every_day, Recurring.Every.Weekday to R.string.weekdays)

    when (picking) {
        "time" -> { TimePicker(initialTime = time, onTimePicked = { time = it; picking = null }); return }
        "to" -> { ChatPicker(to) { to = it; picking = null }; return }
        "every" -> {
            ListScreen(stringResource(R.string.repeat)) {
                items(Recurring.Every.entries) { e ->
                    Item(stringResource(everyLabels.getValue(e)), if (e == every) Icons.Default.Check else null, tonal = e != every) { every = e; picking = null }
                }
            }
            return
        }
    }
    ListScreen(stringResource(R.string.new_), edgeButton = if (text.isNotBlank()) {
        {
            EdgeButton(onClick = {
                Store.addSchedule(Recurring(text = text, every = every, hour = time.hour, minute = time.minute, to = to))
                nav.popBackStack()
            }, buttonSize = EdgeButtonSize.Medium) { Icon(Icons.Default.Check, contentDescription = stringResource(R.string.save)) }
        }
    } else null) {
        item { Item(text.ifEmpty { stringResource(R.string.what_should_claude_do) }, Icons.Default.Edit, tonal = text.isNotEmpty(), onClick = input) }
        item { Item(stringResource(R.string.repeat), secondary = stringResource(everyLabels.getValue(every))) { picking = "every" } }
        item {
            Item(stringResource(if (every == Recurring.Every.Hour) R.string.minute_past else R.string.time),
                secondary = if (every == Recurring.Every.Hour) ":%02d".format(time.minute) else time.toString()) { picking = "time" }
        }
        if (Store.chatChoices.isNotEmpty()) item { Item(stringResource(R.string.to), secondary = to ?: stringResource(R.string.any_chat)) { picking = "to" } }
    }
}

@Composable
fun SettingsScreen(nav: NavHostController) {
    var confirmUnpair by remember { mutableStateOf(false) }
    var confirmClear by remember { mutableStateOf(false) }
    ListScreen(stringResource(R.string.settings)) {
        item { Item(stringResource(R.string.color), Icons.Default.Circle, secondary = stringResource(Store.theme.label)) { nav.navigate("settings/color") } }
        item {
            SwitchButton(checked = Store.themedBackground, onCheckedChange = Store::updateThemedBackground, modifier = Modifier.fillMaxWidth(),
                label = { Text(stringResource(R.string.background)) })
        }
        item {
            SwitchButton(checked = Store.notificationsOn, onCheckedChange = Store::updateNotificationsOn, modifier = Modifier.fillMaxWidth(),
                label = { Text(stringResource(R.string.notifications)) })
        }
        item { Caption(stringResource(R.string.notifications_footer)) }
        item {
            SwitchButton(checked = Store.suggestionsOn, onCheckedChange = Store::updateSuggestionsOn, modifier = Modifier.fillMaxWidth(),
                label = { Text(stringResource(R.string.suggestions)) })
        }
        item { Caption(stringResource(R.string.suggestions_footer)) }
        item {
            SwitchButton(checked = Store.screenshotsOn, onCheckedChange = Store::updateScreenshotsOn, modifier = Modifier.fillMaxWidth(),
                label = { Text(stringResource(R.string.screenshots)) })
        }
        item { Caption(stringResource(R.string.screenshots_setting_footer)) }
        item {
            SwitchButton(checked = Store.computerUseOn, onCheckedChange = Store::updateComputerUseOn, modifier = Modifier.fillMaxWidth(),
                label = { Text(stringResource(R.string.computer_use)) })
        }
        item { Caption(stringResource(R.string.computer_use_footer)) }
        item { Item(stringResource(R.string.delete_all_history), danger = true, enabled = Store.notes.any { it.sent }) { confirmClear = true } }
        item { Item(stringResource(R.string.unpair), danger = true) { confirmUnpair = true } }
    }
    AlertDialog(
        visible = confirmClear,
        onDismissRequest = { confirmClear = false },
        title = { Text(stringResource(R.string.delete_all_history_q)) },
        text = { Text(stringResource(R.string.delete_all_history_message)) },
        confirmButton = { AlertDialogDefaults.ConfirmButton(onClick = { Store.clearHistory(); confirmClear = false }) },
        dismissButton = { AlertDialogDefaults.DismissButton(onClick = { confirmClear = false }) },
    )
    AlertDialog(
        visible = confirmUnpair,
        onDismissRequest = { confirmUnpair = false },
        title = { Text(stringResource(R.string.unpair_q)) },
        text = { Text(stringResource(R.string.unpair_message)) },
        confirmButton = { AlertDialogDefaults.ConfirmButton(onClick = { confirmUnpair = false; Store.updatePairing(null) }) },
        dismissButton = { AlertDialogDefaults.DismissButton(onClick = { confirmUnpair = false }) },
    )
}

@Composable
fun ColorScreen(done: () -> Unit) {
    ListScreen(stringResource(R.string.color)) {
        items(Theme.entries) { t ->
            Button(onClick = { Store.updateTheme(t); done() }, modifier = Modifier.fillMaxWidth(),
                colors = ButtonDefaults.filledTonalButtonColors(),
                icon = { Icon(if (t == Store.theme) Icons.Default.Check else Icons.Default.Circle, null, tint = t.color) },
                label = { Text(stringResource(t.label)) })
        }
    }
}

/** Browses the folders `handoff host` shares, to pick where a new Claude Code chat starts. */
@Composable
fun FolderScreen(nav: NavHostController, path: String) {
    var dirs by remember { mutableStateOf(if (path.isEmpty()) Store.projects else null) } // already known: show it at once, then refresh
    var unreachable by remember { mutableStateOf(false) }
    val newFolder = rememberTextInput(stringResource(R.string.new_folder)) { raw ->
        val f = raw.trim()
        if (f.isNotEmpty() && "/" !in f && !f.startsWith(".")) nav.navigate("name?path=${Uri.encode(path)}&new=${Uri.encode(f)}")
    }
    LaunchedEffect(path) {
        val fresh = Store.listFolders(path)
        if (fresh != null) dirs = fresh else if (dirs == null) unreachable = true
    }
    ListScreen(path.split("/").lastOrNull { it.isNotEmpty() } ?: Store.hostRoot ?: stringResource(R.string.new_chat)) {
        item { Item(stringResource(R.string.start_chat_here), Icons.Default.AddComment, tonal = false) { nav.navigate("name?path=${Uri.encode(path)}") } }
        item { Item(stringResource(R.string.new_folder), Icons.Default.Add, onClick = newFolder) }
        item { ListHeader { Text(stringResource(R.string.folders)) } }
        val d = dirs
        when {
            d != null -> {
                if (d.isEmpty()) item { Caption(stringResource(R.string.no_folders)) }
                items(d) { dir -> Item(dir, Icons.Default.Folder) { nav.toFolder(if (path.isEmpty()) dir else "$path/$dir") } }
            }
            unreachable -> item { Caption(stringResource(R.string.mac_didnt_answer)) }
            else -> item { CircularProgressIndicator(Modifier.size(24.dp)) }
        }
    }
}

/** Last step of New chat: name it (prefilled with the folder's name), then start it. */
@Composable
fun NameChatScreen(nav: NavHostController, path: String, newFolder: String?) {
    val scope = rememberCoroutineScope()
    var name by rememberSaveable { mutableStateOf(Store.defaultChatName(path, newFolder)) }
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val rename = rememberTextInput(stringResource(R.string.chat_name)) { name = it.trim() }
    ListScreen(stringResource(R.string.name_chat)) {
        item { Item(name, Icons.Default.Edit, secondary = stringResource(R.string.chat_name), enabled = !busy, onClick = rename) }
        item {
            Item(stringResource(if (busy) R.string.starting else R.string.start_chat), Icons.Default.AddComment, tonal = false, enabled = !busy) {
                busy = true; failed = false
                scope.launch {
                    if (Store.startChat(path, newFolder, name)) nav.popBackStack("ideas", inclusive = false) else failed = true
                    busy = false
                }
            }
        }
        if (failed) item { Caption(stringResource(R.string.couldnt_reach_mac_retry), Color(0xFFFF6B6B)) }
        if (newFolder != null) item { Caption(stringResource(R.string.makes_folder_first, newFolder)) }
    }
}
