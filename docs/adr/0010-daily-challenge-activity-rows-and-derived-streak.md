# ADR-0010: Daily challenge — per-day `Activity` rows, a derived streak, a per-word session format

**Status:** Accepted
**Date:** 2026-12-06
**Deciders:** Ilya (product owner — direction agreed in #101), Maya (architect)
**Related issues:** #101 (builds on #3, #4, #31, #100)

## Context

#101 adds a daily challenge (10 words by default), a streak for finishing it,
and a 7-day strip on Home. Three things in it are new to the architecture:

1. **State that belongs to a day, not to a word.** Everything the app stores
   today is per word (`Words!G:L`) or per user (`Settings`). The sheet keeps
   only the last review date per word, so "was the challenge finished on
   Tuesday" cannot be reconstructed from it.
2. **The same state on every device, with no server.** The streak must match
   on every device signed in to the account. The sheet is the only shared
   store, and two devices can write to it at the same time.
3. **A session that changes format from word to word.** A session is locked
   to one mode today (`session.mode`).

Settled with the product owner in the issue, and not reopened here: the set
is a selection from the existing due pool with grading unchanged (ADR-0002
stays as it is); progress is a per-day counter, not a stored word list;
per-day history lives in a new `Activity` worksheet, one row per day, each
row recording the goal in effect that day.

The issue left three questions to architecture: the exact "often-failed"
rule, a challenge played across midnight, and two devices playing the same
day's challenge at once.

Alternatives considered for the day history:

1. **Append-only event log** (one row per correct answer, folded on read).
   No row to find, no lost updates. Rejected: ten rows a day instead of one,
   read in full at every start, and a sheet the learner cannot read at a
   glance. The agreed shape is one row per day.
2. **Store the streak number** (in `Settings`). One cell to read. Rejected:
   a stored streak has to be corrected on the first visit after a missed
   day, by whichever device opens first, and the strip needs the days
   anyway.
3. **Store today's word list** so every device continues with the same
   words. Rejected in the issue: the remaining words may differ, and a
   stored list goes stale as soon as any device grades a word.
4. **Derive "done" from `correct >= goal` only**, with no `done` column.
   Rejected: a device that is behind would overwrite the counter of a
   finished day with a smaller number and un-finish it. See "Across
   devices".
5. **Keep progress in `localStorage` and store only finished days.**
   Rejected: "Continue 4 / 10" must show on another device.

## Decision

### 1. The `Activity` worksheet: one row per day

Header `A1:D1`, created by `ensureTabs` like `Settings` (idempotent):

| Col | Header | Notes |
|---|---|---|
| A | `date` | `YYYY-MM-DD`, the device's calendar day the challenge was started on |
| B | `goal` | the size of that day's challenge, fixed when the row is first written |
| C | `correct` | words answered correctly that day, `0…goal` |
| D | `done` | `1` once the challenge was finished; empty otherwise. Never cleared by the app. |

The worksheet is app-owned. There is no language column: there is one streak
per learner, whatever the learning language.

**Writing.** A row is written on every correct answer of the challenge, and
only then. Starting a challenge or missing a word writes nothing here.

- No row for the day yet → `values.append` of `[date, goal, correct, done]`.
- Row known, not finished → `values.update` of `A{row}:C{row}`.
- Row known, finished → `values.update` of `A{row}:D{row}` with `done = 1`.

A write that is not the finishing one never touches column `D`. That is what
keeps a finished day finished (see "Across devices").

**Reading.** `Activity!A2:D` is read in full (365 small rows a year) and
folded into one record per date, `{ date, goal, correct, done, rowIndex }`:

- Rows without a valid date in `A` are skipped.
- A fraction in `goal` or `correct` is rounded down, like `daily_goal`. The
  app only writes whole numbers.
- Several rows for one date are merged: `rowIndex` and `goal` come from the
  first row, `correct` is the maximum, `done` is true if any row says so or
  if `correct >= goal`.
- The result is normalized: `correct <= goal`, and `done` implies
  `correct = goal`.

The same merge is used wherever two versions of a day meet (sheet, memory,
pending write): **maximum of the counters, "done" wins, the stored goal
wins.** No version of a day is ever replaced by a smaller one.

### 2. Streak and strip are computed, never stored

Pure functions of the folded days and `today` (`site/js/activity.js`):

- **Streak:** the number of done days in a row ending today, or ending
  yesterday while today is not done.
- **Strip:** the 7 days ending today. Today is `done` or `open`. An earlier
  day is `done`; otherwise `neutral` when it lies before the learner's first
  **finished** day (or no day was ever finished), else `missed`.
- **First-time message:** shown while no day is done.

"Before the first challenge" is read as "before the first finished
challenge": a day on which a challenge was started but not finished, before
any was ever finished, stays neutral. Home's "first time" state requires
that (streak 0, earlier days neutral), and a mark should not turn from
neutral to missed afterwards.

### 3. The goal

- `Settings!daily_goal`, read with the other settings. Missing, non-numeric
  or below 1 means 10; a fraction is rounded down. The app never writes it.
- **Today's goal** is the `goal` of today's row once the row exists.
  Otherwise it is `min(daily_goal, number of words in the active language)`.
- A challenge counts as **started** from its first correct answer, which is
  what creates the row and fixes the goal. Until then a change to
  `daily_goal` applies to today; after that it applies from the next day.
  Past rows keep their own goal, so a change never alters whether a past
  day counts.
- Home re-reads `daily_goal` whenever it re-reads the day (see 7), so an
  installed app that is never reloaded still picks up a change.

### 4. The daily set is drawn, not stored

`selectDailySet(words, today, size, random)` in `site/js/dailyset.js`, pure.
`size` is what is left to answer: `goal − correct`.

Groups, within the due pool (`isDue` of ADR-0002), disjoint:

| Group | Rule | Share |
|---|---|---|
| New | never reviewed: no `due_date` | `round(0.4 × size)` |
| Often-failed | reviewed, `times_wrong >= 2` and `interval_days < 14` | `round(0.4 × size)` |
| Other due | the rest of the due pool | the remainder |

- **The often-failed rule.** Two fails, because a new word honestly graded
  "Didn't know" on first sight is one fail and says nothing yet. Interval
  below 14 days, because a miss resets the interval to 0 and it takes four
  correct reviews in a row (1, 3, 7, 14) to reach 14: a word that got there
  is no longer a problem word, whatever its history. Both numbers are named
  constants in `dailyset.js`.
- Random within each group (injected `random`).
- **Too few in a group:** the open places go to often-failed, then other
  due, then new. Words already due come before more new ones, so a large
  import cannot turn the challenge into ten new words a day while reviews
  are waiting.
- **Too few due words:** top up with words that are not due, soonest due
  first (the review-ahead order of #42), taking words already reviewed today
  last. Grading them uses the normal rules.
- The result is shuffled, so groups and formats mix.

The set is not saved anywhere. Leaving and continuing draws again for the
places that are left.

### 5. The session: format per word, one sitting in memory

- **Format** is decided when a word is shown (`wordFormat` in
  `dailyset.js`): Card while Choices is unavailable; otherwise Choices for a
  word that is coming back after a miss; otherwise Card for a never-reviewed
  word and Choices for the rest. The "NEW WORD" tag goes on a never-reviewed
  word that is not coming back. Listen mode writes no stats, so listening
  never makes a word "reviewed".
- `app.js` no longer assumes one mode per session: the format of the word on
  screen is per-word state. A Practice session sets it to the chosen mode
  for every word, so Practice behaves as before.
- **The sitting** (`site/js/challenge.js`, pure) holds the queue, the count,
  and the words waiting to be repeated. A correct answer adds one to the
  count and removes the word; a miss moves it to the end of the queue. If
  the queue runs out before the goal (the vocabulary shrank), it draws
  again. "To repeat" and the queue live only in memory.
- **Grading is the Practice code path**: the same scheduler call, the same
  stats, the same `G:L` write through the same queue (ADR-0003). The
  challenge adds the `Activity` write on a correct answer, nothing else.

### 6. Saving: optimistic, in order, never silently lost

`site/js/activitystore.js` owns the days in memory and every `Activity`
read and write.

- A correct answer updates memory at once; Home, the counter and the finish
  screen read memory. Nothing waits for the network.
- Writes go out one at a time, in order. Each write resolves its row when it
  runs, so two quick answers on a day without a row cannot append two rows.
- A failed write is parked in a persisted queue and retried on a timer and
  at the next start, with the existing banner. The retry mechanism of
  ADR-0003 is reused: `queue.js` gains a generic `createPendingQueue`, and
  the review queue becomes a thin wrapper around it with unchanged
  behaviour. The activity queue has its own key,
  `iv-flash-cards.pending-activity.<spreadsheet ID>`, and is deduplicated
  per date.
- **Stricter than ADR-0003 in one respect.** ADR-0003 accepts losing the one
  write that is in flight when the tab closes. Here that write can be the
  one that finishes the day, and closing the app right after finishing is
  the normal thing to do. So before each write is sent, the day is mirrored
  to `localStorage` (`iv-flash-cards.activity-last.<spreadsheet ID>`). The
  next start merges the mirror with the sheet and writes it again if the
  sheet is behind.
- **The queue and the mirror belong to one spreadsheet.** Both keys end
  with the spreadsheet ID. The mirror is always on the device, not only
  after a failed save, so without the ID a second person who signs in in
  the same browser would get the first person's last day written into
  their own sheet at every start.
- The finish screen's "today is not saved yet" line is shown while the
  finished day is in the pending queue.
- No `Activity` write is sent before the first read of a visit: the pending
  entries need the row numbers.

### 7. Across devices

- **Counters merge by maximum; they are never added.** Two devices that each
  answer five words on the same day end at 5, not 10. This is safe (the day
  cannot be finished by double counting the same words) and needs no
  coordination.
- **"Done" is sticky.** Only the finishing write sets column `D`, and no
  write clears it. A device that is behind can lower `C` on the sheet, but
  the day stays done, and the reader restores `correct = goal`.
- **Two appended rows for one date** (both devices started with no row) are
  merged by the reader.
- **Finishing twice** is the same write twice. The streak is derived from
  the set of done days, so it cannot count a day twice.
- **Home re-reads the day** (`Activity` and `Settings`) whenever it comes to
  the front while it is the visible screen, and re-renders at once if the
  local day changed. In-app returns to Home (✕, Done) render from memory.
- A session that is open while another device finishes the day runs to its
  end, as designed.

### 8. A sitting across midnight counts for the day it started

The session takes its day once, at the start, as review sessions already do
for due dates. Every `Activity` write of that sitting goes to that day's
row, and the finish screen shows the streak as of that day. Home, when it is
shown again, shows the real today: yesterday done, today open.

"One sitting" is the session in memory. It ends with ✕, the finish screen,
or a reload.

## Consequences

- Home needs one more read at startup (`Activity`), in parallel with the
  words, and one more check in `ensureTabs`. Existing users get the
  `Activity` tab at their first start after the release, with no migration.
  Days before that start are neutral.
- A challenge costs one extra Sheets write per correct answer, at most
  `goal` a day.
- The streak can be audited and repaired by hand: one row per day, and
  typing `1` into `done` restores a day.
- The row number of a day is captured at read time, as for words
  (ADR-0003): rows in `Activity` must not be inserted, deleted or sorted
  while the app is open.
- A day is the device's calendar day. Crossing time zones can make one day
  appear twice or not at all; accepted, as for due dates.
- A session left open overnight can still finish the previous day the next
  morning. Accepted: it is the agreed midnight rule with no time limit, and
  the only person it could mislead is the learner.
- Two devices used at the same moment can show different counts until one
  of them returns to Home. Neither can lose a finished day.
- `daily_goal` has no upper limit. The counter was drawn for up to
  "99 / 99 · 99 TO REPEAT"; a larger goal wraps the progress row.
- Tuning the set (shares, the often-failed numbers) is an edit to constants
  in one pure module.

## Changes after acceptance

- **2026-12-07, §6:** the pending queue and the mirror are kept per
  spreadsheet; their keys end with the spreadsheet ID. Found in the review
  of PR #116 and built in #108. Nothing was released with the old keys.
- **2026-12-07, §1:** a fraction in `goal` or `correct` is rounded down.
  Stated in PR #116.
