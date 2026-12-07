import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_GOAL,
  parseGoal,
  foldRows,
  mergeDay,
  mergeDays,
  streak,
  strip,
  everFinished,
  todayStatus,
} from "../site/js/activity.js";

/** A day with defaults: goal 10, nothing answered, no row. */
function day(date, overrides = {}) {
  return { date, goal: 10, correct: 0, done: false, rowIndex: null, ...overrides };
}

/** A finished day. */
function doneDay(date, overrides = {}) {
  const goal = overrides.goal ?? 10;
  return day(date, { goal, correct: goal, done: true, ...overrides });
}

/** A history Map from a list of days. */
function history(...list) {
  return new Map(list.map((d) => [d.date, d]));
}

// --------------------------------------------------------------- parseGoal

test("DEFAULT_GOAL is 10", () => {
  assert.equal(DEFAULT_GOAL, 10);
});

test("parseGoal: missing, empty, non-numeric or below 1 means 10", () => {
  for (const raw of [undefined, null, "", "   ", "abc", "0", "-3", "0.9", "12abc"]) {
    assert.equal(parseGoal(raw), 10, `parseGoal(${JSON.stringify(raw)})`);
  }
});

test("parseGoal: a valid goal is taken as it is", () => {
  assert.equal(parseGoal("1"), 1);
  assert.equal(parseGoal("15"), 15);
  assert.equal(parseGoal(20), 20);
});

test("parseGoal: a fraction is rounded down", () => {
  assert.equal(parseGoal("7.9"), 7);
  assert.equal(parseGoal("1.5"), 1);
});

test("parseGoal: surrounding spaces are ignored", () => {
  assert.equal(parseGoal(" 12 "), 12);
});

// ---------------------------------------------------------------- foldRows

test("foldRows: empty input gives an empty Map", () => {
  assert.deepEqual(foldRows([]), new Map());
  assert.deepEqual(foldRows(undefined), new Map());
});

test("foldRows: element i is sheet row i + 2", () => {
  const days = foldRows([
    ["2026-12-01", "10", "10", "1"],
    ["2026-12-02", "10", "4", ""],
    ["2026-12-03", "5", "0", ""],
  ]);
  assert.deepEqual([...days.keys()], ["2026-12-01", "2026-12-02", "2026-12-03"]);
  assert.deepEqual(days.get("2026-12-01"), {
    date: "2026-12-01",
    goal: 10,
    correct: 10,
    done: true,
    rowIndex: 2,
  });
  assert.deepEqual(days.get("2026-12-02"), {
    date: "2026-12-02",
    goal: 10,
    correct: 4,
    done: false,
    rowIndex: 3,
  });
  assert.equal(days.get("2026-12-03").rowIndex, 4);
});

test("foldRows: a row without a valid date is skipped, row numbers still count it", () => {
  const days = foldRows([
    ["", "10", "3", ""],
    ["yesterday", "10", "3", ""],
    ["2026-13-01", "10", "3", ""],
    ["2026-02-30", "10", "3", ""],
    ["06.12.2026", "10", "3", ""],
    [],
    ["2026-12-06", "10", "3", ""],
  ]);
  assert.deepEqual([...days.keys()], ["2026-12-06"]);
  assert.equal(days.get("2026-12-06").rowIndex, 8);
});

test("foldRows: short rows — missing cells mean goal 10, correct 0, not done", () => {
  const days = foldRows([["2026-12-04"], ["2026-12-05", "7"], ["2026-12-06", "7", "3"]]);
  assert.deepEqual(days.get("2026-12-04"), day("2026-12-04", { rowIndex: 2 }));
  assert.deepEqual(days.get("2026-12-05"), day("2026-12-05", { goal: 7, rowIndex: 3 }));
  assert.deepEqual(
    days.get("2026-12-06"),
    day("2026-12-06", { goal: 7, correct: 3, rowIndex: 4 }),
  );
});

test("foldRows: an invalid goal means 10, an invalid correct means 0", () => {
  const days = foldRows([
    ["2026-12-01", "abc", "3", ""],
    ["2026-12-02", "0", "3", ""],
    ["2026-12-03", "-5", "3", ""],
    ["2026-12-04", "10", "many", ""],
    ["2026-12-05", "10", "-2", ""],
  ]);
  assert.equal(days.get("2026-12-01").goal, 10);
  assert.equal(days.get("2026-12-02").goal, 10);
  assert.equal(days.get("2026-12-03").goal, 10);
  assert.equal(days.get("2026-12-04").correct, 0);
  assert.equal(days.get("2026-12-05").correct, 0);
});

