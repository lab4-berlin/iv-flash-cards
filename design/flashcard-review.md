# Flashcard Review Screen — Design Spec

Covers issues **#2** (web flashcard review), **#5** (audio playback) and
**#100** (auto-play pronunciation + mute switch), and the UI states implied
by **#3** (nothing due) and **#4** (sync failures).

Mockups: open `design/mockups/review.html` in a browser — it shows every
state below in both a mobile (375px) and a web frame, pixel-styled with the
tokens from `design-system.md`.

The Daily challenge (#101) shows never-reviewed words on this screen inside
a mixed session; what differs there is in `daily-challenge.md`.

## Screen anatomy

```
┌──────────────────────────────┐
│ (banner — only on sync error)│
│ ✕  7 / 23               [🔊] │  ← progress row: ✕ home · counter + 2px bar
│    ▰▰▰▰▱▱▱▱▱▱                │    · mute switch (boxed, top-right)
│                              │
│   ┌──────────────────────┐   │
│   │                      │   │
│   │      la ventana  🔊  │   │  ← card (front: word + speaker only)
│   │                      │   │
│   │   tap to reveal      │   │  ← muted hint, bottom of card
│   └──────────────────────┘   │
│                              │
│  [ Didn't know ] [ Knew it ] │  ← grading row (back state only)
└──────────────────────────────┘
```

The progress row holds the session-level controls: `✕` back to Home on the
left (`home-screen.md`), the progress component in the middle, and the mute
switch on the right (see "Auto-play and the mute switch" below). Everything
inside the card border belongs to the card being shown.

## Flow (happy path)

1. **Front** — Spanish word, centered, with a speaker icon right of the
   word (plays the word, issue #5). With sound on, the word is spoken once
   as the card opens — no tap (#100). A muted hint at the card's bottom
   edge: mobile "tap to reveal", web "press Space to reveal". The entire
   card is the reveal target; the speaker's hit area eats its own taps.
2. **Reveal** — same card, back state: the word stays at the top at reduced
   size (so context isn't lost), a hairline divider, then the translation,
   then the example phrase in italics with its own speaker icon (plays the
   phrase). With sound on, the phrase is spoken once on reveal; a word that
   is still playing is cut off. If the row has no phrase, that block is
   simply absent — no placeholder, and nothing plays.
3. **Grade** — two equal-width buttons appear below the card: outline
   "Didn't know" (left), solid "Knew it" (right). Position and order never
   change. On web, captions underneath show the shortcuts (1 / 2).
4. **Advance** — grading fades to the next card's front (150 ms). Progress
   counter increments. Any audio still playing stops, then the next word is
   spoken. No confirmation, no undo in MVP.

## States

| State | Trigger | What the learner sees |
|-------|---------|------------------------|
| Front | session running | Word + word-speaker, reveal hint, progress row with mute switch |
| Back | reveal | Word (small), translation, phrase + phrase-speaker, grading row |
| Back, no phrase | row has empty phrase column | Same, phrase block absent |
| Muted | mute switch tapped, or remembered from last time (#100) | Identical layout; the mute switch is a solid `ink` box with a slashed speaker. Per-card speakers look and work exactly as before. |
| End of session | queue empty after last grade | "Session complete", stats line ("23 reviewed · 19 knew · 4 didn't"), primary button "Done" (returns to start screen / closes session) |
| Nothing due | app opened, 0 due words (#3) | "Nothing due today", muted line with next due info ("12 words due tomorrow"), optional outline button "Review ahead" |
| Empty sheet | sheet has no word rows (#1) | "No words yet", muted line "Add words to your Google Sheet and they appear here", outline button "Open sheet" (links to the sheet) |
| Sync error | a stat write fails (#4) | Solid `ink` top banner: "COULDN'T SAVE PROGRESS — RETRYING". Review continues; banner disappears on successful retry. If still failing at session end, the end screen shows a muted warning line instead of silently losing data. |
| No Spanish voice | Web Speech API has no `es-*` voice (#5) | Speaker glyphs render in hairline gray, inert. First tap shows a one-line muted caption under the card: "No Spanish voice available on this device". Never crashes, never blocks review. |

## Audio details (issue #5)

- Word speaker: right of the word, both front **and** back states (same
  position, so it doesn't jump on reveal).
- Phrase speaker: left-aligned in front of the phrase text, back state only.
- Tapping a speaker while audio is playing restarts playback; no
  stop/pause UI.
- Auto-play: see the next section.

## Auto-play and the mute switch (issue #100)

The product rules (on by default, per device, mute stops auto-play only)
are set in the issue. This section is how they look and behave. The same
rules apply to Choices mode — see `multiple-choice.md`.

### What plays when

| Moment | Sound on (default) | Muted |
|--------|--------------------|-------|
| Card opens (front) | The word, once | Nothing |
| Card is revealed (back) | The phrase, once. A word still playing is cut off. No phrase → nothing. | Nothing |
| Card comes back after "Didn't know" | Plays again, like a new card | Nothing |
| A speaker is tapped | That speaker's audio; replaces anything playing | The same — speakers always work |
| Grade, `✕`, end of session | Audio that is playing stops | — |

- One sound at a time, never queued: whatever starts next stops what was
  playing.
- Auto-play has no visual of its own — no "playing" indicator, no speaker
  animation. The speakers look the same whether audio was started by a tap
  or automatically.
- Auto-play never produces an error. If a row has no audio (no clip and no
  voice) or the browser declines to start it, the card just opens
  silently. The "No Spanish voice" caption stays reserved for explicit
  speaker taps.

### The mute switch

**Placement.** Right end of the progress row, mirroring `✕` on the left.
Its box's right edge lines up with the card's right edge (16px screen
margin on mobile, the 560px column on web). It is in that spot in every
session state — front, back, with or without the sync banner — so it never
moves and is always one tap away. It is not shown outside a session (Home,
end of session, nothing due, empty), where nothing auto-plays.

Why the top and not the bottom: the bottom third is the grading zone, and a
switch next to "Knew it" would get hit by accident. Muting is occasional;
grading is constant.

**Look.** The `Mute switch` component in `design-system.md`: a 36×36px
box with a 20px speaker glyph, inside a 48×48px hit area.

| State | Box | Glyph |
|-------|-----|-------|
| Sound on (default) | `paper` fill, `1px solid ink` border | Speaker with waves, `ink` |
| Muted | Solid `ink` fill | Speaker with a slash, `paper` |

Two signals change at once (fill and glyph), so the state reads at a glance
and without color. Muted is the loud state on purpose: mute is remembered
across sessions, and a solid box in the corner is the standing reminder of
why the cards are silent next time.

**How it stays distinct from the per-card speakers.**

| | Per-card speaker | Mute switch |
|---|------------------|-------------|
| Where | Inside the card border, touching the text it speaks | Outside the card, in the progress row |
| Shape | Bare glyph, never boxed | Always boxed |
| What a tap does | Plays sound; looks the same afterwards | Changes its own look; plays nothing |
| Slash | Never | When muted |

While muted the per-card speakers stay full `ink` — not dimmed — because
they still work (issue: "mute only stops auto-play").

**Tapping it.**

- Takes effect immediately, no animation. Switching to mute also stops
  audio that is playing right now.
- Switching sound back on does **not** replay the card on screen (each
  audio plays once per appearance). Auto-play resumes at the next
  appearance: the reveal of this card, or the next card.
- The switch's own change is the whole confirmation — no caption, toast or
  sound. Nothing else on the screen moves or changes when it is tapped.
- A session that starts already muted looks exactly like one muted a
  moment ago; the solid box is the reminder.
- The switch has no disabled state. It is a preference, not a report on
  whether this device or this row has audio.

**Keyboard (web).** `M` toggles mute in any session state. It is free on
this screen (Space / 1 / 2 / ← / → are taken; `M` is not), it is the
conventional mute key, and it keeps the hands where Space / 1 / 2 already
are when sound starts at a bad moment. A `muted` caption "M" sits 8px left
of the box, web only — the same convention as the 1 / 2 captions.

**Accessibility.** A real `button`: label "Mute auto-play",
`aria-pressed="true"` when muted. On web the hover tooltip spells the
state out: "Auto-play on — click to mute (M)" / "Auto-play off — speaker
buttons still play (M)". Keyboard focus: with sound on, the box border
goes from 1px to 2px (the design system's focus rule); while muted the box
is already solid, so focus adds a 1px `ink` ring 2px outside it.

## Responsive behavior

- **Mobile (<768px):** card fills width minus 16px margins; grading buttons
  form a full-width 2-up row fixed to the bottom third; min 48px heights.
  The progress row spans the same width: `✕` and the mute switch are 48px
  hit areas at its two ends, the bar takes what is left between them.
- **Web (≥768px):** card max-width 560px, centered; grading buttons match
  card width; keyboard shortcuts active and labeled. The progress row spans
  the card width, not the viewport.
- One layout, scaled — no separate mobile IA. This also keeps the future
  mobile app (#9) consistent by construction.

## Out of scope here

- Which card comes next (scheduling — #3, Maya).
- How stats are written to the sheet (#4, Maya).
- Any navigation beyond this single screen — the MVP app *is* this screen
  plus its empty/done states.
- How auto-play gets past browser autoplay restrictions, and where the
  mute preference is stored (#100, Maya).
- Volume, speed, separate word/phrase toggles, auto-play of translations
  (#100 lists them as out).
