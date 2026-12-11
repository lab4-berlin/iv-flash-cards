// Day history of the daily challenge (ADR-0010 §1–§3, §7): fold the rows of
// the `Activity` worksheet into days, merge two versions of a day, and
// derive the streak, the 7-day strip and today's status from them.
// Pure module: no DOM, no fetch, no clock access — `today` is always a
// parameter, an ISO local date string ("YYYY-MM-DD").
//
// A day is `{ date, goal, correct, done, rowIndex }`:
// - `date` — ISO date string, the device's calendar day.
// - `goal` — size of that day's challenge, integer >= 1.
// - `correct` — words answered correctly that day, `0…goal`.
// - `done` — the challenge was finished; implies `correct === goal`.
// - `rowIndex` — 1-based sheet row, or null while the row is not known.

export const DEFAULT_GOAL = 10;

const STRIP_LENGTH = 7;

// ------------------------------------------------------------------ dates

function toUtcDate(isoDate) {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

/**
 * Add `days` to an ISO date string and return an ISO date string. Uses UTC
 * internally so DST changes can't shift the result (as in scheduler.js).
 */
function addDays(isoDate, days) {
  const date = toUtcDate(isoDate);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** True for a "YYYY-MM-DD" string that is a real calendar date. */
function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const date = toUtcDate(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// ------------------------------------------------------------ cell values

/**
 * A sheet cell (or an already numeric value) as an integer >= `min`. A
 * fraction is rounded down; surrounding spaces are ignored. Returns null
 * for a missing, empty, non-numeric or too small value.
 */
function toInteger(raw, min) {
  const text = String(raw ?? "").trim();
  if (text === "") return null;
  const number = Math.floor(Number(text));
  if (!Number.isFinite(number) || number < min) return null;
  return number || 0; // never -0
}

/**
 * The `Settings!daily_goal` cell as an integer >= 1. Missing, empty,
 * non-numeric or below 1 means 10; a fraction is rounded down.
 */
export function parseGoal(raw) {
  return toInteger(raw, 1) ?? DEFAULT_GOAL;
}

// ------------------------------------------------------------ one day

/** Bring the fields of a day to their types, without deriving anything. */
function coerce(day) {
  return {
    date: day.date,
    goal: parseGoal(day.goal),
    correct: toInteger(day.correct, 0) ?? 0,
    done: Boolean(day.done),
    rowIndex: Number.isInteger(day.rowIndex) && day.rowIndex >= 1 ? day.rowIndex : null,
  };
}

/**
 * Establish the invariants of a day: `done` also when `correct >= goal`,
 * `correct` capped at `goal`, and a done day has `correct === goal`.
 */
function normalize(day) {
  const done = day.done || day.correct >= day.goal;
  return { ...day, correct: done ? day.goal : day.correct, done };
}

/**
 * Combine two coerced versions of a date, before normalization: the stored
 * goal wins (the version with a row; of two rows the lower one; else `a`),
 * the lower known row, the maximum of the counters, done if either is.
 */
function combine(a, b) {
  const bIsStored =
    b.rowIndex !== null && (a.rowIndex === null || b.rowIndex < a.rowIndex);
  const stored = bIsStored ? b : a;
  return {
    date: a.date,
    goal: stored.goal,
    correct: Math.max(a.correct, b.correct),
    done: a.done || b.done,
    rowIndex: stored.rowIndex,
  };
}

/**
 * Merge two versions of the same date into one day — the one merge rule of
 * ADR-0010, used for sheet vs memory vs pending write: maximum of the
 * counters, "done" wins, the stored goal wins. Returns a new day.
 */
export function mergeDay(a, b) {
  return normalize(combine(coerce(a), coerce(b)));
}

/**
 * A new Map with every day of `days` (an iterable of days, or a Map of
 * them) merged into `map` with `mergeDay`; a day with a new date is added.
 * Entries without a valid date are skipped. Does not mutate its inputs.
 */
export function mergeDays(map, days) {
  const merged = new Map(map);
  const incoming = days instanceof Map ? days.values() : days ?? [];
  for (const day of incoming) {
    if (!day || !isIsoDate(day.date)) continue;
    const existing = merged.get(day.date);
    merged.set(
      day.date,
      existing ? mergeDay(existing, day) : normalize(coerce(day)),
    );
  }
  return merged;
}

// ------------------------------------------------------------ sheet rows

/**
 * Fold the values of `Activity!A2:D` into one day per date. `rows` are
 * arrays of strings (trailing cells may be missing); element `i` is sheet
 * row `i + 2`.
 *
 * - A row whose `A` is not a valid date is skipped.
 * - `goal` is an integer >= 1 from `B`, else 10; `correct` an integer >= 0
 *   from `C`, else 0; `done` when `D` is not blank.
 * - Several rows with one date: row number and goal of the first of them,
 *   the maximum `correct`, done if any row is done.
 * - Then the day is normalized (see the invariants above).
 *
 * @returns {Map<string, object>} date → day
 */
export function foldRows(rows) {
  const days = new Map();
  if (!Array.isArray(rows)) return days;
  rows.forEach((row, index) => {
    if (!Array.isArray(row)) return;
    const date = String(row[0] ?? "").trim();
    if (!isIsoDate(date)) return;
    const day = coerce({
      date,
      goal: row[1],
      correct: row[2],
      done: String(row[3] ?? "").trim() !== "",
      rowIndex: index + 2,
    });
    const first = days.get(date);
    days.set(date, first ? combine(first, day) : day);
  });
  for (const [date, day] of days) days.set(date, normalize(day));
  return days;
}

// ------------------------------------------------------- streak and strip

function isDone(days, date) {
  return days.get(date)?.done === true;
}

/**
 * The number of done days in a row ending today; while today is not done,
 * ending yesterday. 0 when that day is not done.
 */
export function streak(days, today) {
  let date = isDone(days, today) ? today : addDays(today, -1);
  let count = 0;
  while (isDone(days, date)) {
    count += 1;
    date = addDays(date, -1);
  }
  return count;
}

/** True when any day of the history is done. */
export function everFinished(days) {
  for (const day of days.values()) {
    if (day.done) return true;
  }
  return false;
}

/** The earliest done date of the whole history, or null. */
function firstDoneDate(days) {
  let first = null;
  for (const day of days.values()) {
    if (day.done && (first === null || day.date < first)) first = day.date;
  }
  return first;
}

/**
 * The 7 days ending today, oldest first: `{ date, weekday, state }`, with
 * `weekday` 0 (Sunday) … 6. Today is "done" or "open". An earlier day is
 * "done"; otherwise "neutral" when it lies before the earliest done day of
 * the whole history (or no day was ever done), else "missed".
 */
export function strip(days, today) {
  const firstDone = firstDoneDate(days);
  const entries = [];
  for (let offset = STRIP_LENGTH - 1; offset >= 0; offset -= 1) {
    const date = addDays(today, -offset);
    let state;
    if (isDone(days, date)) state = "done";
    else if (date === today) state = "open";
    else if (firstDone === null || date < firstDone) state = "neutral";
    else state = "missed";
    entries.push({ date, weekday: toUtcDate(date).getUTCDay(), state });
  }
  return entries;
}

// ---------------------------------------------------------------- today

/**
 * Today's challenge for Home: `{ state, goal, correct }`.
 *
 * - "done" — today's day is done.
 * - "in-progress" — today's day has at least one correct answer; the goal
 *   is the one fixed in the row.
 * - "none" — nothing started and the vocabulary is empty.
 * - "not-started" — otherwise; the goal is `min(dailyGoal, wordCount)`.
 */
export function todayStatus(days, today, { dailyGoal, wordCount }) {
  const day = days.get(today);
  if (day?.done) {
    return { state: "done", goal: day.goal, correct: day.goal };
  }
  if (day && day.correct > 0) {
    return { state: "in-progress", goal: day.goal, correct: day.correct };
  }
  if (wordCount === 0) {
    return { state: "none", goal: 0, correct: 0 };
  }
  return {
    state: "not-started",
    goal: Math.min(dailyGoal, wordCount),
    correct: 0,
  };
}
