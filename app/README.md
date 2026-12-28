# Wabi for KaiOS

*(formerly OxideZap; the app id is still `oxidezap.local`, so settings, drafts and permissions carry over.)*

A WhatsApp client for the rooted Nokia 8110 4G. It talks to the `oxidezapd`
daemon on the phone over `ws://127.0.0.1:9527/ws` (wire protocol 1) and its
media sideband (`http://127.0.0.1:9527/media/<key>`). Setup for the whole
phone (daemon and app) is in the top-level README.

## Install or update

```bash
./install-app.sh        # from the repository root
```

The script checks the scripts parse as ES5, allows `app://oxidezap.local` in
the daemon (restarting it once if needed), bakes in the token, registers
the app, and grants its manifest permissions in `/data/local/permissions.sqlite`.
A sideloaded app gets no permissions otherwise, so notifications, alarms,
storage and the microphone would be refused. Both files are backed up to
`phone-backup/` first. The phone UI then restarts, so the screen goes black for about 20 s.

## Design

Ink on washi paper, with moss green for what matters; the dark theme is the same
paper and ink reversed, shared with Kaizen. The layout follows
[solid-telekram](https://github.com/cyan-2048/solid-telekram); bubbles, ticks and
switches follow Signal, after
[signal4kaios](https://github.com/ambercaravalho/signal4kaios). The code and
drawings are our own. The icon is a brushed ensō that ends in a speech bubble's tail.

- **Home:** tabs (Chats, Unread, Groups, Archived; Left and Right switch), then a
  search box that heads the list and scrolls away with it, over 60 px rows with a
  40 px photo or tinted initials. Up from the first row selects the search box;
  typing on any row also starts a search. Enter there opens the first result.
  The selected row gets a soft tint and a moss edge.
- **Options on a chat:** what you can do with the chat, then Calls, Status,
  More… (message search, starred, groups, profile), Settings and Exit.
- **Conversation:**
  - A header with the photo, name and status: phone or members, online, typing or recording.
  - Round bubbles with one tight corner and no tail, on paper. The
    selected message gets a moss ring.
  - Time and ticks sit at the end of the last line, and reactions under the bubble.
- **Ticks** (`Z.tick`), as in Signal: dashed ring = sending, one ring = sent, two
  rings = delivered, two filled blue rings = read, red `!` = failed.
- **Soft keys in a conversation:**

  | When | Soft keys |
  | --- | --- |
  | In the composer | `+` · SEND (hold for dictation; a microphone when empty) · ⋮ |
  | Message selected | ↓ · INFO, VIEW, PLAY, OPEN or VOTE · ⋮ |
  | Voice message playing | Rewind · PAUSE · speed |
  | Recording | Send · PAUSE · Cancel |

- **Themes:** light and dark (Settings → Theme). Colours are variables at the top
  of `style.css`.
- **Text size:** small, normal or large. Sizes are in `rem`, so rows, bars and
  text scale together; media tiles and the insert grid keep their size.
- **Composer:** grows with the text, up to three lines. Up and Down move the
  cursor in wrapped text; Up from the first line selects messages.
- **Reactions:** a row of six emoji plus `…` for the full set. Keys 1 to 7 pick
  directly. Choosing your current reaction removes it.
- **Confirmations:** only the right soft key confirms. Enter does nothing, so a
  habitual OK cannot delete anything.
- **Long names** scroll in the selected row and the header, twice, then rest.
- **Errors** are shown in plain words; the detail goes to Settings → Protocol log.
- **Menus:** bottom sheets with a grey title; `>` marks entries that open
  another sheet. Insert and Emoji are grids of round icons, and number keys
  pick from them directly.

## Dictation

Hold OK for 2 seconds in the message box, empty or not, to open **Kaizen** (its
inline `voice-input` activity, the one the keyboard uses); the words land at the
cursor to check before sending. A tap sends, when the key comes up. Voice *messages* are still under `+` → Voice.

## Connection

Connecting and reconnecting are silent. A link that stays down for 45 s shows as a
small dot at the top right; only "not linked", "logged out" and a broken install
get a banner.

## Reading groups

The daemon refuses a read that names one of its own notice rows (joins, leaves,
history notices), so `Z.chats.readable` skips them when choosing the message to name.
A community's announcement group has no photo of its own: the app shows the
community's (`fromCommunity` in `media.js`).

## PDF viewer

`js/pdf.js` shows PDFs with PDF.js 1.10.100 (`lib/`, Apache 2.0; the last
version that runs on Gecko 48). It loads with the first PDF, and closing the
viewer stops its worker. White margins are cut so the page fills the width. One page is drawn
at a time, on at most 2.4 million pixels. *Read as text* flows the page's words
over the screen. Password-protected files are supported (RC4 and AES, 40 to 256
bit); a password is also tried in capitals and in small letters. Passwords are
not kept. The page each file was left at is.

Keys: Up/Down scroll, then turn the page · Left/Right turn the page, or pan when
zoomed · Enter, 1 and 3 zoom · * and # previous and next page · Page = go to a page.

The phone's accelerated canvas drops drawing after some 1000 calls, so the
viewer asks for software ones (`willReadFrequently`).

`isEvalSupported` must stay off: with it, a crafted font in this version can run
code (CVE-2024-4367).

## Forwarding

`forward_message` sends, but the daemon does not store our copy, so a forward
would never show in the chat. `chat.js` keeps the newest 100 of the app's own
forwards (`fwd` in localStorage) and adds them to what the daemon lists; their
files come from the original message. The daemon does not know these copies, so
they cannot be replied to, reacted to or deleted for everyone, and their tick stays
at sent. `chats.js` moves the chat up in the list for them. Storing the copy in the daemon
(`forward_one` in `session/src/whatsapp/mutations.rs`) would remove all that.

## Voice calls

**Untested.** Written from the daemon's protocol; no call has been made with it yet.

- **Making a call:** use *Voice call* in a chat's Options, in contact info, or press Centre in Calls. Calls are one-to-one only; there are no group calls.
- **On a call:** the screen shows the photo, name and a timer.
  - Incoming: Decline · ANSWER (or the Call key). Back silences the ring.
  - Active: Mute · SPEAKER/EARPIECE · End.
- **How it works:**
  - The app keeps a second, quiet connection on the daemon's account protocol (v47, `owns_window: false`) for `calls_changed` and the call commands.
  - The daemon runs `oxz-voip` for each call, which plays and records through Android (see the top-level README). The app chooses between earpiece and speaker by writing `oxidezap/route.txt` to phone storage.
- **Limits:**
  - Calls ring only while Wabi is running, open or in the background.
  - There's no echo cancellation that we know of, so speaker mode may echo.
  - A system sound during a call can take the audio path back; the helper restores it within about 4 s.

## Linking and logging out

This works like the desktop app:
- **When the phone needs linking** (WhatsApp unlinked it, or it was never linked), Wabi opens a **Link WhatsApp** screen.
  1. Type your number with its country code.
  2. The screen shows an 8-character code.
  3. On your main phone, go to WhatsApp → Linked devices → Link a device → Link with phone number instead, and enter the code.
- **After a logout,** the old account is kept as read-only history and the daemon starts a fresh one to pair. The app does this with `relink_account` on the daemon's control connection, with `owns_window: false`. Its hello uses `account_selection: true` and names the new account (`local_account`): while both exist and neither is connected, the daemon refuses a hello that does not say which. The choice is saved, so linking can continue after the app is closed.
- **To log out,** remove this phone under Linked devices on your main phone. *Settings → WhatsApp account → Clear data and link again* deletes the chats stored on the phone and starts pairing. It does not remove the old entry from your main phone.

## Features

| Area | What works |
| --- | --- |
| Chats | List with unread, pinned and muted markers; live updates; paging; archived list; search by name; jump to the next unread chat (key 1) |
| Conversation | Send; reply; edit (own text, within 15 min); delete for me or everyone; react; forward; copy into the composer; drafts kept per chat; typing and online indicators; read receipts; older-message paging; day separators |
| Polls | Create a poll; choices, vote counts and your vote shown in the bubble; vote |
| Location | Send your GPS position or typed coordinates |
| Contacts | Search; start a chat by phone number; set a nickname; profile "about". Share a contact as a `.vcf` document captioned with the name and number: Insert, Contact in a chat; Share contact on an info page; or Share in the phone's Contacts app (`tools/contacts-share.py` makes that go straight to Wabi) |
| Groups | List; info; members; add, remove, promote and demote members; subject; description; invite link; permissions; join requests; create; join by link; leave |
| Other | Message search; starred messages; call history; text status (read and post); profile name and about; settings; health check; storage; protocol log |
| Profile photos | Photos in chat, group, contact and member lists and the chat header; a larger one on contact, group and profile pages; change or remove your own. Group photos come over the daemon's account protocol (`ensure_avatars`), because `get_profile` refuses groups |
| Photos | Shown inside the bubble; photos under 1 MB load by themselves (Settings). Enter opens a black full-screen viewer: fit, 2× and 4× zoom, panning, and Options to save, open with, forward or see details |
| Voice messages | Play inside the bubble: a waveform fills as it plays. Soft keys are Rewind, Pause and speed (1×, 1.5×, 2×); Back stops it |
| Video | A dark tile with a play button. Enter opens a full-screen player with a timeline: Rewind, play/pause, Options; Left and Right seek 5 s |
| Music | A card with the file name. Enter opens a full-screen player with the title, sender and a timeline |
| Documents | A card with a coloured file-type badge (PDF, DOC, XLS…). A PDF opens in the viewer (below). For others Enter opens a download prompt with a progress bar, then Open (another app, or read text files here) and Save (`downloads/Wabi/`) |
| Sending | Insert grid: Emoji, Photo, Video, File (phone storage, sent from its own path so the name is kept), Audio, Voice, Location, Poll, Contact. Captions on photos, videos and files |
| Voice recording | A red bar with a timer; Send, Pause/Resume, Cancel; up to 5 minutes, Ogg/Opus |
| Saving | Photos to the Gallery, videos to Video, audio to Music, everything else to `downloads/Wabi/` |
| Notifications | One notification per chat with the last 4 lines, a count and the sender's photo. Cleared when the chat is read here or on another device. Tapping opens the chat, even when the app was closed. While the app runs, messages arrive live. "Instant notifications" (on by default) keeps it running, hidden, and starts it again after it was closed; `oxz-wake` keeps the connection up while the phone sleeps (main README). A background check every 15 min (Settings) waits up to 45 s for WhatsApp to connect and catches the rest |

Stickers are WebP, which Gecko 48 cannot draw, so they stay a label.
Calls are not handled.

## Keys

| Where | Keys |
| --- | --- |
| Everywhere | Left and right soft keys as labelled; Enter = centre label; Back goes up one screen |
| Chat list | Left and Right = tabs · Up from the first row, or just type = search · 1 = next unread chat · 0 = top · Back closes the app |
| Chat | Up from the composer selects messages. Enter opens the selected message's photo, voice, video or file, a poll's votes, or else its info. ⋮ = message options (reply, react, forward, edit, delete…). ↓ = back to the composer |
| Photo viewer | Enter or 5 = zoom (fit, 2×, 4×) · arrows pan · Options = save, open with, forward, details |
| Player | Enter = play/pause · Left/Right = seek 5 s |
| Desktop testing | F1 / F2 = soft keys, Esc = Back |

## Phone numbers

Most chats go by a WhatsApp `@lid` id, and the daemon's `get_contact` does not
follow it to the address book, which is kept by number. `get_profile` answers
carry both (`pn_jid`), so `net.request` learns the pair from each one and keeps
up to 600. Contact info says "Not shared" only when an answer had no number.
`get_profile` asks WhatsApp's servers, which refuse after too many (429): photo
lookups then pause for 15 minutes.

## Smoothness

Laying out text is the slow part on this phone (about 30 ms for one 2,000-character
message), so the app avoids repeating it:

- **Rows and bubbles are reused.** Each has a signature of what it shows; a redraw
  touches only those that changed (`List.draw`, `ChatView.draw`, `ui.sync`). Put
  anything new that a row or bubble shows into `row()` or `sigOf()`, or it will not update.
- **The screen first.** A list or chat draws what is visible, then `fill()` adds
  the rest a few at a time, pausing while keys are pressed.
- **Ahead of time.** Resting on a chat for 0.35 s fetches its newest messages; the
  next page of chats or older messages is fetched before you reach the end.
- **Smooth scrolling** is Gecko's own (`scrollTo` with `behavior: 'smooth'`), done in
  the compositor. `scrollTop` lags during it: read `ui.at(box)` and move with
  `ui.scrollTo`. Very quick presses and long jumps scroll at once.
- **Nothing pops in or jumps:** photos replace the initials once loaded, and photo
  sizes are remembered (`dims`), so a bubble has its final height from the start.

## Memory budget

At most about 40 list rows or messages are rendered at a time. One chat is open
at a time, and the newest page (30 messages) of the last 5 chats is kept as data,
so those open at once. Names are cached up to 300 and profile-photo links
up to 300. The app loads no fonts or frameworks.

Images are always drawn small, and Gecko 48 decodes them at the drawn size
(`image.downscale-during-decode` is on). So:

- a 32 px avatar costs about 4 KB;
- a 120 px thumbnail costs about 60 KB;
- the full-screen viewer costs about 300 KB for any photo, with 4× zoom capped at 960 px wide (about 5 MB).

Avatars load only for rows near the selection, one `get_profile` at a time.
One viewer or player is open at most; its blob is freed when it closes.
Opening a file is capped by size:

| Kind | Cap |
| --- | --- |
| Photos | 15 MB |
| Video | 24 MB |
| Audio | 16 MB |
| Files | 30 MB |

A media tour in desktop Chromium used 2.7 MB of JS heap and 177 DOM nodes.

## Desktop development

```bash
adb forward tcp:9527 tcp:9527
# serve a copy of this folder plus a config.js from http://localhost
```

Generate `config.js` the way the installer does, set the browser window to
240 × 320, and use F1, F2 and Esc for the phone keys.
`tools/check.sh` must pass before installing; Gecko 48 fails silently on
newer syntax.

## Known daemon limitations

- Global message search reports the sender as the chat, so only results
  from messages received in 1:1 chats can be opened. "Search in chat" is
  unaffected.
- `get_profile` can take 20 s or more; info screens fill in when it answers.
