import { test } from "node:test";
import assert from "node:assert/strict";

import {
  challengeButton,
  weekdayLetter,
  streakSentence,
  finishStreak,
} from "../site/js/homeflow.js";
import { todayStatus, streak, strip } from "../site/js/activity.js";

// 2026-12-09 is a Wednesday: the strip runs Thursday … Wednesday, as in
// design/mockups/home.html.
const TODAY = "2026-12-09";

/** A history as activity.js keeps it: date → day. */
function history(...days) {
  return new Map(
    days.map(([date, done = true, correct = 10, goal = 10]) => [
      date,
      { date, goal, correct: done ? goal : correct, done, rowIndex: null },
    ]),
  );
}

// ------------------------------------------------- the challenge button

test("not started: the solid button with the size of today's set", () => {
  assert.deepEqual(
    challengeButton({ state: "not-started", goal: 10, correct: 0 }),
    {
      state: "start",
      line1: "Daily challenge",
      line2: "10 words",
      name: "Daily challenge, 10 words",
    },
  );
});

test("not started with a goal of 1: \"1 word\"", () => {
  assert.deepEqual(challengeButton({ state: "not-started", goal: 1, correct: 0 }), {
    state: "start",
    line1: "Daily challenge",
    line2: "1 word",
    name: "Daily challenge, 1 word",
  });
});

test("not started with a goal smaller than 10: that number", () => {
  const button = challengeButton({ state: "not-started", goal: 6, correct: 0 });
  assert.equal(button.line2, "6 words");
  assert.equal(button.name, "Daily challenge, 6 words");
});

test("in progress: \"Continue\" with the words answered correctly and the goal", () => {
  assert.deepEqual(
    challengeButton({ state: "in-progress", goal: 10, correct: 4 }),
    {
      state: "continue",
      line1: "Daily challenge",
      line2: "Continue \u00b7 4 / 10",
      name: "Daily challenge, continue, 4 of 10 done",
    },
  );
});

test("in progress with a goal smaller than 10", () => {
  const button = challengeButton({ state: "in-progress", goal: 3, correct: 2 });
  assert.equal(button.state, "continue");
  assert.equal(button.line2, "Continue \u00b7 2 / 3");
  assert.equal(button.name, "Daily challenge, continue, 2 of 3 done");
});

test("done: the panel texts, whatever the goal", () => {
  const expected = {
    state: "done",
    line1: "\u2713 Daily challenge",
    line2: "Done for today",
    name: "Daily challenge, done for today",
  };
  assert.deepEqual(challengeButton({ state: "done", goal: 10, correct: 10 }), expected);
  assert.deepEqual(challengeButton({ state: "done", goal: 1, correct: 1 }), expected);
  assert.deepEqual(challengeButton({ state: "done", goal: 6, correct: 6 }), expected);
});

test("no challenge (empty vocabulary) or no status: null", () => {
  assert.equal(challengeButton({ state: "none", goal: 0, correct: 0 }), null);
  assert.equal(challengeButton(undefined), null);
});

test("challengeButton takes what todayStatus returns", () => {
  const options = { dailyGoal: 10, wordCount: 6 };
  assert.equal(
    challengeButton(todayStatus(new Map(), TODAY, options)).line2,
    "6 words", // fewer words than the goal: the vocabulary size
  );
  assert.equal(
    challengeButton(todayStatus(history([TODAY, false, 4]), TODAY, options)).line2,
    "Continue \u00b7 4 / 10", // the goal fixed in the row
  );
  assert.equal(
    challengeButton(todayStatus(history([TODAY]), TODAY, options)).state,
    "done",
  );
  assert.equal(
    challengeButton(todayStatus(new Map(), TODAY, { dailyGoal: 10, wordCount: 0 })),
    null,
  );
});

// --------------------------------------------------------- weekday letters

test("weekdayLetter: 0 (Sunday) … 6 → S M T W T F S", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6].map(weekdayLetter),
    ["S", "M", "T", "W", "T", "F", "S"],
  );
});