test("foldRows: duplicate dates — first row's goal and row number, maximum correct", () => {
  const days = foldRows([
    ["2026-12-05", "10", "10", "1"],
    ["2026-12-06", "10", "3", ""],
    ["2026-12-06", "8", "5", ""],
    ["2026-12-06", "12", "2", ""],
  ]);
  assert.equal(days.size, 2);
  assert.deepEqual(
    days.get("2026-12-06"),
    day("2026-12-06", { goal: 10, correct: 5, rowIndex: 3 }),
  );
});

test("foldRows: duplicate dates — done if any row is done", () => {
  const days = foldRows([
    ["2026-12-06", "10", "4", ""],
    ["2026-12-06", "10", "10", "1"],
  ]);
  assert.deepEqual(days.get("2026-12-06"), doneDay("2026-12-06", { rowIndex: 2 }));
});

test("foldRows: duplicate dates — the counters are measured against the first row's goal", () => {
  // The second row alone would be full (3 of 3), but the day's goal is 10.
  const days = foldRows([
    ["2026-12-06", "10", "3", ""],
    ["2026-12-06", "3", "3", ""],
  ]);
  assert.deepEqual(
    days.get("2026-12-06"),
    day("2026-12-06", { goal: 10, correct: 3, rowIndex: 2 }),
  );
});

test("foldRows: done by correct >= goal with an empty D", () => {
  const days = foldRows([["2026-12-06", "10", "10", ""]]);
  assert.deepEqual(days.get("2026-12-06"), doneDay("2026-12-06", { rowIndex: 2 }));
});

test("foldRows: correct above goal is capped", () => {
  const days = foldRows([["2026-12-06", "10", "14"]]);
  assert.deepEqual(days.get("2026-12-06"), doneDay("2026-12-06", { rowIndex: 2 }));
});

test("foldRows: a done row with a smaller counter has correct = goal", () => {
  // A device that was behind lowered C; D keeps the day done (ADR-0010 §7).
  const days = foldRows([["2026-12-06", "10", "4", "1"]]);
  assert.deepEqual(days.get("2026-12-06"), doneDay("2026-12-06", { rowIndex: 2 }));
});

test("foldRows: any non-blank D means done; a blank one does not", () => {
  const days = foldRows([
    ["2026-12-04", "10", "2", "x"],
    ["2026-12-05", "10", "2", "TRUE"],
    ["2026-12-06", "10", "2", "  "],
  ]);
  assert.equal(days.get("2026-12-04").done, true);
  assert.equal(days.get("2026-12-05").done, true);
  assert.equal(days.get("2026-12-06").done, false);
});

// ---------------------------------------------------------------- mergeDay

test("mergeDay: the maximum of correct, in either order", () => {
  const a = day("2026-12-06", { correct: 3 });
  const b = day("2026-12-06", { correct: 6 });
  assert.equal(mergeDay(a, b).correct, 6);
  assert.equal(mergeDay(b, a).correct, 6);
});

test("mergeDay: done from either side", () => {
  const open = day("2026-12-06", { correct: 4 });
  const done = doneDay("2026-12-06");
  assert.equal(mergeDay(open, done).done, true);
  assert.equal(mergeDay(done, open).done, true);
  assert.equal(mergeDay(open, open).done, false);
});

test("mergeDay: the stored goal wins — the version with a row", () => {
  const stored = day("2026-12-06", { goal: 8, correct: 2, rowIndex: 5 });
  const local = day("2026-12-06", { goal: 12, correct: 3 });
  for (const merged of [mergeDay(stored, local), mergeDay(local, stored)]) {
    assert.deepEqual(merged, day("2026-12-06", { goal: 8, correct: 3, rowIndex: 5 }));
  }
});

test("mergeDay: the stored goal wins — of two rows, the lower one", () => {
  const first = day("2026-12-06", { goal: 8, correct: 2, rowIndex: 5 });
  const second = day("2026-12-06", { goal: 12, correct: 3, rowIndex: 9 });
  for (const merged of [mergeDay(first, second), mergeDay(second, first)]) {
    assert.deepEqual(merged, day("2026-12-06", { goal: 8, correct: 3, rowIndex: 5 }));
  }
});

