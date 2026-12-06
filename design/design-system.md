# Design System — Flashcards

A deliberately minimal, monochrome system. The content (the word) is the
interface; everything else stays out of the way.

## Principles

1. **White on black, nothing else.** No accent colors, no shadows, no
   gradients, no rounded corners. Hierarchy is created with size, weight,
   and spacing only.
2. **One primary action per screen.** The biggest tap target is always the
   thing the learner should do next.
3. **Same bones on web and mobile.** The card is a fixed-proportion panel
   centered in the viewport; only margins and font sizes scale.
4. **Motion is optional.** A 150 ms opacity fade on card reveal/advance is
   the only animation. The app must feel complete with animations disabled.

## Color

| Token       | Value     | Use                                            |
|-------------|-----------|------------------------------------------------|
| `ink`       | `#FFFFFF` | Text, borders, filled buttons, progress fill   |
| `paper`     | `#000000` | Background, text on filled buttons             |
| `muted`     | `#999999` | Secondary text: hints, captions, stats         |
| `hairline`  | `#333333` | Subtle dividers, progress track, disabled      |

Nothing else. Disabled controls use `hairline` for border/icon and `muted`
for any label.

### One palette, every screen

The whole app is white on black. The palette started as the listening
screen's "inverted mode" and became the only mode; the `*-inv` tokens are
retired — their values are the base tokens above. There is no light variant
and no per-screen switching, so a screen opened on top of another (the key
guide over Listen) never changes color.

What "dark" means in practice:

- **Every surface is `paper`.** Cards, text fields, and outline buttons are
  black panels with an `ink` border — never a white or gray panel. Form
  fields must not fall back to the browser's default white background.
- **`ink` fills are the only large white areas**: the solid button, the
  correct option, the play control, the banner. On black they attract far
  more attention than they did on white, which is the point — keep them to
  one per screen region (principle 2). The one small `ink` fill is the mute
  switch while muted (36px, see Components); it does not count against
  that rule and may sit under the banner.
- **Browser and system chrome is black too**: the status-bar/theme color,
  the PWA splash background, scrollbars, and autofill all follow the
  palette, so no white flashes on load or between screens.
- Contrast: `ink` on `paper` 21:1, `muted` on `paper` 7.4:1. `hairline` is
  decorative only — never the sole carrier of information.

## Typography

System font stack everywhere — no webfonts:

```
font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
```

| Style        | Mobile      | Web (≥768px) | Weight | Use                         |
|--------------|-------------|--------------|--------|-----------------------------|
| Display      | 44px / 1.2  | 64px / 1.2   | 600    | Listening screen: the Spanish word in the big slot |
| Display phrase | 28px / 1.4 | 40px / 1.4  | 600    | Listening screen: the Spanish phrase in the big slot |
| Word         | 40px / 1.2  | 56px / 1.2   | 600    | The Spanish word on the card|
| Translation  | 28px / 1.3  | 34px / 1.3   | 400    | English translation         |
| Heading      | 28px        | 28px         | 600    | Screen and message headings, import results headline |
| Subhead      | 22px        | 22px         | 600    | Word on the card back, masked key. At weight 400 in `muted`: the listening translation line |
| Phrase       | 19px / 1.5  | 21px / 1.5   | 400 italic | Example phrase          |
| Body         | 18px / 1.5  | 18px / 1.5   | 400    | Messages, empty states, list rows, text fields |
| Small        | 16px / 1.45 | 16px / 1.45  | 400    | Dense instructional copy: key-setup intro, steps and verdict explanations, phrases in import results |
| Caption      | 14px / 1.4  | 14px / 1.4   | 500, uppercase, 0.08em tracking | Progress counter, hints, banner, screen titles |
| Note         | 14px / 1.4  | 14px / 1.4   | 400, sentence case, 0.02em tracking | Captions under buttons, import notes, "no voice" line |
| Button       | 18px        | 18px         | 600    | All buttons (the compact link-button in key setup: 16px) |

Nothing in the app is set smaller than 14px. Thin light-on-dark text is
harder to read than the same text dark-on-light, so the two smallest styles
grew the most (12 → 14px); the Display styles were already sized for a
glance and did not change.

**Bigger type never clips.** Button heights, hit areas, and spacing did not
grow with the type, so screens are denser than before. Any screen whose
content is taller than the viewport scrolls vertically; nothing may be cut
off at the top or pushed out of reach at the bottom.

**The word never leaves the card.** On a 375px phone the Word style fits
about 11 characters beside the speaker. A longer entry wraps at its spaces
("el / ayuntamiento"); a single word too long for one line breaks onto the
next. It never shrinks and never overflows the card border.

## Spacing

4px base unit. Use 8 / 12 / 16 / 24 / 32 / 48. Card inner padding: 24px
mobile, 32px web.

## Components

### Card
`paper` panel, `1px solid ink` border, sharp corners. Centered in the
viewport, max-width 560px on web, full-width minus 16px margins on mobile.
Min-height ~55vh so front and back don't jump in size. The whole card is a
tap/click target for "reveal" in the front state.

