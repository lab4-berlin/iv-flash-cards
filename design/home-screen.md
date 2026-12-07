# Home Screen — Design Spec

Home is where a day starts. Since issue **#101** it shows the streak, offers
the Daily challenge as the one primary action, and keeps the three Practice
modes and Import below it. Mockups: `design/mockups/home.html`. The challenge
session and its finish screen are in `daily-challenge.md`.

## What #101 changes

| | Before | Now |
|---|--------|-----|
| Primary action | Cards (Listen when nothing was due) | The Daily challenge, on every day with at least one word |
| Cards, Choices, Listen | Three of four equal stacked buttons | A row of three outline buttons under the label "Practice" |
| Status line | Under the wordmark, the only stat | Under the Practice label; the streak is the main stat |
| Wordmark | Heading, 28px | Caption style, like other screen titles |
| "Nothing due" | Listen became the solid button | Nothing changes but the status line |

Sign-in still lands on Home, `✕` in a session and "Done" on an end screen
still return here.

## Anatomy

```
┌──────────────────────────────┐
│        IV FLASH CARDS        │  ← title, caption style
│                              │
│              4               │  ← streak count
│          DAY STREAK          │
│     ■  □  ■  ■  ■  ■  ▢      │  ← last 7 days, today last
│     T  F  S  S  M  T  W      │
│                              │
│  ┌────────────────────────┐  │
│  │    Daily challenge     │  │  ← the one solid button, 72px
│  │       10 words         │  │
│  └────────────────────────┘  │
│                              │
│           PRACTICE           │
│      14 due · 87 words       │  ← status line
│  ┌──────┐ ┌───────┐ ┌──────┐ │
│  │Cards │ │Choices│ │Listen│ │  ← outline, 48px
│  └──────┘ └───────┘ └──────┘ │
│  ┌────────────────────────┐  │
│  │      Import words      │  │  ← outline, 48px
│  └────────────────────────┘  │
└──────────────────────────────┘
```

Everything sits in one centered column, top to bottom in this order. The
order never changes.

- **Column width — mobile (<768px):** the full screen width minus the 16px
  stage padding on each side (`100vw − 32px`), with no other cap. **Web
  (≥768px):** 360px fixed, centered (was 280px; the row of three needs the
  room).
- **Vertical position:** the column is centered in the viewport when it
  fits. When it is taller than the viewport, it starts at the top and the
  screen scrolls; the Daily challenge button must then still be fully visible
  without scrolling on a 375×550 viewport.
- **Spacing:** title → 24px → streak block → 24px → challenge → 32px →
  Practice label → 4px → status line → 12px → row → 24px → Import.

## Streak block

The `Streak block` component in `design-system.md`: the count in the Display
style, the caption "DAY STREAK" under it, then the day strip. It is shown in
every Home state except the empty sheet.

- **Count:** the number of finished days in a row ending today, or ending
  yesterday while today's challenge is not finished. So during the day the
  learner sees the streak they are about to extend, and a missed day shows as
  0 the next morning. The caption reads "DAY STREAK" for every number,
  including 0 and 1.
- **Strip:** the last 7 days ending today, oldest on the left, today always
  last. Under each mark is the first letter of its weekday.

| Day | Mark |
|-----|------|
| Done | Solid `ink` square |
| Missed | Empty square, `1px solid muted` |
| Neutral — before the learner's first challenge | No square; a 4px `muted` dot |
| Today, challenge not finished | Empty square, `2px solid ink`; weekday letter in `ink`, weight 600 |
| Today, challenge finished | Solid `ink` square; weekday letter in `ink`, weight 600 |

The marks are squares, not dots: the design system has no rounded shapes.
Missed days are quiet on purpose. The count going back to 0 is the
consequence; the strip only shows what happened.

The block is not interactive. There is no calendar behind it (out of scope).

## Daily challenge button

The `Challenge button` component: full column width, 72px, two lines. The
first line is always "Daily challenge" (Button style); the second line (Note
style) is its state.

| State | Look | Second line | Tap / `Enter` |
|-------|------|-------------|---------------|
| Not started | Solid `ink` | "10 words": the size of today's set ("1 word" for one) | Starts the challenge |
| In progress | Solid `ink` | "Continue · 4 / 10": words answered correctly / today's goal | Continues at that count |
| Done today | Not a button: `hairline` border, no fill, "✓ Daily challenge" in `ink`, second line "Done for today" in `muted` | — | Nothing |

