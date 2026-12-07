// The daily set (issue #106, ADR-0010 §4 and §5): which words are in
// today's challenge, and in which format each one is shown.
// Pure module: no DOM, no network, no clock access — `today` (an ISO local
// date string, "YYYY-MM-DD") and `random` (`() => number` in [0, 1)) are
// always parameters.
//
// The set is a selection from the due pool of ADR-0002; grading is
// unchanged. It is drawn, never stored: leaving and continuing draws again
// for the places that are left.

import { isDue, buildAheadQueue } from "./scheduler.js";

/** Fails it takes for a word to count as often-failed. */
export const OFTEN_FAILED_MIN_WRONG = 2;

/** At this interval a word is no longer a problem word, whatever its history. */
export const LONG_INTERVAL_DAYS = 14;

/** Never reviewed: no due date (ADR-0002 rule 1). */
export function isNew(word) {
  return !word.dueDate;
}

/**
 * A problem word: reviewed, failed at least twice, and not yet back on a
 * long interval. One fail says nothing (a new word honestly graded "Didn't
 * know" on first sight); four correct reviews in a row (1, 3, 7, 14) clear
 * the history.
 */
export function isOftenFailed(word) {
  return (
    !isNew(word) &&
    word.timesWrong >= OFTEN_FAILED_MIN_WRONG &&
    (word.intervalDays ?? 0) < LONG_INTERVAL_DAYS
  );
}

/**
 * How many places each group gets in a set of `size` words: 40% new, 40%
 * often-failed, the rest other due words. Always adds up to `size`.
 *
 * @returns {{fresh: number, failed: number, other: number}}
 */
export function shares(size) {
  const fresh = Math.round(0.4 * size);
  const failed = fresh;
  return { fresh, failed, other: size - fresh - failed };
}

/** Fisher–Yates shuffle. Returns a new array; does not mutate `items`. */
function shuffled(items, random) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Pick the words of a challenge: up to `size` distinct words, shuffled.
 * `size` is what is left to answer (`goal − correct`).
 *
 * The due pool is split into new, often-failed and other due words; each
 * group is sampled at random up to its share. Places a short group leaves
 * open go to often-failed, then other due, then new words — so words
 * already due come before more new ones. With fewer due words than `size`
 * the set is topped up with words that are not due, soonest due first,
 * taking words already reviewed today last.
 *
 * Does not mutate `words` or the word objects.
 *
 * @param {Array} words - the whole vocabulary of the active language.
 * @param {string} today - ISO local date ("YYYY-MM-DD").
 * @param {number} size - how many words to pick.
 * @param {() => number} random - returns a float in [0, 1).
 * @returns {Array} `Math.min(size, words.length)` words.
 */
export function selectDailySet(words, today, size, random) {
  if (size <= 0 || words.length === 0) return [];

  const groups = { fresh: [], failed: [], other: [] };
  for (const word of words) {
    if (!isDue(word, today)) continue;
    if (isNew(word)) groups.fresh.push(word);
    else if (isOftenFailed(word)) groups.failed.push(word);
    else groups.other.push(word);
  }

  const share = shares(size);
  const fresh = shuffled(groups.fresh, random);
  const failed = shuffled(groups.failed, random);
  const other = shuffled(groups.other, random);

  const set = [
    ...fresh.slice(0, share.fresh),
    ...failed.slice(0, share.failed),
    ...other.slice(0, share.other),
  ];

  // Places a short group left open: what is left of often-failed, then of
  // other due, then of new.
  const leftover = [
    ...failed.slice(share.failed),
    ...other.slice(share.other),
    ...fresh.slice(share.fresh),
  ];
  set.push(...leftover.slice(0, size - set.length));

  // Fewer due words than `size`: review ahead, soonest due first, words
  // already reviewed today after all the others.
  if (set.length < size) {
    const ahead = buildAheadQueue(words, today);
    const topUp = [
      ...ahead.filter((word) => word.lastReviewed !== today),
      ...ahead.filter((word) => word.lastReviewed === today),
    ];
    set.push(...topUp.slice(0, size - set.length));
  }

  return shuffled(set, random);
}

/**
 * The format a word is shown in, decided when it is shown.
 *
 * Card while Choices is unavailable; otherwise Choices for a word coming
 * back after a miss; otherwise Card for a never-reviewed word and Choices
 * for the rest. The "NEW WORD" tag goes on a never-reviewed word that is
 * not coming back.
 *
 * @param {object} word
 * @param {object} context
 * @param {boolean} context.returning - the word was missed in this sitting
 *   and is coming back.
 * @param {boolean} context.choicesOk - `choicesAvailable(words)` for the
 *   whole vocabulary, evaluated by the caller.
 * @returns {{format: "cards" | "choices", newTag: boolean}}
 */
export function wordFormat(word, { returning, choicesOk }) {
  if (!choicesOk) return { format: "cards", newTag: isNew(word) && !returning };
  if (returning) return { format: "choices", newTag: false };
  if (isNew(word)) return { format: "cards", newTag: true };
  return { format: "choices", newTag: false };
}
