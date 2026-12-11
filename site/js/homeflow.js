// Home view logic (issue #108, design/home-screen.md). Pure module: maps
// today's challenge status and the 7-day strip (activity.js) to the texts
// Home shows and reads out, and to the two states of the streak block on
// the challenge finish screen (issue #110). The DOM glue lives in app.js,
// streakblock.js and finishscreen.js.

const WEEKDAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/**
 * What the Daily challenge control shows for a `todayStatus` result
 * (activity.js): `{ state, line1, line2, name }`.
 *
 * | Status        | `state`    | `line1`             | `line2`             |
 * |---------------|------------|---------------------|---------------------|
 * | "not-started" | "start"    | "Daily challenge"   | "10 words"          |
 * | "in-progress" | "continue" | "Daily challenge"   | "Continue · 4 / 10" |
 * | "done"        | "done"     | "✓ Daily challenge" | "Done for today"    |
 *
 * `name` is the accessible name, which includes the state: "Daily
 * challenge, 10 words" / "Daily challenge, continue, 4 of 10 done" /
 * "Daily challenge, done for today". A goal of one reads "1 word".
 *
 * Any other status ("none": no words, so no challenge) yields null.
 *
 * @param {{state: string, goal: number, correct: number}} status
 * @returns {{state: string, line1: string, line2: string, name: string} | null}
 */
export function challengeButton(status) {
  const { state, goal, correct } = status ?? {};
  if (state === "not-started") {
    const size = `${goal} ${goal === 1 ? "word" : "words"}`;
    return {
      state: "start",
      line1: "Daily challenge",
      line2: size,
      name: `Daily challenge, ${size}`,
    };
  }
  if (state === "in-progress") {
    return {
      state: "continue",
      line1: "Daily challenge",
      line2: `Continue \u00b7 ${correct} / ${goal}`,
      name: `Daily challenge, continue, ${correct} of ${goal} done`,
    };
  }
  if (state === "done") {
    return {
      state: "done",
      line1: "\u2713 Daily challenge",
      line2: "Done for today",
      name: "Daily challenge, done for today",
    };
  }
  return null;
}

/** The letter under a day mark: weekday `0` (Sunday) … `6` → S M T W T F S. */
export function weekdayLetter(weekday) {
  return WEEKDAY_LETTERS[weekday] ?? "";
}

/**
 * The streak block as one sentence — its accessible name: "4 day streak.
 * Last 7 days: Thursday done, Friday missed, today not finished yet."
 *
 * `strip` is the result of activity.js `strip`: oldest day first, today
 * last. Today reads "today done" or "today not finished yet"; an earlier
 * day reads "<weekday> done" or "<weekday> missed". Neutral days (before
 * the first finished challenge) are left out.
 *
 * @param {number} count the streak
 * @param {{weekday: number, state: string}[]} strip
 */
export function streakSentence(count, strip) {
  const parts = [];
  strip.forEach((entry, index) => {
    if (index === strip.length - 1) {
      parts.push(entry.state === "done" ? "today done" : "today not finished yet");
    } else if (entry.state === "done" || entry.state === "missed") {
      parts.push(`${WEEKDAY_NAMES[entry.weekday]} ${entry.state}`);
    }
  });
  const head = `${count} day streak.`;
  if (parts.length === 0) return head;
  return `${head} Last ${strip.length} days: ${parts.join(", ")}.`;
}

/**
 * The streak block of the challenge finish screen (issue #110,
 * design/daily-challenge.md "The streak moment"): the state it ends in and
 * the state it opens in, each as `{ count, strip }` for streakblock.js.
 *
 * - `after` — the streak as it is now: `count` and `strip` as given, the
 *   results of activity.js `streak` and `strip` for the day the session
 *   started on.
 * - `before` — the streak as it was before this challenge: `streakBefore`
 *   as the count, and the same strip with its last day "open". Null when
 *   there is nothing to show first: `streakBefore` equals `count` (the day
 *   was already finished, on another device), or is not a count at all.
 *
 * @param {object} finish
 * @param {number} finish.count the streak now
 * @param {{weekday: number, state: string}[]} finish.strip the strip now
 * @param {number} finish.streakBefore the streak before the finishing answer
 * @returns {{before: {count: number, strip: object[]} | null,
 *   after: {count: number, strip: object[]}}}
 */
export function finishStreak({ count, strip, streakBefore }) {
  const after = { count, strip };
  const isCount = Number.isInteger(streakBefore) && streakBefore >= 0;
  if (!isCount || streakBefore === count) return { before: null, after };
  const last = strip.length - 1;
  return {
    before: {
      count: streakBefore,
      strip: strip.map((entry, index) =>
        index === last ? { ...entry, state: "open" } : entry,
      ),
    },
    after,
  };
}