- The number in the second line is the real size of today's challenge: the
  `daily_goal`, or the size of the vocabulary when that is smaller.
- The done state keeps the button's footprint so nothing below it moves
  between states. Its `hairline` border is what says "not tappable", as on a
  disabled button; the text stays `ink` because this is a good state, not an
  unavailable one.
- **Done today is the one Home state with no solid button.** Nothing is left
  that the learner should do, and the missing white block says so.
- In progress never shows a progress bar on Home; the count is enough.

## First-time message

While the learner has never finished a daily challenge, one message sits
between the strip and the challenge button (12px under the strip, Small
style, `muted`, centered, column width):

> Finish the daily challenge every day to build a streak. Practice doesn't
> count.

It is gone from the first finished challenge on, on every device, and never
returns — not after a lost streak either. It takes two lines on a 375px
phone.

## Practice

A caption "PRACTICE" (`muted`), the status line under it, then one row of
three equal outline buttons: **Cards**, **Choices**, **Listen** (12px gaps,
48px high). They start the same modes as before and behave the same:
unlimited, with no effect on the challenge or the streak.

- **Status line** (Note style, `muted`): "`N due · M words`", or
  "Nothing due · next 12 tomorrow" when nothing is due. It moved here because
  it describes what Cards and Choices will serve.
- **Choices unavailable** (fewer than 4 words with distinct translations):
  the Choices button is disabled (`hairline` border, `muted` text, regular
  weight) and the caption "Choices needs at least 4 words" sits 8px under
  the row, always visible. Full rules: `multiple-choice.md`.
- All three are always outline. No Practice button ever turns solid.

## Import

"Import words": an outline button, full column width, 24px under the
Practice row (or under its captions). Unchanged otherwise (`word-import.md`).

## States

| State | Trigger | What the learner sees |
|-------|---------|------------------------|
| Not started | Challenge not started today | Streak as of yesterday, today's mark open, solid button "10 words" |
| In progress | Some words answered correctly today, challenge not finished | Same streak and strip; solid button "Continue · 4 / 10" |
| Done today | Today's challenge finished, on any device | Streak includes today, today's mark solid, the done panel, no solid button |
| First time | No challenge ever finished | Streak 0, earlier days neutral, the first-time message. Combines with not started and in progress. |
| Streak lost | Yesterday not finished | Streak 0, missed days in the strip, no message |
| Nothing due | 0 words due | Status line only: "Nothing due · next 12 tomorrow". The challenge is offered as usual. |
| Choices unavailable | Fewer than 4 words with distinct translations | Choices disabled with its caption. The challenge runs as Cards. |
| Small vocabulary | Fewer words than `daily_goal` | The button shows the vocabulary size: "6 words" |
| Empty sheet | No words in the active language | The existing empty state, unchanged: "No words yet", solid "Import words", outline "Open sheet". No streak block, no challenge. |
| Not saved | A write is being retried | The sync banner on top, as on every screen (`flashcard-review.md`). Home shows the streak and the progress as the learner earned them. |

Home shows the state of today. When the day changes while Home is open, or
the challenge is finished on another device, Home shows the new state the
next time it comes to the front.

## Keyboard (web)

| Key | Action |
|-----|--------|
| `Enter` or `Space` | The Daily challenge: start or continue. Nothing when it is done. |
| `F` | Cards (flashcards) |
| `C` | Choices |
| `L` | Listen |
| `I` | Import |

`C`, `L` and `I` are unchanged. `Enter` used to start Cards; Cards gets its
own letter now, and `C` already means Choices.

Shortcuts are printed on web only, in the Caption style, which is upper
case: "ENTER" and "I" inside the left edge of their buttons (`paper` on the
solid button, `muted` on the outline one), and "F", "C", "L" in a row 8px
under the three Practice buttons. The key name is printed in capitals like
the letters (`design-system.md`, Keyboard). The Choices caption, when shown,
goes under that row. The done panel prints no shortcut.

## Accessibility

- The streak block reads as one sentence, for example "4 day streak. Last 7
  days: Thursday done, Friday missed, …, today not finished yet". Neutral days
  are left out.
- The challenge button's name includes its state: "Daily challenge, 10
  words" / "Daily challenge, continue, 4 of 10 done". The done panel is text,
  not a button, and is not focusable.
- Focus order: challenge, Cards, Choices, Listen, Import.
