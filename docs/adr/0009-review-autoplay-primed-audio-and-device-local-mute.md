# ADR-0009: Review auto-play — gesture-primed shared audio, device-local mute preference

**Status:** Accepted
**Date:** 2026-12-06
**Deciders:** Ilya (product owner), Maya (architect)
**Related issues:** #100 (builds on #5, #28, #71)

## Context

#100 adds auto-play to review: the word is spoken when a card opens, the
phrase when it is revealed, in both Cards and Choices, with one mute switch
whose state is remembered **per device, not synced**. Two parts of that are
constraints of the platform rather than of our code, and both set a rule
that later features will lean on:

1. **Browsers refuse audio that a user gesture did not start.** A session
   always starts from a tap or key press on Home, but the first card's clip
   arrives after a Drive fetch — by then Safari may no longer treat the
   playback as part of that gesture. Later cards are worse: they render
   150 ms after the grade tap (the fade) and play after another fetch.
   Chrome (desktop, Android, installed app) only needs the user to have
   interacted with the page once, which starting a session already is.
   WebKit (Safari on macOS and iOS, and the installed home-screen app) is
   stricter, per object:
   - an `<audio>` element keeps its gesture requirement until `play()` or a
     load is called on it *inside* a gesture; that lifts the requirement for
     that element for the rest of the page's life, across later `src`
     changes (WebKit `HTMLMediaElement::play` →
     `removeBehaviorRestrictionsAfterFirstUserGesture`);
   - on iOS, `speechSynthesis.speak()` outside a gesture **returns silently
     — no error event** — until one `speak()` has been called inside a
     gesture (WebKit `SpeechSynthesis::speak`).
2. **Every setting so far lives in the sheet's `Settings` tab** so it
   follows the user across devices (ADR-0008). The mute preference must do
   the opposite.

Alternatives considered for autoplay:

1. **Web Audio (`AudioContext`, unlocked once by `resume()` in a gesture).**
   Clean unlock and sample-exact stop, and the clip cache already holds
   parsed PCM. Rejected: it would be a second playback path next to the
   speaker buttons (#100 requires "the same audio as the speaker buttons"),
   Web Audio output on iPhone follows the ring/silent switch while media
   elements do not — so auto-play and a speaker tap would behave
   differently on the same card — and a suspended/interrupted context needs
   its own recovery code.
2. **No unlock step; preload so `play()` lands inside the tap.** Least code.
   Rejected: it only works while the clip is already cached and nothing in
   between is async. A slow connection or a token refresh makes the first
   card silent on iOS, which is the one case the issue names explicitly.
3. **Prime the existing shared element inside the session-start gesture.**
   Chosen — see below.

Alternatives considered for the preference: the `Settings` tab (synced —
contradicts the issue); IndexedDB or a cookie (same lifetime limits as
localStorage in Safari, with an async read or more code, no benefit).

## Decision

**Autoplay: prime, then play through the existing path.**

- Review audio keeps its single path: stored clip through the one shared
  `<audio>` element of `clipplayer.js`, Web Speech as fallback (#28).
  Auto-play adds no second engine.
- **Priming.** Synchronously inside the gesture that starts a session (the
  Cards / Choices tap or its keyboard shortcut), the app (a) calls `play()`
  on the shared element with a few milliseconds of generated silence and
  (b) speaks one empty utterance. From then on that element and speech
  synthesis may start without a gesture until the page is reloaded. A
  reload always lands on Home, so the next session start primes again.
- **Priming happens only while sound is on**, and again on the tap or key
  press that switches sound back on. A muted session must not touch the
  audio output at all: on iPhone, starting any media element interrupts
  whatever else is playing (music, a podcast), which is exactly what a
  learner who muted the app does not want.
- **A refusal is not an error.** If the browser still declines, the card
  opens silently (design: no "blocked" state); the next speaker tap is a
  gesture and plays as it always has.

**Mute preference: `localStorage`, and that is the rule for device-scoped
state.**

- Key `iv-flash-cards.autoplay-muted`; value `"1"` when muted, key absent
  when sound is on. Absent is the default, so first-time users and existing
  users after the update start with sound on, with no migration.
- Read synchronously at startup, so a session that starts muted renders the
  switch in its muted state from the first frame.
- A storage failure (blocked or unavailable storage) never blocks review:
  the toggle then holds for the current visit only.
- **Rule going forward:** preferences that belong to the user go in the
  sheet's `Settings` tab (ADR-0008); preferences and state that belong to
  this device/browser go in `localStorage` under the `iv-flash-cards.`
  prefix — next to the pending-write queue (ADR-0003) and the Gemini key
  (ADR-0004).

## Platform contract

- **Chrome — desktop, Android, installed app:** the first card and every
  later card auto-play. Guaranteed by the page-interaction rule.
- **Safari — macOS, iPhone, and the installed home-screen app:** stored
  clips auto-play from the first card, by the per-element rule above (the
  same property listen mode's block swaps rely on, ADR-0006).
- **Web Speech fallback on iPhone (rows without a clip):** unlocked by the
  empty utterance. This rests on the WebKit source, not yet on a device
  test; if it does not hold, rows without clips open silently on iPhone
  until the first speaker tap of the visit, which unlocks speech as well.
  Accepted — imported rows carry clips; only hand-added rows and users
  without a Gemini key depend on the fallback.
- **Verification:** the phone and installed-app checks can only run on the
  deployed build (OAuth allows the production origin and `localhost`), so
  they follow the merge; #100 stays open until they pass.

## Consequences

- No new dependency, no new playback path; `clipplayer.js` and `speech.js`
  each gain one small `prime` entry point.
- With sound on, starting a review session on iPhone pauses other apps'
  audio, and media-element audio is expected to play regardless of the
  ring/silent switch, as the speaker buttons already do (both are on the
  device checklist of #100). Muted, the app makes no sound and interrupts
  nothing until a speaker is tapped.
- "Per device" is really **per browser profile**: Safari and the installed
  home-screen app on one iPhone keep separate values; Safari may clear the
  storage of a site not opened for seven days (not the installed app),
  which resets to sound on; private windows do not persist it. The Gemini
  key and the pending queue already live with the same limits.
- The preference is invisible to other devices by construction — nothing to
  sync, nothing to conflict.
