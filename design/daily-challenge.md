# Daily Challenge — Design Spec (issue #101)

A short daily session of 10 words and a streak for finishing it. This spec
covers the challenge session and its finish screen. Home (the streak block,
the challenge button and its three states) is in `home-screen.md`.

Mockups: `design/mockups/daily-challenge.html` (session and finish screen)
and `design/mockups/home.html` (Home), mobile 375 and web 820 frames.

What is in the set, how the streak is counted and how a day is saved are
product and architecture decisions in the issue. This is how they look and
behave.

## Flow

1. **Home** — the learner taps "Daily challenge · 10 words" (`Enter` on web).
2. **Session** — the words of today's set, one at a time. A word that was
   never reviewed is a Card; a word reviewed before is a Choices question.
   A missed word comes back later. The counter shows words answered
   correctly out of today's goal.
3. **Leaving midway** — `✕` returns Home without asking. The button there
   now reads "Continue · 4 / 10".
4. **Finish** — the answer that brings the count to the goal leads to the
   finish screen: the streak goes up and today's mark fills.
5. **Done** returns Home, now in its "done today" state. Or the learner
   starts a Practice mode straight from the finish screen.

## The session

The session is built from the two existing screens and changes neither. The
Card is the Cards screen of `flashcard-review.md`; the question is the
Choices screen of `multiple-choice.md`: same layout, type, buttons, feedback,
grading, auto-play, speakers and keys. The progress row is the same too: `✕`
on the left, counter and bar, the mute switch on the right.

Four things are specific to the challenge.

### 1. The format is chosen per word

| The word | Shown as |
|----------|----------|
| Never reviewed | Card, with the tag "NEW WORD" on its front |
| Reviewed before | Choices |
| Missed in this session and coming back | Choices, also when it was first shown as a Card |
| Any word, while Choices is unavailable (fewer than 4 words with distinct translations) | Card. Only never-reviewed words carry the tag. |

**The "NEW WORD" tag.** Caption style, `muted`, centered at the top of the
card, inside the border, mirroring the reveal hint at the bottom. Front only;
it is gone on the back. It tells the learner why this word is a card and not
a question, and that not knowing it is expected. It exists only in the
challenge; Practice cards do not get it.

### 2. Switching between a Card and a question

- The progress row never moves or changes size between the two formats.
- Everything below it (card, options, Next, grading row and their shortcut
  captions) is swapped as one unit with the standard 150 ms opacity fade.
  Nothing slides, grows or morphs from one format into the other, and no
  part of the old word stays visible beside the new one.
- **The reveal of a card fades as the same unit.** The front fades out, then
  the back, the grading row and its shortcut captions fade in together. In
  Practice only the card fades and the grading row appears without a fade;
  Practice keeps that. The reveal takes the same time in both.
- Each format announces itself, so there is no "mode" label: a Card has its
  reveal hint, a question has its four options.
- **No answer for the first 300 ms.** After a new word appears, option
  buttons, grading buttons and their keys do nothing for 300 ms. Reason: the
  two formats put different controls in the same places. A second tap meant
  for "Knew it" could land on an option of the next question, and the key `2`
  means "Knew it" on a card but "option 2" on a question. Revealing a card,
  `✕` and the mute switch are not delayed.
- **A held key never answers and never reveals a card.** A key that is still
  down from an earlier press does not pick an option, grade a card or reveal
  a card. Reason: `Space` starts the challenge on Home and is Next after a
  question, and it also reveals a card. Held a moment too long, it would
  turn the next Card over before the learner has tried to recall the word. A
  new press of `Space` reveals at once, also in the first 300 ms of a word,
  and so does a tap on the card.

### 3. The counter counts correct answers

The counter is "`correct / goal`": words answered correctly so far today,
out of today's goal. The bar is the same fraction. In Practice the counter
is the position in the queue; here it is what the learner has earned, and it
matches the number on the Home button.