test("weekdayLetter: anything else is an empty string", () => {
  assert.equal(weekdayLetter(7), "");
  assert.equal(weekdayLetter(-1), "");
  assert.equal(weekdayLetter(undefined), "");
});

// --------------------------------------------------- the streak sentence

/** The sentence for a history, as Home builds it. */
function sentence(days, today = TODAY) {
  return streakSentence(streak(days, today), strip(days, today));
}

test("done and missed days by weekday name, today still open", () => {
  // The mockup's strip: Thu done, Fri missed, Sat–Tue done, today open.
  const days = history(
    ["2026-12-03"],
    ["2026-12-05"],
    ["2026-12-06"],
    ["2026-12-07"],
    ["2026-12-08"],
  );
  assert.equal(
    sentence(days),
    "4 day streak. Last 7 days: Thursday done, Friday missed, Saturday done, " +
      "Sunday done, Monday done, Tuesday done, today not finished yet.",
  );
});

test("today done: the streak includes it and the sentence says so", () => {
  const days = history(
    ["2026-12-03"],
    ["2026-12-05"],
    ["2026-12-06"],
    ["2026-12-07"],
    ["2026-12-08"],
    [TODAY],
  );
  assert.equal(
    sentence(days),
    "5 day streak. Last 7 days: Thursday done, Friday missed, Saturday done, " +
      "Sunday done, Monday done, Tuesday done, today done.",
  );
});

test("neutral days are left out", () => {
  // The first challenge was finished on Monday: Thu–Sun are neutral.
  const days = history(["2026-12-07"], ["2026-12-08"]);
  assert.equal(
    sentence(days),
    "2 day streak. Last 7 days: Monday done, Tuesday done, today not finished yet.",
  );
});

test("a streak of 0 before the first finished challenge: only today is named", () => {
  assert.equal(
    sentence(new Map()),
    "0 day streak. Last 7 days: today not finished yet.",
  );
  // Started today, not finished: still nothing but today.
  assert.equal(
    sentence(history([TODAY, false, 4])),
    "0 day streak. Last 7 days: today not finished yet.",
  );
});

test("a streak of 0 after missed days", () => {
  // Four days done, then two skipped (the mockup's "streak lost").
  const days = history(
    ["2026-12-03"],
    ["2026-12-04"],
    ["2026-12-05"],
    ["2026-12-06"],
  );
  assert.equal(
    sentence(days),
    "0 day streak. Last 7 days: Thursday done, Friday done, Saturday done, " +
      "Sunday done, Monday missed, Tuesday missed, today not finished yet.",
  );
});

test("a streak of 1 reads \"1 day streak\", as the caption does", () => {
  assert.equal(
    sentence(history(["2026-12-08"])),
    "1 day streak. Last 7 days: Tuesday done, today not finished yet.",
  );
  assert.equal(
    sentence(history([TODAY])),
    "1 day streak. Last 7 days: today done.",
  );
});

test("the last entry is today whatever its weekday; an empty strip is the count alone", () => {
  assert.equal(
    streakSentence(3, [
      { weekday: 0, state: "missed" },
      { weekday: 1, state: "neutral" },
      { weekday: 2, state: "open" },
    ]),
    "3 day streak. Last 3 days: Sunday missed, today not finished yet.",
  );
  assert.equal(streakSentence(0, []), "0 day streak.");
});

// ------------------------------ the streak block of the finish screen (#110)

/** What the finish screen gets for a history in which `day` was just
 *  finished, as app.js builds it. */
function finish(days, streakBefore, day = TODAY) {
  return finishStreak({
    count: streak(days, day),
    strip: strip(days, day),
    streakBefore,
  });
}

const states = (view) => view.strip.map((entry) => entry.state);

test("the streak continues (4 → 5): before has the old count and today open, after is the streak now", () => {
  // The mockup's week, with today finished.
  const days = history(
    ["2026-12-03"],
    ["2026-12-05"],
    ["2026-12-06"],
    ["2026-12-07"],
    ["2026-12-08"],
    [TODAY],
  );
  const { before, after } = finish(days, 4);
  assert.equal(after.count, 5);
  assert.deepEqual(states(after), ["done", "missed", "done", "done", "done", "done", "done"]);
  assert.equal(before.count, 4);
  assert.deepEqual(states(before), ["done", "missed", "done", "done", "done", "done", "open"]);
});

