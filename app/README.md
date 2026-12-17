# OxideZap for KaiOS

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

The layout follows [solid-telekram](https://github.com/cyan-2048/solid-telekram)
(Telegram for KaiOS); the elements in it (bubbles, ticks, switches, initials,
reaction bar) follow Signal, after
[signal4kaios](https://github.com/ambercaravalho/signal4kaios); the colours are
WhatsApp's. The code and icon drawings are our own.

- **Home:** tabs (Chats, Unread, Groups, Archived; Left and Right switch), then a
  search box that heads the list and scrolls away with it, over 60 px rows with a
  40 px photo or tinted initials. Up from the first row selects the search box;
  typing on any row also starts a search. Enter there opens the first result.
  The selected row, or the search box, fills green.
- **Options on a chat:** what you can do with the chat, then Calls, Status,
  More… (message search, starred, groups, profile), Settings and Exit.
- **Conversation:**
  - A header with the photo, name and status: phone or members, online, typing or recording.
  - Round bubbles with one tight corner and no tail, on WhatsApp's beige. The
    selected message fills green.
  - Time and ticks sit at the end of the last line, and reactions under the bubble.
- **Ticks** (`Z.tick`), as in Signal: dashed ring = sending, one ring = sent, two
  rings = delivered, two filled blue rings = read, red `!` = failed.
- **Soft keys in a conversation:**

  | When | Soft keys |
  | --- | --- |
  | In the composer | `+` · SEND · ⋮ |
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

## Voice calls

**Untested.** Written from the daemon's protocol; no call has been made with it yet.

- **Making a call:** use *Voice call* in a chat's Options, in contact info, or press Centre in Calls. Calls are one-to-one only; there are no group calls.
- **On a call:** the screen shows the photo, name and a timer.
  - Incoming: Decline · ANSWER (or the Call key). Back silences the ring.
  - Active: Mute · SPEAKER/EARPIECE · End.
- **How it works:**
  - The app keeps a second, quiet connection on the daemon's account protocol (v47, `owns_window: false`) for `calls_changed` and the call commands.
  - Audio runs in the daemon itself. `phone/oxz-callaudio.sh` (root, started by `start.sh`) turns the earpiece or speaker and the mic on while oxidezapd holds the microphone device. The app chooses between earpiece and speaker by writing `oxidezap/route.txt` to phone storage.
- **Limits:**
  - Calls ring only while OxideZap is running, open or in the background.
  - There's no echo cancellation that we know of, so speaker mode may echo.
  - A system sound during a call can take the audio path back; the helper restores it within about 4 s.

## Linking and logging out

This works like the desktop app:
- **When the phone needs linking** (WhatsApp unlinked it, or it was never linked), OxideZap opens a **Link WhatsApp** screen.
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
| Contacts | Search; start a chat by phone number; set a nickname; profile "about" |
| Groups | List; info; members; add, remove, promote and demote members; subject; description; invite link; permissions; join requests; create; join by link; leave |
| Other | Message search; starred messages; call history; text status (read and post); profile name and about; settings; health check; storage; protocol log |
| Profile photos | Photos in chat, group, contact and member lists and the chat header; a larger one on contact, group and profile pages; change or remove your own. Group photos come over the daemon's account protocol (`ensure_avatars`), because `get_profile` refuses groups |
| Photos | Shown inside the bubble; photos under 1 MB load by themselves (Settings). Enter opens a black full-screen viewer: fit, 2× and 4× zoom, panning, and Options to save, open with, forward or see details |
| Voice messages | Play inside the bubble: a waveform fills as it plays. Soft keys are Rewind, Pause and speed (1×, 1.5×, 2×); Back stops it |
| Video | A dark tile with a play button. Enter opens a full-screen player with a timeline: Rewind, play/pause, Options; Left and Right seek 5 s |
| Music | A card with the file name. Enter opens a full-screen player with the title, sender and a timeline |
| Documents | A card with a coloured file-type badge (PDF, DOC, XLS…). Enter opens a download prompt with a progress bar, then Open (another app, or read text files here) and Save (`downloads/OxideZap/`) |
| Sending | Insert grid: Emoji, Photo, Video, File (phone storage, sent from its own path so the name is kept), Audio, Voice, Location, Poll. Captions on photos, videos and files |
| Voice recording | A red bar with a timer; Send, Pause/Resume, Cancel; up to 5 minutes, Ogg/Opus |
| Saving | Photos to the Gallery, videos to Video, audio to Music, everything else to `downloads/OxideZap/` |
| Notifications | One notification per chat with the last 4 lines, a count and the sender's photo. Cleared when the chat is read here or on another device. Tapping opens the chat, even when the app was closed. While the app runs, messages arrive live. A background check every 15 min (Settings) catches messages while it is closed. "Instant notifications" (off by default) holds a CPU wake lock so the socket keeps working with the screen off, at a battery cost |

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