| Moment | Counter |
|--------|---------|
| First word of a fresh challenge | 0 / 10 |
| First word after "Continue · 4 / 10" | 4 / 10 |
| A correct answer ("Knew it" or a correct pick) | Count goes up by one; the bar grows |
| A miss ("Didn't know" or a wrong pick) | Count stays; " · 1 TO REPEAT" is added |
| More misses | " · 2 TO REPEAT", and so on |
| A returning word answered correctly | Count goes up, "to repeat" goes down; at zero the suffix disappears |
| The last correct answer | 10 / 10, full bar |

- "N TO REPEAT" is the number of words missed in this sitting that have not
  been answered correctly yet. It is what explains a counter that did not
  move, and why the session is longer than 10 answers.
- The counter and the bar change at the moment of the answer. In Choices
  that is while the feedback is still on screen; on a card it shows with the
  next word.
- The whole string is one line in the Caption style: "4 / 10 · 2 TO REPEAT".
  It fits the mobile progress row up to "99 / 99 · 99 TO REPEAT".
- A returning word carries no mark of its own. The learner has just seen it,
  and the counter says words are being repeated.

### 4. Leaving and coming back

- `✕` leaves at once, with no confirmation: nothing is lost. The word on
  screen is dropped ungraded, as in Practice.
- Home then shows "Continue · 4 / 10" with the same count the session
  showed.
- Continuing starts at that count with "to repeat" at zero. The remaining
  words may be different ones, and words that were waiting to be repeated
  are not owed any more (they stay due for Practice and later challenges).
- The next day starts at 0 again.

### The last word

When the last answer is a pick in Choices, the feedback stays as usual, the
counter reads "10 / 10" and "Next" leads to the finish screen. When it is
"Knew it" on a card, the finish screen follows directly.

### Keyboard (web)

Unchanged, per format: `Space` reveals a card, `1` / `←` and `2` / `→` grade
it; `1`–`4` pick an option, `Space` / `Enter` is Next; `M` mutes. The
captions under the buttons are the ones from Practice. A held key never
answers and never reveals a card (§ 2).

## The finish screen

```
┌──────────────────────────────┐
│     DAILY CHALLENGE DONE     │  ← title, caption style
│                              │
│              5               │  ← streak count
│          DAY STREAK          │
│     ■  □  ■  ■  ■  ■  ■      │  ← today's mark is solid now
│     T  F  S  S  M  T  W      │
│  Come back tomorrow to keep  │
│          it going.           │
│  ┌────────────────────────┐  │
│  │          Done          │  │  ← solid
│  └────────────────────────┘  │
│        KEEP PRACTICING       │
│       8 due · 87 words       │
│  ┌──────┐ ┌───────┐ ┌──────┐ │
│  │Cards │ │Choices│ │Listen│ │  ← outline
│  └──────┘ └───────┘ └──────┘ │
└──────────────────────────────┘
```

It uses Home's column and Home's components, so the streak block the learner
watches change here is the one they see on Home a moment later.

- **Title:** "DAILY CHALLENGE DONE", Caption style, `muted`.
- **Streak block:** as on Home, in the "today finished" state.
- **Message:** "Come back tomorrow to keep it going." Body style, `muted`,
  16px under the strip. The same line every day, also on the first day.
- **Done:** solid button, full column width, 24px under the message.
  Returns Home.
- **Keep practicing:** Home's Practice group with its label changed to "KEEP
  PRACTICING": the status line and the row Cards / Choices / Listen, 32px
  under Done. Each button starts that Practice mode directly, exactly as from
  Home. Choices is disabled with its caption when it is unavailable. When
  the Practice session ends, its "Done" returns Home.
- No stats line ("10 reviewed · …"). The streak is the result.
- No `✕` and no mute switch: this is not a session screen.

**Why "Keep practicing" is a row and not a button.** As a button it would
need a second screen that offers the three modes, and that screen would be
Home. As the labelled Practice row it reaches a mode in one tap and adds no
new screen and no new practice mode. Done stays the only solid button, so
stopping here is the obvious thing to do.

