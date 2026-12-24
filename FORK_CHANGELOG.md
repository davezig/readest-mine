# Fork changelog

What this fork changes, newest first. Each entry is a `###` title with what it
does and why. The Fork release workflow puts the entries added since the last
release in the GitHub release notes, so give every new entry its own title.
Older versions are described on the
[releases page](https://github.com/davezig/readest-mine/releases).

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