test("after is the count and the strip that were passed in, unchanged", () => {
  const days = history(["2026-12-08"], [TODAY]);
  const count = streak(days, TODAY);
  const now = strip(days, TODAY);
  const copy = structuredClone(now);
  const { before, after } = finishStreak({ count, strip: now, streakBefore: 1 });
  assert.equal(after.count, count);
  assert.equal(after.strip, now);
  assert.deepEqual(now, copy); // building "before" did not touch it
  assert.notEqual(before.strip, now);
});

test("before differs from after only in the count and in the state of the last day", () => {
  const days = history(["2026-12-07"], ["2026-12-08"], [TODAY]);
  const { before, after } = finish(days, 2);
  assert.deepEqual(before.strip.slice(0, -1), after.strip.slice(0, -1));
  assert.deepEqual(before.strip.at(-1), { ...after.strip.at(-1), state: "open" });
  assert.equal(after.strip.at(-1).state, "done");
});

test("the first finished challenge (0 → 1): the earlier days stay neutral in both states", () => {
  const { before, after } = finish(history([TODAY]), 0);
  assert.equal(before.count, 0);
  assert.deepEqual(states(before), ["neutral", "neutral", "neutral", "neutral", "neutral", "neutral", "open"]);
  assert.equal(after.count, 1);
  assert.deepEqual(states(after), ["neutral", "neutral", "neutral", "neutral", "neutral", "neutral", "done"]);
});

test("the first after a lost streak (0 → 1): the earlier days are done or missed in both states", () => {
  const days = history(
    ["2026-12-03"],
    ["2026-12-04"],
    ["2026-12-05"],
    ["2026-12-06"],
    [TODAY],
  );
  const { before, after } = finish(days, 0);
  assert.equal(before.count, 0);
  assert.deepEqual(states(before), ["done", "done", "done", "done", "missed", "missed", "open"]);
  assert.equal(after.count, 1);
  assert.deepEqual(states(after), ["done", "done", "done", "done", "missed", "missed", "done"]);
});

test("the day was already finished (streakBefore equals the count): there is no before state", () => {
  const days = history(["2026-12-07"], ["2026-12-08"], [TODAY]);
  const { before, after } = finish(days, 3);
  assert.equal(before, null);
  assert.equal(after.count, 3);
  assert.equal(after.strip.at(-1).state, "done");
});

test("a sitting that crossed midnight: both states are for the day it started on", () => {
  // Rendered for Tuesday the 8th, whatever the clock says by now.
  const days = history(["2026-12-06"], ["2026-12-07"], ["2026-12-08"]);
  const { before, after } = finish(days, 2, "2026-12-08");
  assert.equal(after.count, 3);
  assert.equal(after.strip.at(-1).date, "2026-12-08");
  assert.equal(after.strip.at(-1).state, "done");
  assert.equal(before.count, 2);
  assert.equal(before.strip.at(-1).date, "2026-12-08");
  assert.equal(before.strip.at(-1).state, "open");
});

test("the sentence follows the state: \"today not finished yet\" before, \"today done\" after", () => {
  const days = history(["2026-12-08"], [TODAY]);
  const { before, after } = finish(days, 1);
  assert.equal(
    streakSentence(before.count, before.strip),
    "1 day streak. Last 7 days: Tuesday done, today not finished yet.",
  );
  assert.equal(
    streakSentence(after.count, after.strip),
    "2 day streak. Last 7 days: Tuesday done, today done.",
  );
});

test("a streakBefore that is not a count: there is no before state", () => {
  const days = history(["2026-12-08"], [TODAY]);
  for (const streakBefore of [undefined, null, -1, 1.5, "1", NaN]) {
    const { before, after } = finish(days, streakBefore);
    assert.equal(before, null, String(streakBefore));
    assert.equal(after.count, 2);
  }
});