### The streak moment

The one piece of motion #101 adds:

1. The screen opens (standard fade) in the **before** state: the count as it
   was before this challenge, and today's mark still open.
2. After 400 ms, in **one step**, the number is replaced by the new one and
   today's mark turns solid. Both use the standard 150 ms opacity fade, at
   the same time. The fade is the one a card uses: out, change, in.

   | From the moment the screen opens | What happens |
   |----------------------------------|--------------|
   | 0 to 400 ms | The before state, unchanged |
   | 400 to 550 ms | The count and today's mark fade out together |
   | 550 ms | Both change while they are invisible |
   | 550 to 700 ms | Both fade in together |

   It is not a fade-in alone, which would cut the old number off, and not a
   cross-fade, which would show two numbers at once.
3. Nothing else moves. While the count and the mark are invisible their
   places stay empty; the label, the other marks, the weekday letters and
   the buttons stay where they are. No counting through numbers, no scaling
   or bounce, no confetti, no sound, no vibration.

- The buttons are there from the start and work at any moment; tapping Done
  during the first 400 ms, or during the step, simply leaves.
- With reduced motion (`prefers-reduced-motion`), the screen opens in the
  after state. It is complete without the step: the title says what
  happened and the block shows the result.
- The step plays once, when the screen opens after the last answer. It does
  not replay on Home.

### Finish states

| State | What differs |
|-------|--------------|
| Streak continues (4 → 5) | As above |
| First finished challenge, or first after a lost streak (0 → 1) | Count goes from 0 to 1. Earlier days are neutral or missed. Same message. |
| Choices unavailable | Choices disabled in the row, caption "Choices needs at least 4 words" under it |
| Not saved yet | See below |

### Keyboard (web)

`Enter` or `Space` — Done. `F` / `C` / `L` — Cards / Choices / Listen, the
same letters as on Home. Printed like on Home, in the Caption style (upper
case): "ENTER" inside Done's left edge, the letters under the row.

A held key does not leave the screen. After a last answer in Choices the
screen is reached with Next, which is `Enter` or `Space`, the keys of Done.
Held a moment too long, that key would pass the finish screen before the
learner has seen it. So a key that is still down from an earlier press is
neither Done nor a Practice mode. A new press works at any moment, including
the first 400 ms.

## Saving and warnings

The day must never be lost silently, and the learner must never be held up
by a slow save.

- The streak, today's mark and the count on Home change as soon as the
  learner has earned them. They do not wait for the save.
- While a save of progress or of the finished day is being retried, the
  existing sync banner is shown, on the session, the finish screen and Home
  alike: "COULDN'T SAVE PROGRESS — RETRYING".
- The finish screen adds one line while the finished day itself is not
  saved, 12px under the message, in the style of the existing end-of-session
  warning (Caption, `muted`): "TODAY IS NOT SAVED YET — RETRYING IN THE
  BACKGROUND". It disappears when the save goes through. Buttons are never
  blocked.

## Edge cases

| Case | Behaviour |
|------|-----------|
| Vocabulary smaller than the goal | The goal is the vocabulary size everywhere: "6 words" on Home, "0 / 6" in the session |
| A goal of 1 | "1 word" on Home, "0 / 1"; one correct answer finishes the day |
| A long word | The Card and Choices rules apply: it wraps, never shrinks |
| Finished on another device while this session is open | This session runs to its end and shows the finish screen with the streak as it is. Home shows "done today". |
| The sync banner during the session | As in Practice: above the progress row, never blocking |

## Out of scope here

- Which words are in the set and what "often-failed" means (issue, Maya).
- Where progress and days are stored and how two devices agree (Maya).
- A session that crosses midnight (open question for Maya in the issue).
- Streak freeze, month calendar, best streak, in-app goal control, reminders
  (issue: not in the first version).
- Any change to Cards, Choices or Listen as Practice modes.