### Primary button
Solid `ink` background, `paper` text, no border radius, 48px min height,
full-width on mobile. Used for the grade the learner should reach fastest
is *not* chosen for them — both grading buttons share one row at equal
width; "Knew it" is solid (most frequent action), "Didn't know" is outline.

### Secondary / outline button
`1px solid ink` border, `ink` text on `paper`. Same metrics as primary.

Disabled (either style): `hairline` border, `muted` text at regular weight,
non-interactive — with a persistent `muted` caption directly below the
button explaining why (e.g. "Choices needs at least 4 words" on Home).

### Icon button (speaker)
32×32px icon inside a 48×48px hit area, always a bare glyph — no border,
box or circle (an outline around a speaker glyph is reserved for the mute
switch below). Disabled: glyph in `hairline`, non-interactive,
with a one-line `muted` caption if the user taps it ("No Spanish voice on
this device").

### Mute switch (review session)
The one toggle in the app: turns auto-play of pronunciation off and on
(#100). A speaker glyph in a box, so it cannot be taken for a per-card
speaker, which is never boxed.

- **Size:** 36×36px box, sharp corners, 20×20px glyph centered in it;
  48×48px hit area. The box is right-aligned in the hit area so its right
  edge lines up with the card's right edge.
- **Place:** right end of the progress row of a review session (Cards and
  Choices), mirroring `✕` on the left. Outside the card, always.

| State | Box | Glyph |
|-------|-----|-------|
| Sound on (default) | `paper` fill, `1px solid ink` border | speaker with waves, `ink` |
| Muted | solid `ink` fill | speaker with a slash, `paper` |
| Keyboard focus, sound on | border 2px instead of 1px | unchanged |
| Keyboard focus, muted | solid box plus a `1px solid ink` ring 2px outside it (`paper` shows between) | unchanged |

The state changes instantly, with no animation. There is no disabled
state. Muted is the solid state on purpose: it is remembered across
sessions, and the solid box is what explains the silence next time. On
black it is a small white square in the corner — bright enough to notice,
far smaller than any button. On web, the letter "M" in the Caption style
(14px, `muted`) sits 8px left of the box (the shortcut).

Glyphs are single-path, 24-unit viewBox, fill only — "sound on" is the
same drawing as the speaker icon button; "muted" is the same cone with a
diagonal slash through it (both in `design/mockups/review.html`).

### Progress
A `caption` counter ("7 / 23") plus a 2px-high bar: `hairline` track,
`ink` fill. Lives at the top of the screen, outside the card. In a review
session it sits between `✕` (left) and the mute switch (right).

### Text area (import)
`paper` background, `1px solid ink` border, sharp corners, 18px body text
in `ink` (caret too), 16px padding, min height 8 lines. Placeholder in
`muted`. Focus state: border stays `ink`, 2px instead of 1px (no color
change, no glow). The one-line key field uses the same treatment.

### List row (import progress / results)
Full-width row, 48px min height, hairline divider between rows. Left: the
word in body text. Right: a status glyph + optional `muted` caption. Status
glyphs are text-sized, monochrome:

| Glyph | Meaning |
|-------|---------|
| `✓` (ink) | done / added |
| `✕` (ink) | failed |
| `—` (muted) | skipped (with caption, e.g. "already in list") |
| "generating…" (muted caption, no glyph) | in progress |
| word itself in `muted` | pending, not yet started |

### Option button (multiple-choice mode)
Metrics of the standard button (48px min height, 18px/600), outline style,
stacked with 12px gaps. Feedback states after an answer:

| State | Treatment |
|-------|-----------|
| Correct (always revealed) | solid `ink`, `paper` text, `✓ ` prefix |
| Picked wrong | outline, `✕ ` prefix, label struck through |
| Not picked, not correct | `hairline` border, `muted` text |

All options are inert once answered.

### Large controls (listening screen only)
Driver-safe sizes: primary play/pause is a 96×96px solid `ink` square with
a `paper` glyph (disabled while loading: `hairline` fill); next-word is a
72×72px `1px solid ink` outline square. Glyphs are plain geometric SVG
(triangle, two bars, triangle+bar). Nothing on this screen may have a hit
area under 48px.

### Banner (errors / sync)
Full-width strip pinned to the top, `ink` background, `paper` caption text
— on black, the brightest thing on the screen. Used only for
data-loss-risk messages (e.g. failed sheet write). Never blocks interaction
with the card.

## Keyboard (desktop web)

- `Space` — reveal answer
- `1` or `←` — Didn't know
- `2` or `→` — Knew it
- `M` — mute / unmute auto-play, in any state of a review session (Cards
  and Choices)
- Shortcut keys are printed in `muted` caption under the corresponding
  buttons on web only.

## Touch (mobile)

- All interactive targets ≥ 48×48px.
- Grading buttons sit in the bottom third of the screen, thumb-reachable.
- No swipe gestures in MVP — taps only (gestures can be layered on later
  without design changes).
