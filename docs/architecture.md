# Architecture — IV Flash Cards

A vocabulary trainer that anybody with a Google account can use (the app
is published, ADR-0012). The entire system is **one static web page** plus, per user, **one
Google Sheet in that user's own account**. There is no backend. See the ADRs
in `docs/adr/` for the reasoning behind each decision.

```
┌─────────────────────────────┐        OAuth token (GIS)
│  Browser (laptop / phone)   │◄──────────────────────────┐
│                             │                           │
│  Static app on GitHub Pages │        Google Sheets API  │
│  vanilla JS ES modules      │──── values.get ──────────►│  Google Sheet
│                             │──── values.update ───────►│  (vocabulary +
│  localStorage:              │                           │   stats, source
│   pending-write queue       │                           │   of truth)
└─────────────────────────────┘                           
```

## Components

| Component | Tech | Responsibility |
|---|---|---|
| Hosting | GitHub Pages (deployed from `site/` via GitHub Actions) | Serve the static app |
| Frontend | Vanilla JS ES modules, no framework, no build step | Review UI, flow |
| Auth | Google Identity Services token client | OAuth access token with one scope, `drive.file`: the app sees only the files it created (ADR-0001, ADR-0012) |
| Data store | Google Sheets API v4 | One sheet per user in their own account, discovered at startup (ADR-0008); worksheets `Words` + `Settings` + `Activity` (ADR-0010) |
| Scheduler | Pure JS module | Interval-ladder spaced repetition (ADR-0002) |
| Persistence | Pure JS module + localStorage | Immediate row writes, pending queue (ADR-0003) |
| Audio (fallback) | Web Speech API (`speechSynthesis`) | Spanish TTS when no stored clip exists (#5, #28) |
| Review audio (V2) | One shared `<audio>` element + Web Speech fallback, coordinated by `reviewaudio.js` (ADR-0009) | Speaker taps and auto-play in Cards and Choices, one sound at a time (#28, #100) |
| AI enrichment (V2) | Gemini API, user-supplied restricted key (ADR-0004) | Translation, example phrase, phrase translation (#27) |
| Speech synthesis (V2) | Gemini TTS, 6-voice random pool (ADR-0004) | Natural clips: es word/phrase, en word/phrase translations (#27) |
| Audio storage (V2) | Google Drive, `drive.file` scope (ADR-0005) | Stores clips; sheet references them by file ID (#27–#29) |

## Repository layout

```
site/                 # everything deployed to GitHub Pages
  index.html
  about.html          # public, no sign-in (ADR-0012)
  privacy.html        # public, no sign-in (ADR-0012)
  css/styles.css
  js/
    config.js         # OAuth client ID only (non-secret; generated at deploy)
    auth.js           # GIS token client wrapper
    sheets.js         # read all words / write one row (fetch + Sheets API);
                      #   spreadsheet ID injected at startup (ADR-0008)
    settings.js       # Settings tab read/write (learning_language, …)
    languages.js      # supported-language list: code, name, TTS code
    model.js          # sheet row ⇄ Word object mapping + language filter
    scheduler.js      # pure: grading rules + session queue building
    queue.js          # pure core + localStorage-backed pending-write queue
    speech.js         # TTS wrapper with Spanish voice selection
    app.js            # wires everything: state machine for the review session
tests/                # unit tests, run with `node --test`
tools/browser-check/  # developer-run checks of the real page in Chrome,
                      #   Google stubbed (ADR-0011); never deployed
docs/
  architecture.md     # this file
  sheet-template.md   # sheet column spec + example rows (task of issue #1)
  adr/                # decision records
design/               # Nick's artifacts
.github/workflows/    # CI: run tests, deploy site/ to Pages
```

## Data model (worksheet `Words`, header in row 1)

Column layout per #56 — `phrase_translation` sits in the user-text zone
next to the phrase it translates; the app-owned stats block is `G:L`; the
audio refs are `M:P`:

| Col | Header | Owner | Notes |
|---|---|---|---|
| A | `word` | user | the word in the learned language |
| B | `translation` | user | English |
| C | `example` | user | optional example phrase |
| D | `phrase_translation` | app (user may edit) | English translation of the example phrase |
| E | `date_added` | user | `YYYY-MM-DD` |
| F | `language` | user | language code (`es`, `fr`, …); rows not matching `Settings!learning_language` are ignored by all modes (#65); blank counts as the active language |
| G | `times_shown` | app | integer |
| H | `times_right` | app | integer |
| I | `times_wrong` | app | integer |
| J | `last_reviewed` | app | `YYYY-MM-DD` |
| K | `interval_days` | app | integer, 0 = new/just failed |
| L | `due_date` | app | `YYYY-MM-DD`, empty = never reviewed = due |
| M | `audio_word` | app | Drive file ID, clip of the word in the learned language |
| N | `audio_phrase` | app | Drive file ID, clip of the phrase in the learned language |
| O | `audio_word_en` | app | Drive file ID, clip of the word translation |
| P | `audio_phrase_en` | app | Drive file ID, clip of the phrase translation |

Review grading only ever writes the stats block `G:L` (ADR-0003) — never
user text columns; import appends whole `A:P` rows at the bottom
(`values.append`); the audio backfill writes `M:P`; the phrase-translation
backfill (#28) writes the single cell `D{row}`. An empty audio cell means
"missing — generate on next backfill" (ADR-0005), so rows added by hand
stay valid and a cleared cell requests regeneration. On a completely blank
sheet the app writes the header row itself (`A1:P1`) at startup (#56).
Full spec with example rows: `docs/sheet-template.md`.

## Data flow

1. **Startup:** `auth.js` obtains a token (silent if possible) → `drive.js`
   discovers the user's vocabulary spreadsheet (`files.list` under
   `drive.file`, oldest wins — ADR-0008; the ID is injected into `sheets.js`
   and never persisted) → `sheets.js` ensures the `Words` header and
   `Settings` tab exist (idempotent, #56/#62) → `settings.js` reads
   `learning_language` → first run (no sheet, or no language yet) branches
   into onboarding (create sheet → language picker → optional key offer,
   `design/onboarding.md`); returning users see none of it → `sheets.js`
   reads `Words!A2:P` → `model.js` maps rows to Word objects (keeping their
   row index) and **filters to the active language** (see below) →
   `queue.js` flushes any pending writes from a previous session →
   `scheduler.js` builds the due queue.
2. **Review loop:** `app.js` shows front → reveal → grade. On grade:
   scheduler computes new `(interval_days, due_date)`, stats are incremented,
   and `queue.js` issues an immediate write of `G{row}:L{row}`. Failures land
   in the persisted pending queue with a visible banner (ADR-0003).
3. **Session end:** when the due queue (including same-session re-queues of
   failed cards) is empty, show the end-of-session state; if it was empty at
   startup, show "Nothing due today".

## Cross-cutting concerns

- **Auth/refresh:** token kept in memory; on 401 → silent re-request → else
  "Reconnect" button. Signing in is the only setup a new device needs.
  A read asks for a valid token before it is sent, and only one silent
  token request runs at a time: `auth.requestToken()` replaces the token
  client's callback, so of two overlapping requests the first would never
  settle (#119).
- **One spreadsheet per page load:** the spreadsheet and the clips folder
  are found once and kept in memory (ADR-0007, ADR-0008). They belong to
  the account of the token they were found with. A click on the sign-in
  button can bring another account, so that click makes the app find the
  spreadsheet again. If it is another one, the page is reloaded, which
  drops everything that belonged to the first one: the folder, the words
  and the day store (#108, #123). A change of account without the sign-in
  screen is not detected: the reads fail until the page is reloaded.
- **Error handling:** read failure at startup = blocking error screen with
  retry; write failures = non-blocking banner + pending queue.
- **Where state lives:** what belongs to the user is in the sheet (words,
  stats, the `Settings` tab — ADR-0008, the per-day `Activity` tab —
  ADR-0010) and follows them to every device; what belongs to this
  device/browser is in `localStorage` under the `iv-flash-cards.` prefix:
  the pending-write queues for reviews (ADR-0003) and for days (ADR-0010),
  the mirror of the last recorded day (ADR-0010), the Gemini key (ADR-0004)
  and the auto-play mute preference (ADR-0009). The queue for reviews, the
  queue for days and the mirror belong to one spreadsheet: their keys end
  with the spreadsheet ID, so a second person in the same browser never gets
  the first person's day (ADR-0010 §6) or has the first person's unsaved
  reviews written into their sheet (#120). The review queue was kept under
  one key before #120; the first spreadsheet that loads takes those entries
  over and the old key is removed.
  The OAuth token and the discovered sheet/folder IDs are memory-only.
- **Testing strategy:** all logic (scheduler, row mapping, queue core,
  ladder math) lives in pure ES modules with no DOM or fetch dependencies and
  is covered by `node --test` unit tests (no test framework dependency).
  `auth.js`/`sheets.js`/UI are thin adapters. They are checked in a real
  desktop Chrome driven by the scripts in `tools/browser-check/`, with only
  the Google side stubbed, and by one pass of a person with a real account
  before a change to screens, saving or audio reaches `main` (ADR-0011).
- **CI/CD:** GitHub Actions — on every push: run tests; on push to `main`:
  deploy `site/` to GitHub Pages.
- **Local dev:** any static server (`python3 -m http.server 8000`);
  `localhost:8000` is an authorized OAuth origin.

## V2: bulk import pipeline (#27, ADR-0004/0005)

New modules, same no-build vanilla-JS rules:

```
site/js/
  apikey.js      # Gemini key entry/validation, localStorage persistence
  gemini.js      # text enrichment: prompt building + JSON response parsing
  tts.js         # Gemini TTS synthesis + WAV wrapping
  voices.js      # the 6-voice pool (3m + 3f), random pick per clip
  drive.js       # ensure folder, upload clip, fetch clip as blob
  importer.js    # batch orchestrator (pure core + glue)
```

Per imported word the orchestrator runs two phases, isolated per word so one
failure never aborts the batch (#27 acceptance):

1. **Text:** dedupe against the loaded vocabulary (normalized compare) →
   Gemini enrichment (prompt includes the current word list to bias phrases
   toward known vocabulary) → append row with `A:L` filled (user text
   including the `D` phrase translation, plus zeroed stats; `M:P` empty).
2. **Audio:** synthesize 4 clips (random voice each) → upload to Drive →
   write `M:P` file IDs. Partial audio failure leaves cells empty; retrying
   is the same operation as the #28 backfill ("fill whatever is missing").

Pacing: words are processed sequentially with backoff on 429s — free-tier
rate limits, not throughput, are the constraint.

## V2: hands-free listening (#29, ADR-0006)

```
site/js/
  playlist.js    # pure: eligible-word filter, shuffle, cue sequencing
  stitcher.js    # pure PCM math: concat clips + silence gaps → WAV block
  player.js      # <audio> element, block chaining, prefetch, MediaSession
```

Blocks of ~10 minutes are stitched client-side from the Drive-stored PCM
clips and played by one `<audio>` element; MediaSession supplies lock-screen
and headphone controls. Platform limits are contractual, see ADR-0006.

## V2: review audio — speaker taps, auto-play and mute (#28, #100, ADR-0009)

```
site/js/
  clipplayer.js   # stored clips through ONE shared <audio> element (#71);
                  #   gains prime() for the autoplay unlock
  speech.js       # Web Speech fallback; gains cancel() and prime()
  reviewaudio.js  # NEW coordinator: the only thing app.js talks to for
                  #   review sound — tap / auto / stop / prime
  mutepref.js     # NEW: per-device mute preference in localStorage
```

Listen mode (`player.js`) has its own `<audio>` element and is not part of
this; review and listen never play at the same time (different screens).

**One path, two triggers.** A sound is always "stored clip, else Web
Speech, else nothing" (#28). `reviewaudio.js` runs that sequence for both
triggers and is the single owner of what is audible in review:

| | Speaker tap | Auto-play (#100) |
|---|---|---|
| Plays while muted | yes | no |
| Neither clip nor voice | "no voice" caption | silent, no message |
| Row has no phrase | — (no phrase speaker shown) | nothing starts |

`app.js` only reports moments; it never calls `clipplayer.js` or
`speech.js` playback directly:

| Moment | Cards | Choices | Call |
|---|---|---|---|
| Word appears | `renderCard` | `renderChoice` | `auto("word", word)` |
| Phrase appears | `reveal` (inside the fade callback) | `onPick` | `auto("phrase", word)` |
| Card leaves | `onGrade` | `advanceChoice` | `stop()` — at the tap, before the fade |
| Session leaves the screen | `✕` → Home, end of session | same | `stop()` |
| Mute switched on | switch / `M` | same | `stop()` |
| Session starts, mute switched off | Home buttons / shortcuts, switch / `M` | same | `prime()` — synchronously in the gesture |

A card that returns after "Didn't know" is rendered again and therefore
plays again; switching sound back on replays nothing (design).

**Never overlapping, never queued.** `reviewaudio.js` keeps one generation
token:

- Every start and every `stop()` bumps it.
- A start first silences both engines (pause the element, cancel speech),
  then starts exactly one. Speech is always cancel-then-speak, so the
  browser's utterance queue never holds more than one entry.
- Every async continuation (clip fetched, clip refused → speech fallback)
  compares its token before any side effect. A clip that arrives for a card
  that has left is dropped; a fallback for a card that has left is not
  spoken.
- In-flight Drive fetches are not aborted: the result still belongs in the
  clip cache (the card may return in this session).
- `auto` that starts nothing (muted, or no phrase) also stops nothing: on
  reveal of a phrase-less card the word finishes; nothing can overlap
  because nothing new begins.

**Autoplay unlock (ADR-0009).** `prime()` runs inside the gesture that
starts a session, and inside the gesture that switches sound back on: a
silent `play()` on the shared `<audio>` element plus one empty utterance.
It is skipped while muted, so a muted session never interrupts other audio
on the phone. A refused start is not an error — the card opens silently.

**No noticeable delay.** Clips are warmed ahead of need through the
existing clip cache: Home preloads the clips of the first card either
session button would open (the head of the due queue, else of the
review-ahead queue — both are deterministic), and every card render
preloads the clips of the card on screen **and the next one in the queue**.

**Mute preference.** `mutepref.js` reads `iv-flash-cards.autoplay-muted`
synchronously at startup (`"1"` = muted, absent = sound on — the default
for new and existing users) and writes it on every toggle; if storage is
unavailable the toggle holds for the visit. It is deliberately not in the
`Settings` tab: the issue requires per device, not synced.

**Testing.** `reviewaudio.js` and `mutepref.js` take their dependencies
(clip player, speech, storage) by injection and are covered by `node
--test`, like `clipplayer.js`. The browser-policy side cannot be unit
tested: it is verified by hand on the deployed build against the device
list in ADR-0009.

## V3: per-user sheets, onboarding & multi-language (#62/#63/#65, ADR-0008)

Multi-user stays serverless: each user's sheet and audio folder live in
their own Google account, created by the app at first sign-in and found
again by **discovery, not configuration** — the same `drive.file` query
pattern as the audio folder (ADR-0007). The baked-in spreadsheet ID is gone
from `config.js`, the deploy workflow, and the repo secrets; `sheets.js` receives
the discovered ID once at startup (`setSpreadsheetId`). The sheet gains a
second worksheet **`Settings`** (`A` = key, `B` = value); its first key,
`learning_language`, doubles as the onboarding "done" signal: sheet exists
AND language set → returning user, zero onboarding UI (silent token → Home,
as before).

New modules, same no-build vanilla-JS rules:

```
site/js/
  settings.js        # Settings tab: read map, write learning_language
  languages.js       # the curated language list (code/name/TTS code) —
                     #   single source for the picker, column F, and TTS
  onboardflow.js     # pure: which onboarding step comes next
  onboardscreen.js   # the screens of design/onboarding.md
```

**Language rule (#65), one place:** immediately after `loadWords`, the app
filters the mapped Word objects to rows whose column `F` matches
`Settings!learning_language` (a blank `F` counts as matching — forgiving to
hand-added rows). Everything downstream — scheduler queues, multiple-choice
distractors, listen playlists, home counts, import dedupe, backfill — sees
only active-language words, so no mode needs its own filter. Other-language
rows wait untouched in the sheet. Import writes the active language to
column `F` and passes its code to enrichment prompts and TTS
(`speechConfig.languageCode` via `languages.js`); the Web Speech fallback
picks a voice for the active language. The headers of M and N are
`audio_word` and `audio_phrase` (#143); sheets created before that keep
`audio_word_es` / `audio_phrase_es` and work unchanged, because the app
addresses columns by position and never reads a header's text. There is no
migration; the old headers can be renamed by hand. In the code the clip
kinds (`word_es`, `phrase_es`), the model fields (`audioWordEs`, …) and the
Gemini wire keys keep their historical `_es` names, meaning "target
language". `_en` clips stay English: translations are English app-wide. Clip file names in Drive carry the learned language
(`7-hund-word_de.wav`, #143); they are informational, and existing files
keep their names.

**Legacy adoption (#63):** a hand-made sheet is invisible to `drive.file`
discovery. The one-time migration page that copied it is retired
(ADR-0012); such a sheet is brought in by copying its `Words` rows by hand
in Google Sheets.

**Public pages (ADR-0012):** `site/about.html` and `site/privacy.html` are
static and readable without signing in. Google's brand verification needs
them. A change to what the app sends or stores includes a look at
`privacy.html`.

## V3: daily challenge and streak (#101, ADR-0010)

A short daily session (10 words by default), a streak for finishing it and
a 7-day strip on Home. Decisions and their reasons are in ADR-0010; this
section is the module map and the contracts between the modules.

```
site/js/
  activity.js       # NEW, pure: fold Activity rows into days, merge two
                    #   versions of a day, streak, 7-day strip, today's
                    #   status, daily_goal parsing
  activitystore.js  # NEW: the days in memory + every Activity read/write
                    #   (optimistic, serialized, pending queue, mirror)
  dailyset.js       # NEW, pure: which words (groups, shares, top-up) and
                    #   in which format (Card / Choices, "NEW WORD" tag)
  challenge.js      # NEW, pure: one sitting — queue, count, "to repeat"
  homeflow.js       # NEW, pure: texts of Home and the finish screen
  streakblock.js    # NEW: DOM renderer of the streak block (Home + finish)
  finishscreen.js   # NEW: the challenge finish screen
  queue.js          # gains createPendingQueue; createWriteQueue wraps it
  sheets.js         # gains the Activity tab in ensureTabs + row I/O
  app.js            # Home, the per-word session format, wiring
```

### Data: the `Activity` worksheet and `daily_goal`

| Col | Header | Notes |
|---|---|---|
| A | `date` | `YYYY-MM-DD`, device calendar day |
| B | `goal` | size of that day's challenge, fixed at the first write |
| C | `correct` | words answered correctly that day |
| D | `done` | `1` once finished; never cleared by the app |

One row per day, app-owned, written only on a correct answer of the
challenge. A write that does not finish the day covers `A:C` and never
touches `D`. `Settings!daily_goal` is read-only for the app; missing or
invalid means 10. Today's goal is the row's `goal` once the row exists,
else `min(daily_goal, words.length)`.

A **day** in code is `{ date, goal, correct, done, rowIndex }` (`rowIndex`
is `null` until the row is known). Whenever two versions of a day meet,
`mergeDay` applies one rule: maximum of `correct`, `done` wins, the stored
goal wins.

### Pure logic (all covered by `node --test`)

| Module | Function | Contract |
|---|---|---|
| `activity.js` | `parseGoal(raw)` | integer ≥ 1, else 10 |
| | `foldRows(rows)` | `Activity!A2:D` values → `Map<date, day>`; duplicates merged, invalid rows skipped |
| | `mergeDay(a, b)`, `mergeDays(map, days)` | the merge rule above |
| | `streak(days, today)` | done days in a row ending today, or yesterday while today is open |
| | `strip(days, today)` | 7 entries `{ date, weekday, state }`, state `done` / `missed` / `neutral` / `open` |
| | `everFinished(days)` | drives the first-time message |
| | `todayStatus(days, today, { dailyGoal, wordCount })` | `{ state, goal, correct }`, state `none` / `not-started` / `in-progress` / `done` |
| `dailyset.js` | `isNew(word)`, `isOftenFailed(word)` | the group rules of ADR-0010 |
| | `selectDailySet(words, today, size, random)` | up to `size` distinct words, shuffled |
| | `wordFormat(word, { returning, choicesOk })` | `{ format: "cards" \| "choices", newTag }` |
| `challenge.js` | `createChallenge({ goal, correct, draw })` | `current()`, `peek()`, `answer(knewIt)`, `counter()`, `finished()` |
| | `counterText(counter)` | `"4 / 10"`, `"4 / 10 · 2 to repeat"` |

`today` and `random` are always parameters; none of these modules reads the
clock, the DOM or the network.

### `activitystore.js`

`createActivityStore({ sheet, createQueue, storage, mirrorKey })`,
dependencies injected (pattern of `queue.js`): `sheet` is `{ readRows,
appendRow, updateRow }` over `sheets.js` with a fresh token;
`createQueue(write)` returns a `createPendingQueue` instance keyed by date.
`app.js` creates the store once the spreadsheet is known and gives the
queue and the mirror keys that end with the spreadsheet ID.

| Method | Behaviour |
|---|---|
| `load()` | read + fold, merge the pending entries and the mirror on top, re-submit what the sheet is missing without waiting for those writes (a date that is already pending is left to the flush). Rejects on a read failure. |
| `refresh()` | the same read merged into memory; never rejects, never lowers a value |
| `days()` | the merged days, for `activity.js` |
| `record({ date, goal, correct })` | merge into memory synchronously, mirror to `localStorage`, then write (append or update); a failure parks the entry in the queue |
| `isPending(date)`, `pendingCount()`, `onStatusChange(cb)`, `flush()` | queue status for the banner and the not-saved line |

Writes are serialized, and a write looks up its row when it runs. Nothing
is written before the first `load()` of the visit.

### Flow

1. **Startup.** `ensureTabs` also ensures the `Activity` tab. `begin` keeps
   `daily_goal` from the settings read. `loadAndBegin` reads the words and
   `activity.load()` in parallel and shows Home only when both are there:
   Home's first paint has the streak, the strip and today's state, with no
   placeholder. A failed read is the existing error screen.
2. **Home.** Rendered from memory: `todayStatus`, `streak`, `strip`,
   `everFinished`. Rendering Home also draws the set for the places left
   and warms the clips of its first word (ADR-0009 "no noticeable delay");
   starting the challenge uses that draw if it is for the same day and
   size. When Home comes to the front (`visibilitychange`, `pageshow`) it
   re-renders at once if the day changed, then re-reads `Activity` and
   `Settings` and re-renders if it is still the visible screen.
3. **Challenge session.** `session = { kind: "challenge", day, challenge,
   goal, … }`; Practice sessions are `kind: "practice"`. The format of the
   word on screen is per-word state set at render time; every place that
   read `session.mode` reads it instead. Per word: `wordFormat` picks the
   renderer; the answer goes through the shared grading function (stats +
   `G:L` write, as in Practice), then `challenge.answer(knewIt)`; a correct
   answer calls `activity.record(...)`. The review-audio moments of
   ADR-0009 are the same as in Practice. Challenge only: the counter is
   `counterText`; answers are ignored for 300 ms after a word appears; a
   held key (`event.repeat`) neither answers nor reveals a card, while a
   new press of `Space` reveals at once; and the fade covers everything
   below the progress row, between two words and on reveal.
4. **Finish.** Before the finishing answer is recorded the session takes
   `streakBefore = streak(days, session.day)`; the finish screen renders
   the before state from it and the after state from memory, for
   `session.day`. "Done" returns Home from memory, with no reload.
5. **Banner.** Shown while either queue has entries. The finish screen's
   extra line is shown while `activity.isPending(session.day)`.

### What is deliberately not there

- No stored word list, no stored streak, no stored "to repeat".
- No second grading path: the challenge reuses Practice grading unchanged
  (ADR-0002, ADR-0003).
- No new Practice mode and no change to Practice behaviour.

## V4: hosted AI for invited accounts (ADR-0013)

Decided on 22 Dec 2026 and **not built yet**. Everything above describes
the app as it runs; this section is the module map and the contracts for
the tasks that build it. Those tasks also change the overview at the top
("There is no backend", the `Auth` and AI rows of the component table,
the repository layout) when their code lands.

An account the owner invited needs no Gemini key. Its AI requests go to a
small function in the owner's Google Cloud project, which holds the key.
An invited person can choose their own key instead. An account that is
not invited keeps the own key of ADR-0004 and has no choice.

```
server/
  index.js        # NEW: node:http server of the Cloud Run service
  handler.js      # NEW: routing, the limits, CORS; dependencies injected
  identity.js     # NEW: tokeninfo lookup, the checks, the in-memory cache
site/js/
  auth.js         # gains the identity token (openid email, no drive.file)
  hostedai.js     # NEW: the four calls to the function
  aibackend.js    # NEW, pure: hosted / own-key / none
  aisourcepref.js # NEW: the choice of an invited person, per device, in
                  #   localStorage (pattern of mutepref.js)
  gemini.js       # MODEL becomes gemini-3.5-flash-lite; also run by server/
  tts.js          # unchanged; also run by server/
  config.js       # gains AI_URL, the address of the function
tests/server/     # NEW: the function under node --test, Google stubbed
```

### The function

Node 22, no dependency. It imports `gemini.js`, `tts.js`, `languages.js`
and `voices.js` from `site/js/`, so a prompt exists once.

| Request | Body | Answer |
|---|---|---|
| `GET /access` | none | `{ "hosted": true \| false }` |
| `POST /enrich` | `{ word, vocabulary, language }` | `{ translation, phraseEs, phraseEn }` |
| `POST /translate` | `{ phrase, language }` | `{ phraseEn }` |
| `POST /speak` | `{ text, language, voice }` | `audio/wav`, 24 kHz, 16 bit, mono |

Every request carries `Authorization: Bearer <identity token>`.

| Status | Meaning | What the page does |
|---|---|---|
| `400` | over a limit: word 100 characters, phrase or text 500, vocabulary 300 entries, unknown language or voice, body over 64 KB | the word fails |
| `401` | token missing, expired, issued to another app, or carrying more than `openid` and the email address | one silent identity request, then one retry |
| `403` | the account is not on the list | treated as "not invited" |
| `429` | Google's rate limit | `RateLimitError`: the backoff of `importer.js` |
| `502` | any other failure on Google's side | `GeminiError` / `TtsError` |
| not fixed yet | the month of the owner is used up (ADR-0013, point 5) | no retry; the person is told, and can switch to an own key |

`identity.js` asks `https://oauth2.googleapis.com/tokeninfo` once per
token and keeps the answer in memory until the token expires. The list of
invited addresses and the key come from Secret Manager at start. The
function stores nothing and logs no body, no word and no address.

### The page

- **Two tokens, both in memory only.** The Drive token goes to the Sheets
  and Drive APIs. The identity token goes to the function. `auth.js`
  requests it for `openid email` with `include_granted_scopes: false` and
  no prompt, through the same one-at-a-time queue as the Drive token
  (#119). Sign-in asks for `drive.file openid email` in one screen.
- **`aibackend.js`** decides from the answer of `/access` (`invited`,
  `not-invited`, `unknown`), from whether a key is stored, and from the
  choice in `aisourcepref.js` (`hosted`, `own`, or none made):

  | `/access` | Own key | Choice | Backend |
  |---|---|---|---|
  | `invited` | no | any | `hosted` |
  | `invited` | yes | `hosted` | `hosted` |
  | `invited` | yes | `own` or none | `own-key` |
  | `not-invited` or `unknown` | yes | ignored | `own-key` |
  | `not-invited` or `unknown` | no | ignored | `none` |

  It also says whether the choice is offered: only for `invited`. The
  choice is made on Import, where "Change key" is today. There is no
  switch from one backend to the other on an error.

- **`app.js`** asks `/access` once after sign-in, next to the discovery of
  the sheet. Home does not wait for it; onboarding, Import and Listen
  wait at most five seconds. The importer's `enrich`, `synthesize` and
  `translatePhrase` go to `hostedai.js` or, with the stored key, to
  `gemini.js` / `tts.js`. `importer.js` does not change.
- **"Is AI available?"** replaces "is there a key?" in `nextStep`
  (`onboardflow.js`), `importSubscreen` and `listenEmptyVariant`
  (`keysetupflow.js`). With `hosted` the key offer and the blocked states
  are never shown; the key guide opens only from the choice.
- **The vocabulary in a request** is at most 300 words, chosen at random
  per import, for both backends.

### Deployment

A second deploy job in the CI workflow builds the container from the
repository root and deploys it to Cloud Run (`europe-west1`, at most two
instances) on a push to `main`, after the tests. It signs in with
Workload Identity Federation. The first deploy job writes `AI_URL` into
`config.js` next to `CLIENT_ID`. The key, the list and the spending
limits are set by the owner in Google's consoles.

### Testing

`handler.js` and `identity.js` take `fetch` and the clock by injection and
are covered by `node --test`. `aibackend.js` is pure. The browser checks
(ADR-0011) get a stub of the function with three modes: invited, not
invited, no answer. Before the client change reaches `main`, one pass by
a person with a real account runs three times: invited with the app's
AI, invited with an own key, and not invited.

## Out of scope for MVP (kept possible)

- Mobile app (#9): would consume the same sheet; a future API layer could be
  added without changing the data model.
- English→Spanish direction (#7), generated phrases (#6), recorded audio (#8):
  all are frontend/data additions, no architectural change needed.