test("mergeDay: the stored goal wins — with no row on either side, a's", () => {
  const a = day("2026-12-06", { goal: 8, correct: 2 });
  const b = day("2026-12-06", { goal: 12, correct: 3 });
  assert.deepEqual(mergeDay(a, b), day("2026-12-06", { goal: 8, correct: 3 }));
  assert.deepEqual(mergeDay(b, a), day("2026-12-06", { goal: 12, correct: 3 }));
});

test("mergeDay: a done day merged with a smaller counter stays done, correct = goal", () => {
  const done = doneDay("2026-12-06", { rowIndex: 4 });
  const behind = day("2026-12-06", { correct: 4 });
  for (const merged of [mergeDay(done, behind), mergeDay(behind, done)]) {
    assert.deepEqual(merged, doneDay("2026-12-06", { rowIndex: 4 }));
  }
});

test("mergeDay: done when the maximum reaches the stored goal; capped at it", () => {
  const stored = day("2026-12-06", { goal: 5, correct: 2, rowIndex: 3 });
  const local = day("2026-12-06", { goal: 10, correct: 7 });
  assert.deepEqual(
    mergeDay(stored, local),
    doneDay("2026-12-06", { goal: 5, rowIndex: 3 }),
  );
});

test("mergeDay: returns a new day and leaves both inputs as they were", () => {
  const a = day("2026-12-06", { correct: 3, rowIndex: 2 });
  const b = day("2026-12-06", { correct: 5 });
  const merged = mergeDay(a, b);
  assert.notEqual(merged, a);
  assert.notEqual(merged, b);
  assert.deepEqual(a, day("2026-12-06", { correct: 3, rowIndex: 2 }));
  assert.deepEqual(b, day("2026-12-06", { correct: 5 }));
});

// --------------------------------------------------------------- mergeDays

test("mergeDays: merges known dates and adds new ones", () => {
  const map = history(
    day("2026-12-05", { correct: 4, rowIndex: 2 }),
    doneDay("2026-12-04", { rowIndex: 3 }),
  );
  const merged = mergeDays(map, [
    day("2026-12-05", { correct: 6 }),
    day("2026-12-06", { goal: 7, correct: 1 }),
  ]);
  assert.deepEqual(
    merged,
    history(
      day("2026-12-05", { correct: 6, rowIndex: 2 }),
      doneDay("2026-12-04", { rowIndex: 3 }),
      day("2026-12-06", { goal: 7, correct: 1 }),
    ),
  );
});

test("mergeDays: does not mutate its inputs", () => {
  const stored = day("2026-12-05", { correct: 4, rowIndex: 2 });
  const map = history(stored);
  const incoming = [day("2026-12-05", { correct: 6 }), day("2026-12-06", { correct: 1 })];
  const merged = mergeDays(map, incoming);
  assert.notEqual(merged, map);
  assert.equal(map.size, 1);
  assert.equal(map.get("2026-12-05"), stored);
  assert.deepEqual(stored, day("2026-12-05", { correct: 4, rowIndex: 2 }));
  assert.deepEqual(incoming, [
    day("2026-12-05", { correct: 6 }),
    day("2026-12-06", { correct: 1 }),
  ]);
});

test("mergeDays: accepts a Map of days, and a new day is normalized", () => {
  const merged = mergeDays(
    new Map(),
    history({ date: "2026-12-06", goal: 5, correct: 9, done: false, rowIndex: null }),
  );
  assert.deepEqual(merged, history(doneDay("2026-12-06", { goal: 5 })));
});

test("mergeDays: an entry without a valid date is skipped", () => {
  const merged = mergeDays(history(day("2026-12-06", { correct: 2 })), [
    null,
    { goal: 10, correct: 3 },
    day("not a date", { correct: 3 }),
  ]);
  assert.deepEqual(merged, history(day("2026-12-06", { correct: 2 })));
});

// ------------------------------------------------------------------ streak

test("streak: no days is 0", () => {
  assert.equal(streak(new Map(), "2026-12-06"), 0);
});

test("streak: today done after three done days is 4", () => {
  const days = history(
    doneDay("2026-12-03"),
    doneDay("2026-12-04"),
    doneDay("2026-12-05"),
    doneDay("2026-12-06"),
  );
  assert.equal(streak(days, "2026-12-06"), 4);
});

