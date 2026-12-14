# Changelog

## Hand-Off 1.5.1 (Apple Watch and Pixel Watch)

- **The summary under the screenshot too:** when Claude sends a screenshot or clip with a note, its summary shows right under the picture, so you don't have to scroll down to the note to read it.
- **Summaries in full:** the watch no longer cuts a summary off after 4 lines.

## 3.4.0 (2026-12-08), with Hand-Off 1.5

Everything in this section is on the Pixel Watch (Wear OS) too, which is now version 1.5. There, Photo only shows if the watch has an app that can pick a photo, and you delete a waiting note by tapping it.

- **What Claude did, under each note:** when Claude finishes a note, its summary shows under that note in the list (for a question, the whole answer). Older watch apps keep working as before.
- **Notifications switch:** Settings → **Notifications** decides whether the watch buzzes when Claude finishes a note or sends something (a summary, screenshot, question or recap). It starts **off**, so things show up quietly and you can stay focused.
- `handoff host 1`, `2` or `3` answers the host's question (just host, host and start a chat, host and open a chat) on the command line instead of asking.
- **Send a photo:** tap **Photo** under the note to pick one from the watch's photos. It goes with your note (or on its own), and Claude gets it as a file it can look at.
- **Record a sound:** tap **Record sound** to record up to 2 minutes and send it with your note. The Mac transcribes it as it arrives (Handoff sets up whisper-cpp and a speech model by itself, in the background, the first time you run `handoff start`, `host` or `pair` with Homebrew installed; or now with `handoff extras install whisper`), so Claude reads what you said; with no speech in it, Claude is told it's probably a sound to identify. Claude gets the audio file too.
- **Save to Photos:** on a screenshot or clip from Claude, tap **Save to Photos**. watchOS can't add to the photo library itself, so your Mac's Photos imports it, and iCloud Photos brings it to your iPhone.
- **Tap to stop a clip:** full screen, tap a clip to stop it, and tap again to play it on.
- **No more stuck notes:** a note taken by a chat that closed or crashed before finishing it went nowhere and showed as "working" forever. Now a note under 2 hours old goes to another chat (Claude is told to check whether it was already done); an older one is closed as not run, so it can't go off hours later.
- **Deleted recurring tasks stay deleted:** the watch sent its Recurring list only when you changed it, and the relay keeps it 12 hours, so a Mac with no Handoff running then kept running deleted tasks. The watch now sends it again every 10 hours.
- A note with a photo or recording that can't be downloaded right away is tried again for 3 hours instead of being lost, and one the relay won't take goes without its file (saying so) instead of holding up the notes after it. Swipe to delete a note that's waiting to send.
- Photo, Record sound and Save to Photos show only once the Mac is new enough to take them. Pictures too big for the relay say so, and photos and recordings on the Mac are cleared after 30 days.
- **Easier to tell watches apart when pairing:** `handoff pair` lists a watch by its size and two words, like "Apple Watch 46mm, Blue Otter", instead of "Apple Watch 787E". The watch's pairing screen shows the same name.
- **Screenshots and Computer use start on:** like Suggestions, they're on until you turn them off in Settings (on the Apple Watch they started off before). The Pixel Watch has both switches now too.
- `handoff pair` lists only watches whose pairing screen is open now, instead of every try from the last few minutes.
- **Clips with sound:** an MP4 Claude sends keeps its sound. It plays silently in the list, and with sound when you tap it open full screen (Apple Watch and Wear OS).
- **Clips of any size:** no more 4 MB limit with your own relay (`handoff relay setup`). Older watch apps still get clips under 4 MB; through ntfy.sh, clips stay under 1.1 MB.

### Also in 3.4.0, with Hand-Off 1.4

