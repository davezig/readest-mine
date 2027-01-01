# Fork changelog

What this fork changes, newest first. Each entry is a `###` title with what it
does and why. The Fork release workflow puts the entries added since the last
release in the GitHub release notes, so give every new entry its own title and
keep it above "Earlier versions".

### Updated to Readest 0.12.36

- **What it does:** brings in everything from the official 0.12.27 to 0.12.36
  releases, including panel-by-panel comics, page cropping and smoother zooming
  in PDFs, a new Appearance menu, statistics for each book, merging EPUBs, and
  sync with Dropbox. This fork's own features are kept. The Font Size slider,
  now also in the Appearance menu, still runs from 12 to 48.
- **Why:** to keep up with the official app.
- **Not included:** the downloadable NeuTTS offline voices, whose license is not
  an open source one.
- **Before you update:** back up your library. The app's database is upgraded,
  and an older version may not be able to open it afterwards.

### Release notes say what changed and why

- **What it does:** each GitHub release now lists the changes in that version
  and the reason for them.
- **Why:** releases only named the commit they were built from, so there was no
  way to see what had improved from one version to the next.

### Five more features work without Premium

- **What it does:** these work without an account or a paid plan:
  - Custom TTS: Read Aloud with your own OpenAI-compatible speech service.
  - Offline Read Aloud audio: download a book's narration by chapter.
  - Anki: send words to AnkiDroid, import decks back, export Anki files.
  - Audiobookshelf: download audiobooks and ebooks for offline use.
  - Nearby device pairing: trusted devices send books without a confirmation
    each time.
- **Why:** they run on your own device or your own services, so they don't need
  Readest's paid servers.
- **Still limited by Readest's servers:** Readest Voice, Send to Readest by
  email, Readest Cloud storage, built-in DeepL and the free account's device
  limit.

### Custom Translators, Context Dictionary and X-Ray work without Premium

- **What it does:** you can add your own translator under Settings → Language →
  Custom Translators without signing in. With an OpenAI-compatible one, you can
  turn on Context Dictionary (explains a word using the text around it), X-Ray
  (looks up the people, places and terms in a book) and vocabulary AI hints.
- **Why:** Custom Translators sent signed-out readers to the Readest login page,
  and the other features need a custom translator. Requests go from your device
  to the service you choose, which may charge for its use.

## Earlier versions

These were released before the notes above existed.

### 0.12.26.12

#### Sync Text to Audio button

- **What it does:** a button beside A-/A+ in the player moves the highlighted text to where the narration is, without interrupting the audio. The app also does this itself when you resume, or return to it while narration is playing.
- **Why:** after the screen had been off or playback was paused, the text could stop following the recording.

### 0.12.26.10

#### Larger text sizes on the slider

- **What it does:** the font size slider in the bottom bar now runs from 12 to 48. It used to stop at 30.
- **Why:** 30 was too small to read on a small device without glasses.

#### Default text size is 22

- **What it does:** new installs start at 22 instead of 16. Sizes you have already saved don't change.
- **Why:** 16 was too small as a starting point.

### 0.12.26.9

No changes to the app or the plugin. This is a rebuild of 0.12.26.8.

### 0.12.26.8

#### See which devices are reading a book

- **What it does:** a Devices list in the app and the KOReader plugin shows each device, how far along it is and when it last turned a page. It includes paired copies. A device appears once it has synced the book with this version or later.
- **Why:** to see at a glance where each device is.

### 0.12.26.7

#### Asks before sync moves you somewhere unexpected

- **What it does:** if a synced position is behind you, more than 3% ahead, or far ahead of a book you have just started, you choose: go to that device's position, stay here, or go to the furthest page read. Small steps forward still apply on their own. In the KOReader plugin this applies to WebDAV sync.
- **Why:** so a sync can't silently lose your place.

#### Device names

- **What it does:** each device has a name, which you can change in the sync settings.
- **Why:** so the question can say which device the position came from.

### 0.12.26.6

#### Furthest page read

- **What it does:** the app and the KOReader plugin remember the furthest page you have read, share it between devices, and can jump to it or reset it from the menu. A page counts after 8 seconds, and only when you reach it by reading on, not by jumping.
- **Why:** to get back to your real place after flipping around in a book.

### 0.12.26.5

#### Opening a book no longer overwrites your place on another device

- **What it does:** only a real page turn counts as reading, in both the app and the KOReader plugin. The app also checks for a newer position before it saves its own.
- **Why:** opening a book without reading it could send an old position, or page 0, over the place you had reached elsewhere.

#### New version numbers

- **What it does:** versions now look like 0.12.26.5 instead of 0.12.26-fork.5.
- **Why:** Obtainium ignored the “-fork.N” part, so it didn't notice new versions.

### 0.12.26-fork.4

#### KOReader syncs reading progress over WebDAV

- **What it does:** the KOReader plugin and the app share your position through your own WebDAV server, including between paired copies. While it is on, the plugin doesn't contact Readest Cloud, and its notes, statistics and library features are off.
- **Why:** to keep an e-reader and the app in step without Readest Cloud.

#### The KOReader plugin no longer updates itself

- **What it does:** the self-update menu item is gone.
- **Why:** it would have replaced this version with the official plugin.

### 0.12.26-fork.3

#### Paired copies share reading progress

- **What it does:** two versions of the same book, such as a Storyteller edition with narration and the same file without audio, now share position and notes over file sync. The “Sync Paired Copies” switch turns this off.
- **Why:** sync treated them as two different books, so each kept its own progress.

### 0.12.26-fork.2

#### First release of this fork

- **What it does:** builds an arm64 Android app and a KOReader plugin, based on Readest 0.12.26. It installs next to the official app, with its own app ID.
- **Why:** to run a personal version without replacing the official one.

#### WebDAV, Google Drive and other third-party sync work without Premium

- **What it does:** sync through your own storage on any plan.
- **Why:** that storage is yours, so it doesn't need Readest's paid servers.

#### No in-app update prompt on Android

- **What it does:** the app no longer looks for official Readest updates. Obtainium handles updates.
- **Why:** it would have offered official builds, which are signed with a different key.