test("streak: today open, yesterday done — the run ending yesterday", () => {
  const days = history(doneDay("2026-12-03"), doneDay("2026-12-04"), doneDay("2026-12-05"));
  assert.equal(streak(days, "2026-12-06"), 3);
});

test("streak: today in progress counts like today open", () => {
  const days = history(
    doneDay("2026-12-04"),
    doneDay("2026-12-05"),
    day("2026-12-06", { correct: 9 }),
  );
  assert.equal(streak(days, "2026-12-06"), 2);
});

test("streak: yesterday missed and today open is 0", () => {
  const days = history(doneDay("2026-12-03"), doneDay("2026-12-04"));
  assert.equal(streak(days, "2026-12-06"), 0);
});

test("streak: a started but unfinished yesterday breaks the run", () => {
  const days = history(doneDay("2026-12-04"), day("2026-12-05", { correct: 9 }));
  assert.equal(streak(days, "2026-12-06"), 0);
});

test("streak: today done after a gap is 1", () => {
  const days = history(doneDay("2026-12-03"), doneDay("2026-12-04"), doneDay("2026-12-06"));
  assert.equal(streak(days, "2026-12-06"), 1);
});

test("streak: a run across a month boundary", () => {
  const days = history(
    doneDay("2026-02-27"),
    doneDay("2026-02-28"),
    doneDay("2026-03-01"),
    doneDay("2026-03-02"),
  );
  assert.equal(streak(days, "2026-03-02"), 4);
});

test("streak: a run across a year boundary", () => {
  const days = history(
    doneDay("2026-12-30"),
    doneDay("2026-12-31"),
    doneDay("2027-01-01"),
    doneDay("2027-01-02"),
  );
  assert.equal(streak(days, "2027-01-02"), 4);
  assert.equal(streak(days, "2027-01-03"), 4); // today open: the run ending yesterday
});

test("streak: a run across a daylight-saving change", () => {
  // 2026-03-29 and 2026-10-25 are the European clock changes.
  const spring = history(doneDay("2026-03-28"), doneDay("2026-03-29"), doneDay("2026-03-30"));
  assert.equal(streak(spring, "2026-03-30"), 3);
  const autumn = history(doneDay("2026-10-24"), doneDay("2026-10-25"), doneDay("2026-10-26"));
  assert.equal(streak(autumn, "2026-10-26"), 3);
});

// ------------------------------------------------------------------- strip

test("strip: 7 entries, oldest first, the last is today", () => {
  const entries = strip(new Map(), "2026-12-06");
  assert.deepEqual(
    entries.map((e) => e.date),
    [
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      "2026-12-06",
    ],
  );
});

test("strip: weekday is 0 (Sunday) … 6 — 2026-12-06 is a Sunday", () => {
  const entries = strip(new Map(), "2026-12-06");
  assert.deepEqual(
    entries.map((e) => e.weekday),
    [1, 2, 3, 4, 5, 6, 0],
  );
});

test("strip: never finished — six neutral days and today open", () => {
  const states = (days) => strip(days, "2026-12-06").map((e) => e.state);
  const expected = ["neutral", "neutral", "neutral", "neutral", "neutral", "neutral", "open"];
  assert.deepEqual(states(new Map()), expected);
  // Started days do not change that while none was finished.
  const started = history(day("2026-12-03", { correct: 5 }), day("2026-12-06", { correct: 2 }));
  assert.deepEqual(states(started), expected);
});

test("strip: a started-but-unfinished day before the first done day is neutral", () => {
  const days = history(day("2026-12-02", { correct: 6 }), doneDay("2026-12-04"));
  assert.deepEqual(
    strip(days, "2026-12-06").map((e) => e.state),
    ["neutral", "neutral", "neutral", "neutral", "done", "missed", "open"],
  );
});

test("strip: a not-done day after the first done day is missed", () => {
  const days = history(
    doneDay("2026-12-01"),
    day("2026-12-03", { correct: 6 }),
    doneDay("2026-12-05"),
  );
  assert.deepEqual(
    strip(days, "2026-12-06").map((e) => e.state),
    ["neutral", "done", "missed", "missed", "missed", "done", "open"],
  );
});