- **Video clips instead of GIFs:** when what Claude built moves, it sends a short MP4 (smooth, full color, 30 frames a second, a fraction of a GIF's size), which plays on the watch, silent and looping. Hand-Off 1.4 tells the Mac it can play them; to a watch on Hand-Off 1.3 or Wear OS, Claude still sends a GIF.
- Deleting a screenshot no longer freezes the app, and tapping a playing clip opens it instead of the video controls.

## 3.3.0 (2026-11-12), with Hand-Off 1.3

- **GIFs that play:** when what Claude built moves, like a game, it records a video, turns it into a full-quality GIF with ffmpeg (480 px, 12 frames a second, all 256 colors) and sends that instead of a screenshot. It plays right on the watch. GIFs can be up to 4 MB; screenshots stay under 300 KB. `handoff done --image clip.gif` works too.
- **Screenshot gallery and Save:** the watch keeps the last 5 screenshots and GIFs instead of only the newest. Tap **Save** on one to keep it however many new ones come in.
- **Claude asks you:** when Claude reaches a real choice only you can make, it can ask a multiple-choice question on the watch (the new `watch_ask` tool) and you tap the answer. If you don't answer within 5 minutes, it decides itself and says so.
- **Stop:** in **Projects**, tap **Stop** on a chat that's working to make it stop that note. A `handoff host` chat stops at once; a `handoff start` chat stops at its next step and keeps what it did.
- **Ship it:** in **Projects**, a chat with changes or unpushed commits gets a **Ship it** button: Claude commits, pushes and, if the project is deployed somewhere, deploys. It's on each screenshot too.
- **Your own quick buttons:** add your own one-tap notes under **Quick reply**, and swipe to delete them.
- **Evening recap:** at 6 PM the watch shows each chat's finished notes for the day, in your own words. Tap a chat to see its screenshots.
- **Your own relay:** `handoff relay setup` runs Handoff's own relay on your Mac and puts it on the internet with zrok (open source, free account), so there's no daily message limit and no 2 MB file limit, like ntfy.sh has. Pair again to move the watch to it. `handoff relay status` checks it; `handoff relay off` goes back to ntfy.sh.
- **Fewer relay messages:** chats now send their status when it changes and every 15 minutes, not every minute. ntfy.sh limits how many messages each home internet connection can send per day, and the old once-a-minute updates could use it all up, which stopped notes from getting through.

## 3.2.0 (2026-11-11), with Hand-Off 1.2

- **See what Claude built:** when Claude changes something you can look at, like a web page, it sends a screenshot to the watch. Tap it to see it full screen, and tap again to zoom in. `handoff done` takes `--image FILE` too.
- **Siri picks the chat:** "Tell Handoff in website" sends the note to that chat.
- **Ask Siri what's going on:** "Ask Handoff what's going on" says what each chat is working on, and Claude's suggestion.
- **Smart Stack widget:** Claude's suggestion, or what your chats are working on, one scroll from the watch face.
- Siri also answers to "Handoff" (it can't hear the hyphen in Hand-Off).
- `handoff unpair` makes the Mac forget the watch (your notes stay).
- The send button shows its paper plane again on watchOS 26 (it was the same color as the button).

## 3.1.0 (2026-11-11), with Hand-Off 1.1

- **Pairing goes the other way:** Hand-Off shows a code, and you type it on the Mac with `handoff pair CODE` (or run `handoff pair` and type it when asked). Press Return instead to pair a watch still on Hand-Off 1.0, which asks you for a code. Pairing follows the relay as a stream instead of polling it, so it's quicker and stays under ntfy.sh's rate limit.
- **Approve from your wrist:** in `handoff start` sessions, permission prompts also show up on the watch. Allow or deny there or in the terminal; whichever answers first wins.
- **Recurring tasks:** set a note to go to Claude every hour, every day or every weekday at a time you pick. The Mac runs them, including one it missed while asleep, up to 2 hours late.
- **Projects:** a screen with each open chat's branch, changed files, unpushed commits and the note it's working on.
- **Quick replies,** **color themes** (clay, yellow, blue, green, purple, pink, graphite) and a tinted background you can turn off.
- **Siri and a complication:** "Jot an idea in Hand-Off", and a watch-face button that opens it ready to dictate.
- **In 9 languages:** English, Polish, Spanish, French, German, Italian, Brazilian Portuguese, Japanese and Simplified Chinese.
- `handoff start` refuses to run next to a Handoff plugin older than 3.0, which would take notes and lose them.

## 3.0.0 (2026-11-06)

- **The `handoff` command is now installed with npm**, separately from the Claude Code plugin: `npm install -g github:maxvbuda/handoff`. The plugin is skills only, with no code, which is what the Claude plugin directory needs.
- `/handoff:setup` installs the command with npm if it's missing (Claude Code asks you first).
- **Upgrading:** run `npm install -g github:maxvbuda/handoff`. If `/handoff:setup` put a `handoff` in `~/.local/bin`, delete it (`rm ~/.local/bin/handoff`), or it will run instead and stop working.

## 2.3.0 (2026-11-05)

- The plugin no longer declares an MCP server. `handoff start` runs Handoff's server for the session it opens, the same way as before, so nothing changes in how you use it. This is what the Claude plugin directory requires of plugins from developers who aren't a verified organization.
- New `handoff inbox` and `handoff done` commands. `/handoff:inbox` uses them, so it works in any Claude Code session.
- The `handoff` command follows plugin updates by itself.

## 2.2.3 (2026-11-05)

- `handoff host` no longer starts a chat over (in a new conversation) when it restarts within a second of a request from the watch.

## 2.2.2 (2026-11-05)

- **Open on computer:** a button on the watch opens a host chat in a Terminal window on your Mac.
- The watch app is faster: it checks chats and suggestions at the same time and gives up on slow requests sooner.
- The watch app works on a watch without its iPhone, over Wi-Fi or cellular, and finishes sending a note after you lower your wrist.
- The New chat button sits below the note, so you can start writing on a small screen (SE 3, 40 mm) without scrolling.
- Privacy manifest and App Store listing prepared ([docs/app-store](docs/app-store/README.md)).
- The repo is now `maxvbuda/handoff`. Old links redirect.

## 2.2.1 (2026-11-05)

- `handoff mail` remembers which Mail account to listen to, and only listens to that one.

## 2.2.0 (2026-11-05)

- **Email Claude** through the Mac Mail app with `handoff mail`. The summary comes back as a reply in the same thread.
- The `handoff` command ships inside the plugin. Run `/handoff:setup` once to install it.

## 2.0.0 (2026-10-08)

- Renamed to **Handoff** (plugin, command and listing).
- Chats started from the watch run headless, so they don't stop at the channel warning.
- Name chats on the watch, and start new chats in any folder with `handoff host`.

## 1.1.0 (2026-10-07)

- **Suggestions:** Claude's next step shows on the watch with an Accept suggestion button.
- Settings on the watch, with a Suggestions switch and Delete All History.
- Only sessions started with `handoff start` take notes.

## 1.0.0 (2026-10-07)

- First release: the Apple Watch app and the Claude Code channel plugin, with end-to-end encrypted notes over ntfy.sh.