test("strip: the first done day may lie before the strip — every gap is missed", () => {
  const days = history(doneDay("2026-10-01"), doneDay("2026-12-02"));
  assert.deepEqual(
    strip(days, "2026-12-06").map((e) => e.state),
    ["missed", "missed", "done", "missed", "missed", "missed", "open"],
  );
});

test("strip: today done", () => {
  const days = history(doneDay("2026-12-05"), doneDay("2026-12-06"));
  assert.deepEqual(
    strip(days, "2026-12-06").map((e) => e.state),
    ["neutral", "neutral", "neutral", "neutral", "neutral", "done", "done"],
  );
});

test("strip: the 7 days cross a month and a year boundary", () => {
  const entries = strip(history(doneDay("2026-12-30")), "2027-01-02");
  assert.deepEqual(entries[0], { date: "2026-12-27", weekday: 0, state: "neutral" });
  assert.deepEqual(entries[3], { date: "2026-12-30", weekday: 3, state: "done" });
  assert.deepEqual(entries[4], { date: "2026-12-31", weekday: 4, state: "missed" });
  assert.deepEqual(entries[6], { date: "2027-01-02", weekday: 6, state: "open" });
});

// ------------------------------------------------------------ everFinished

test("everFinished: false without a done day, true with one", () => {
  assert.equal(everFinished(new Map()), false);
  assert.equal(everFinished(history(day("2026-12-05", { correct: 9 }))), false);
  assert.equal(
    everFinished(history(day("2026-12-05", { correct: 9 }), doneDay("2026-11-01"))),
    true,
  );
});

// ------------------------------------------------------------- todayStatus

const TODAY = "2026-12-06";

test("todayStatus: done", () => {
  const days = history(doneDay(TODAY));
  assert.deepEqual(todayStatus(days, TODAY, { dailyGoal: 10, wordCount: 200 }), {
    state: "done",
    goal: 10,
    correct: 10,
  });
});

test("todayStatus: in progress", () => {
  const days = history(day(TODAY, { correct: 4 }));
  assert.deepEqual(todayStatus(days, TODAY, { dailyGoal: 10, wordCount: 200 }), {
    state: "in-progress",
    goal: 10,
    correct: 4,
  });
});

test("todayStatus: not started — no row, or another day's row only", () => {
  const expected = { state: "not-started", goal: 10, correct: 0 };
  const options = { dailyGoal: 10, wordCount: 200 };
  assert.deepEqual(todayStatus(new Map(), TODAY, options), expected);
  const yesterday = history(day("2026-12-05", { correct: 4 }));
  assert.deepEqual(todayStatus(yesterday, TODAY, options), expected);
});

test("todayStatus: none with an empty vocabulary", () => {
  assert.deepEqual(todayStatus(new Map(), TODAY, { dailyGoal: 10, wordCount: 0 }), {
    state: "none",
    goal: 0,
    correct: 0,
  });
});

test("todayStatus: a vocabulary smaller than the goal shortens the challenge", () => {
  assert.deepEqual(todayStatus(new Map(), TODAY, { dailyGoal: 10, wordCount: 6 }), {
    state: "not-started",
    goal: 6,
    correct: 0,
  });
});

test("todayStatus: a row's goal wins over dailyGoal once the day is started", () => {
  const options = { dailyGoal: 20, wordCount: 200 };
  assert.deepEqual(todayStatus(history(day(TODAY, { goal: 8, correct: 3 })), TODAY, options), {
    state: "in-progress",
    goal: 8,
    correct: 3,
  });
  assert.deepEqual(todayStatus(history(doneDay(TODAY, { goal: 8 })), TODAY, options), {
    state: "done",
    goal: 8,
    correct: 8,
  });
});

test("todayStatus: a row without a correct answer does not fix the goal", () => {
  const days = history(day(TODAY, { goal: 8, correct: 0, rowIndex: 2 }));
  assert.deepEqual(todayStatus(days, TODAY, { dailyGoal: 20, wordCount: 200 }), {
    state: "not-started",
    goal: 20,
    correct: 0,
  });
});

test("todayStatus: a started or finished day shows even if the vocabulary is now empty", () => {
  const options = { dailyGoal: 10, wordCount: 0 };
  assert.equal(todayStatus(history(day(TODAY, { correct: 2 })), TODAY, options).state, "in-progress");
  assert.equal(todayStatus(history(doneDay(TODAY)), TODAY, options).state, "done");
});
